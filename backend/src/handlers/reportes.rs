use axum::{extract::{Extension, Query}, Json, http::StatusCode};
use serde::Deserialize;
use std::sync::Arc;

use crate::tenants::TenantDb;
use crate::models::reporte::*;

// Las fechas de la base están en UTC (así las guarda el servidor). Los
// reportes cortan el día en hora de Perú (UTC-5): una venta de las 8 p. m.
// pertenece a ese día, no al siguiente.

#[derive(Deserialize)]
pub struct RangoFechas {
    pub fecha_inicio: String,
    pub fecha_fin: String,
}

pub async fn ventas_por_rango(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Query(rango): Query<RangoFechas>,
) -> Result<Json<Vec<VentaResumen>>, StatusCode> {
    let conn = tenant.0.connect().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    // El método sale con Yape y Plin por separado (migración 0019); si la
    // base aún no tiene la columna, como siempre ("YAPE_PLIN").
    // `segundo` = medio de la parte de pago_efectivo en un mixto (migración
    // 0028); con una base que aún no la tiene, va NULL (efectivo).
    let consulta = |metodo: &str, otro: &str, segundo: &str| {
        format!(
            "SELECT v.id, v.folio, v.fecha_hora, v.total, {}, u.nombre_completo, v.estado,
                    v.pago_efectivo, v.pago_otro, {}, {}
             FROM ventas v JOIN usuarios u ON v.usuario_id = u.id
             WHERE date(v.fecha_hora, '-5 hours') BETWEEN ?1 AND ?2
             ORDER BY v.fecha_hora DESC",
            metodo, otro, segundo
        )
    };
    let metodo = "CASE WHEN v.metodo_pago = 'YAPE_PLIN' THEN COALESCE(v.billetera, 'YAPE_PLIN') ELSE v.metodo_pago END";
    let otro = "CASE WHEN v.pago_otro_metodo = 'YAPE_PLIN' THEN COALESCE(v.billetera, 'YAPE_PLIN') ELSE v.pago_otro_metodo END";
    let parametros = || libsql::params![rango.fecha_inicio.clone(), rango.fecha_fin.clone()];
    let mut rows = match conn.query(&consulta(metodo, otro, "v.pago_efectivo_metodo"), parametros()).await {
        Ok(r) => r,
        Err(_) => match conn.query(&consulta(metodo, otro, "NULL"), parametros()).await {
            Ok(r) => r,
            Err(_) => conn
                .query(&consulta("v.metodo_pago", "v.pago_otro_metodo", "NULL"), parametros())
                .await
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?,
        },
    };

    let mut ventas = Vec::new();
    while let Some(row) = rows.next().await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)? {
        ventas.push(VentaResumen {
            id: row.get(0).unwrap_or_default(),
            folio: row.get(1).unwrap_or_default(),
            fecha_hora: row.get(2).unwrap_or_default(),
            total: row.get(3).unwrap_or_default(),
            metodo_pago: row.get(4).unwrap_or_default(),
            pago_efectivo: row.get::<Option<f64>>(7).ok().flatten(),
            pago_otro: row.get::<Option<f64>>(8).ok().flatten(),
            pago_otro_metodo: row.get::<Option<String>>(9).ok().flatten(),
            pago_efectivo_metodo: row.get::<Option<String>>(10).ok().flatten(),
            cajero: row.get(5).unwrap_or_default(),
            estado: row.get(6).unwrap_or_default(),
            productos: Vec::new(),
            comprobante: None,
        });
    }

    // Productos y comprobante de cada venta, en dos consultas para todo el
    // período. Son un detalle: si algo falla, la lista sale igual sin ellos.
    let mut productos = productos_de_ventas(&conn, &rango).await;
    let mut comprobantes = comprobantes_de_ventas(&conn, &rango).await;
    for venta in ventas.iter_mut() {
        venta.productos = productos.remove(&venta.id).unwrap_or_default();
        venta.comprobante = comprobantes.remove(&venta.id);
    }
    // Las ventas solo de cosas que no están en inventario no son del sistema
    // (están en Comprobantes). Sin ninguna, la lista queda igual.
    let solo_fuera = crate::handlers::fuera_inventario::solo_fuera_en_rango(&conn, &rango.fecha_inicio, &rango.fecha_fin).await;
    ventas.retain(|v| !solo_fuera.iter().any(|(id, _)| *id == v.id));

    Ok(Json(ventas))
}

/// venta_id -> sus productos, en el orden en que se registraron.
async fn productos_de_ventas(
    conn: &libsql::Connection,
    rango: &RangoFechas,
) -> std::collections::HashMap<i64, Vec<ProductoDeVenta>> {
    let consulta = |nombre: &str| {
        format!(
            "SELECT dv.venta_id, {}, dv.cantidad, dv.precio_unitario, dv.total_linea
             FROM detalles_venta dv
             JOIN ventas v ON v.id = dv.venta_id
             LEFT JOIN productos p ON p.id = dv.producto_id
             WHERE date(v.fecha_hora, '-5 hours') BETWEEN ?1 AND ?2
             ORDER BY dv.id",
            nombre
        )
    };
    let parametros = || libsql::params![rango.fecha_inicio.clone(), rango.fecha_fin.clone()];
    let mut mapa: std::collections::HashMap<i64, Vec<ProductoDeVenta>> = std::collections::HashMap::new();
    // El nombre guardado en la venta (el producto pudo cambiar de nombre
    // después); en bases sin esa columna, el del producto.
    let filas = match conn.query(&consulta("COALESCE(dv.nombre_producto, p.nombre, 'Producto')"), parametros()).await {
        Ok(f) => Some(f),
        Err(_) => conn.query(&consulta("COALESCE(p.nombre, 'Producto')"), parametros()).await.ok(),
    };
    if let Some(mut filas) = filas {
        while let Ok(Some(f)) = filas.next().await {
            let Ok(venta_id) = f.get::<i64>(0) else { continue };
            mapa.entry(venta_id).or_default().push(ProductoDeVenta {
                nombre: f.get(1).unwrap_or_default(),
                cantidad: f.get(2).unwrap_or(0.0),
                precio_unitario: f.get(3).unwrap_or(0.0),
                subtotal: f.get(4).unwrap_or(0.0),
            });
        }
    }
    mapa
}

/// venta_id -> su comprobante electrónico. Si una venta tiene más de uno
/// (por ejemplo, se volvió a emitir), queda el último.
async fn comprobantes_de_ventas(
    conn: &libsql::Connection,
    rango: &RangoFechas,
) -> std::collections::HashMap<i64, ComprobanteDeVenta> {
    let mut mapa = std::collections::HashMap::new();
    let Ok(mut filas) = conn
        .query(
            "SELECT c.venta_id, c.tipo, c.serie, c.numero, c.estado
             FROM comprobantes_electronicos c
             JOIN ventas v ON v.id = c.venta_id
             WHERE date(v.fecha_hora, '-5 hours') BETWEEN ?1 AND ?2
             ORDER BY c.id",
            libsql::params![rango.fecha_inicio.clone(), rango.fecha_fin.clone()],
        )
        .await
    else {
        return mapa;
    };
    while let Ok(Some(f)) = filas.next().await {
        let Ok(venta_id) = f.get::<i64>(0) else { continue };
        mapa.insert(
            venta_id,
            ComprobanteDeVenta {
                tipo: f.get(1).unwrap_or_default(),
                serie: f.get::<Option<String>>(2).ok().flatten(),
                numero: f.get::<Option<i64>>(3).ok().flatten(),
                estado: f.get(4).unwrap_or_default(),
            },
        );
    }
    mapa
}

pub async fn productos_mas_vendidos(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Query(rango): Query<RangoFechas>,
) -> Result<Json<Vec<ProductoVendido>>, StatusCode> {
    let conn = tenant.0.connect().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    let mut rows = conn
        .query(
            "SELECT p.nombre, SUM(dv.cantidad), SUM(dv.total_linea)
             FROM detalles_venta dv
             JOIN productos p ON dv.producto_id = p.id
             JOIN ventas v ON dv.venta_id = v.id
             WHERE date(v.fecha_hora, '-5 hours') BETWEEN ?1 AND ?2 AND v.estado = 'COMPLETADA'
             GROUP BY p.id, p.nombre
             ORDER BY SUM(dv.cantidad) DESC
             LIMIT 10",
            libsql::params![rango.fecha_inicio.clone(), rango.fecha_fin.clone()],
        )
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    let mut productos = Vec::new();
    while let Some(row) = rows.next().await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)? {
        productos.push(ProductoVendido {
            producto_nombre: row.get(0).unwrap_or_default(),
            cantidad_vendida: row.get(1).unwrap_or_default(),
            total_vendido: row.get(2).unwrap_or_default(),
        });
    }

    Ok(Json(productos))
}

#[derive(serde::Serialize)]
pub struct CategoriaMasVendidos {
    pub categoria: String,
    pub productos: Vec<ProductoVendido>,
}

/// GET /reportes/mas-vendidos-por-categoria?fecha_inicio&fecha_fin — los 5
/// más vendidos (por cantidad) de cada categoría en el periodo; las
/// categorías ordenadas por lo que vendieron.
pub async fn mas_vendidos_por_categoria(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Query(rango): Query<RangoFechas>,
) -> Result<Json<Vec<CategoriaMasVendidos>>, StatusCode> {
    let conn = tenant.0.connect().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let mut rows = conn
        .query(
            "WITH vendidos AS (
                 SELECT COALESCE(c.nombre, 'Sin categoría') AS categoria, p.nombre AS nombre,
                        SUM(dv.cantidad) AS cantidad, SUM(dv.total_linea) AS total
                 FROM detalles_venta dv
                 JOIN productos p ON dv.producto_id = p.id
                 LEFT JOIN categorias c ON c.id = p.categoria_id
                 JOIN ventas v ON dv.venta_id = v.id
                 WHERE date(v.fecha_hora, '-5 hours') BETWEEN ?1 AND ?2 AND v.estado = 'COMPLETADA'
                 GROUP BY p.id
             ),
             puestos AS (
                 SELECT *, ROW_NUMBER() OVER (PARTITION BY categoria ORDER BY cantidad DESC, total DESC) AS puesto,
                        SUM(total) OVER (PARTITION BY categoria) AS total_categoria
                 FROM vendidos
             )
             SELECT categoria, nombre, CAST(cantidad AS REAL), CAST(total AS REAL)
             FROM puestos WHERE puesto <= 5
             ORDER BY total_categoria DESC, categoria, puesto",
            libsql::params![rango.fecha_inicio.clone(), rango.fecha_fin.clone()],
        )
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let mut lista: Vec<CategoriaMasVendidos> = Vec::new();
    while let Some(row) = rows.next().await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)? {
        let categoria: String = row.get(0).unwrap_or_default();
        let producto = ProductoVendido {
            producto_nombre: row.get(1).unwrap_or_default(),
            cantidad_vendida: row.get(2).unwrap_or_default(),
            total_vendido: row.get(3).unwrap_or_default(),
        };
        match lista.last_mut() {
            Some(ultima) if ultima.categoria == categoria => ultima.productos.push(producto),
            _ => lista.push(CategoriaMasVendidos { categoria, productos: vec![producto] }),
        }
    }
    Ok(Json(lista))
}

pub async fn estadisticas_completas(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<crate::models::auth::Claims>,
    Query(rango): Query<RangoFechas>,
) -> Result<Json<EstadisticasCompletas>, StatusCode> {
    let conn = tenant.0.connect().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    let mut r1 = conn.query(
        "SELECT COUNT(*), COALESCE(SUM(total),0.0), COALESCE(AVG(total),0.0)
         FROM ventas WHERE date(fecha_hora, '-5 hours') BETWEEN ?1 AND ?2 AND estado = 'COMPLETADA'",
        libsql::params![rango.fecha_inicio.clone(), rango.fecha_fin.clone()],
    ).await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    let (ventas_cantidad, ventas_total, ticket_promedio) = match r1.next().await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)? {
        Some(row) => (row.get(0).unwrap_or(0), row.get(1).unwrap_or(0.0), row.get(2).unwrap_or(0.0)),
        None => (0, 0.0, 0.0),
    };

    let mut r2 = conn.query(
        "SELECT COUNT(*), COALESCE(SUM(monto_reembolsado),0.0)
         FROM devoluciones WHERE date(fecha_hora, '-5 hours') BETWEEN ?1 AND ?2 AND estado = 'PROCESADA'",
        libsql::params![rango.fecha_inicio.clone(), rango.fecha_fin.clone()],
    ).await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    let (devoluciones_cantidad, devoluciones_total) = match r2.next().await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)? {
        Some(row) => (row.get(0).unwrap_or(0), row.get(1).unwrap_or(0.0)),
        None => (0, 0.0),
    };

    let por_metodo = pagos_por_metodo(&conn, &rango).await;

    // Gastos del período (por la fecha del gasto, que ya es de Perú). Los ven
    // el administrador y el cajero (que maneja la caja); inventario no.
    const ROL_CAJERO: i64 = 2;
    let gastos = if crate::middleware_auth::es_admin(&claims) || claims.rol_id == ROL_CAJERO {
        crate::handlers::gastos::total_del_rango(&conn, &rango.fecha_inicio, &rango.fecha_fin).await
    } else {
        None
    };

    let mut por_metodo = por_metodo;
    // Las ventas solo de cosas que no están en inventario (S/ 0 para el
    // sistema) no cuentan como ventas. Sin ninguna, todo queda igual.
    let solo_fuera = crate::handlers::fuera_inventario::solo_fuera_en_rango(&conn, &rango.fecha_inicio, &rango.fecha_fin).await;
    let (ventas_cantidad, ticket_promedio) = if solo_fuera.is_empty() {
        (ventas_cantidad, ticket_promedio)
    } else {
        let cantidad = (ventas_cantidad - solo_fuera.len() as i64).max(0);
        for (_, metodo) in &solo_fuera {
            if let Some(p) = por_metodo.iter_mut().find(|p| Some(&p.metodo) == metodo.as_ref()) {
                p.cantidad -= 1;
            }
        }
        por_metodo.retain(|p| p.cantidad > 0 || p.monto.abs() > 0.004);
        (cantidad, if cantidad > 0 { ventas_total / cantidad as f64 } else { 0.0 })
    };

    Ok(Json(EstadisticasCompletas {
        ventas_cantidad,
        ventas_total,
        ticket_promedio,
        devoluciones_cantidad,
        devoluciones_total,
        total_neto: ventas_total - devoluciones_total,
        gastos_cantidad: gastos.map(|g| g.0),
        gastos_total: gastos.map(|g| g.1),
        por_metodo,
    }))
}

/// Lo vendido en el período repartido por medio de pago. Las ventas mixtas
/// se parten: su efectivo va a Efectivo y el resto a su otro medio (o a
/// "CREDITO" si fue al crédito). Yape y Plin salen por separado; las ventas
/// de antes del cambio quedan como "YAPE_PLIN". Es un detalle del reporte:
/// si algo falla, va vacío y el resto del reporte sale igual.
async fn pagos_por_metodo(conn: &libsql::Connection, rango: &RangoFechas) -> Vec<PagoPorMetodo> {
    let consulta = |billetera: &str, segundo: &str| {
        format!(
            "SELECT metodo, COUNT(*), CAST(SUM(monto) AS REAL) FROM (
                 SELECT CASE WHEN v.metodo_pago = 'YAPE_PLIN' THEN {b} ELSE v.metodo_pago END AS metodo, v.total AS monto
                   FROM ventas v
                  WHERE date(v.fecha_hora, '-5 hours') BETWEEN ?1 AND ?2 AND v.estado = 'COMPLETADA' AND v.metodo_pago <> 'MIXTO'
                 UNION ALL
                 SELECT {s}, v.pago_efectivo
                   FROM ventas v
                  WHERE date(v.fecha_hora, '-5 hours') BETWEEN ?1 AND ?2 AND v.estado = 'COMPLETADA' AND v.metodo_pago = 'MIXTO'
                    AND COALESCE(v.pago_efectivo, 0) > 0
                 UNION ALL
                 SELECT CASE WHEN v.pago_otro_metodo = 'YAPE_PLIN' THEN {b} ELSE COALESCE(v.pago_otro_metodo, 'MIXTO') END, v.pago_otro
                   FROM ventas v
                  WHERE date(v.fecha_hora, '-5 hours') BETWEEN ?1 AND ?2 AND v.estado = 'COMPLETADA' AND v.metodo_pago = 'MIXTO'
                    AND COALESCE(v.pago_otro, 0) > 0
             ) GROUP BY metodo ORDER BY SUM(monto) DESC",
            b = billetera,
            s = segundo
        )
    };
    let parametros = || libsql::params![rango.fecha_inicio.clone(), rango.fecha_fin.clone()];
    // La parte de pago_efectivo va por su medio (migración 0028; NULL = efectivo).
    let segundo = "COALESCE(v.pago_efectivo_metodo, 'EFECTIVO')";
    let mut filas = match conn.query(&consulta("COALESCE(v.billetera, 'YAPE_PLIN')", segundo), parametros()).await {
        Ok(f) => f,
        // Base que aún no tiene esas columnas.
        Err(_) => match conn.query(&consulta("COALESCE(v.billetera, 'YAPE_PLIN')", "'EFECTIVO'"), parametros()).await {
            Ok(f) => f,
            Err(_) => match conn.query(&consulta("'YAPE_PLIN'", "'EFECTIVO'"), parametros()).await {
                Ok(f) => f,
                Err(_) => return Vec::new(),
            },
        },
    };
    let mut lista = Vec::new();
    while let Ok(Some(f)) = filas.next().await {
        lista.push(PagoPorMetodo {
            metodo: f.get(0).unwrap_or_default(),
            cantidad: f.get(1).unwrap_or(0),
            monto: f.get(2).unwrap_or(0.0),
        });
    }
    lista
}

#[derive(serde::Serialize)]
pub struct CompraDelPeriodo {
    pub id: i64,
    pub folio: String,
    pub fecha_compra: String,
    pub proveedor: String,
    pub proveedor_documento: Option<String>,
    pub tipo_comprobante: Option<String>,
    pub factura_numero: Option<String>,
    pub total: f64,
    pub tipo_pago: String,
    /// Con qué se pagó, con detalle: EFECTIVO_CAJA, EFECTIVO, YAPE, PLIN,
    /// TRANSFERENCIA, CREDITO o MIXTO (migración 0073; si no lo guardó la
    /// compra, se deduce de caja_id y tipo_pago).
    pub medio_pago: String,
    pub estado: String,
    pub estado_pago: String,
    pub saldo_pendiente: f64,
    pub registrado_por: String,
}

/// GET /reportes/compras — las compras del período (por fecha de compra),
/// con su comprobante y cómo se pagaron. Solo el administrador.
pub async fn compras_por_rango(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<crate::models::auth::Claims>,
    Query(rango): Query<RangoFechas>,
) -> Result<Json<Vec<CompraDelPeriodo>>, (StatusCode, String)> {
    if !crate::middleware_auth::es_admin(&claims) {
        return Err((StatusCode::FORBIDDEN, "Solo el administrador ve las compras en Reportes.".into()));
    }
    let e500 = |e: libsql::Error| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    let conn = tenant.0.connect().map_err(e500)?;
    let mut filas = conn
        .query(
            "SELECT c.id, c.folio, c.fecha_compra, COALESCE(p.nombre, ''), p.numero_documento,
                    c.tipo_comprobante, c.factura_numero, CAST(COALESCE(c.total, 0) AS REAL),
                    COALESCE(c.tipo_pago, ''), COALESCE(c.estado, ''), COALESCE(c.estado_pago, ''),
                    CAST(COALESCE(c.saldo_pendiente, 0) AS REAL), COALESCE(u.nombre_completo, ''),
                    COALESCE(c.medio_pago, CASE WHEN c.caja_id IS NOT NULL THEN 'EFECTIVO_CAJA' ELSE c.tipo_pago END, '')
             FROM compras c
             LEFT JOIN proveedores p ON p.id = c.proveedor_id
             LEFT JOIN usuarios u ON u.id = c.usuario_id
             WHERE substr(c.fecha_compra, 1, 10) BETWEEN ?1 AND ?2
             ORDER BY c.fecha_compra DESC, c.id DESC",
            libsql::params![rango.fecha_inicio, rango.fecha_fin],
        )
        .await
        .map_err(e500)?;
    let mut compras = Vec::new();
    while let Some(f) = filas.next().await.map_err(e500)? {
        let texto = |i: i32| f.get::<String>(i).ok().map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
        compras.push(CompraDelPeriodo {
            id: f.get(0).unwrap_or_default(),
            folio: f.get(1).unwrap_or_default(),
            fecha_compra: f.get(2).unwrap_or_default(),
            proveedor: f.get(3).unwrap_or_default(),
            proveedor_documento: texto(4),
            tipo_comprobante: texto(5),
            factura_numero: texto(6),
            total: f.get(7).unwrap_or_default(),
            tipo_pago: f.get(8).unwrap_or_default(),
            estado: f.get(9).unwrap_or_default(),
            estado_pago: f.get(10).unwrap_or_default(),
            saldo_pendiente: f.get(11).unwrap_or_default(),
            registrado_por: f.get(12).unwrap_or_default(),
            medio_pago: f.get(13).unwrap_or_default(),
        });
    }
    Ok(Json(compras))
}

// ---------------------------------------------------------------------------
// Registro de ventas para el contador: solo lo que se informó a SUNAT
// ---------------------------------------------------------------------------

/// Un comprobante (boleta, factura o nota de crédito) del registro de ventas.
/// Los montos salen del documento tal como se envió a SUNAT; una nota de
/// crédito va en negativo y un comprobante anulado (dado de baja) en 0.
#[derive(serde::Serialize, Debug, Clone, PartialEq)]
pub struct ComprobanteRegistro {
    /// "AAAA-MM-DD" de emisión (hora de Perú).
    pub fecha: String,
    /// Catálogo 01 de SUNAT: "01" factura, "03" boleta, "07" nota de crédito.
    pub tipo_cpe: String,
    pub serie: String,
    pub numero: i64,
    /// Catálogo 06: "6" RUC, "1" DNI, "-" sin documento (clientes varios).
    pub cliente_tipo_doc: String,
    pub cliente_numero: String,
    pub cliente_nombre: String,
    pub gravadas: f64,
    pub exoneradas: f64,
    pub inafectas: f64,
    pub gratuitas: f64,
    pub igv: f64,
    pub total: f64,
    pub moneda: String,
    pub tipo_cambio: Option<f64>,
    /// ACEPTADO, PENDIENTE (aún no confirmado por SUNAT) o ANULADO.
    pub estado: String,
    /// Nota de crédito: el comprobante que modifica ("BM01-15").
    pub referencia: Option<String>,
    pub folio_venta: String,
}

fn num_json(v: &serde_json::Value) -> f64 {
    v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok())).unwrap_or(0.0)
}

fn r2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

/// Fila del registro a partir del documento enviado a SUNAT (Greenter).
/// `signo` = -1 para las notas de crédito. Devuelve None si no hay documento.
fn registro_desde_documento(doc: &serde_json::Value, signo: f64) -> Option<ComprobanteRegistro> {
    if !doc.is_object() || doc.get("mtoImpVenta").is_none() {
        return None;
    }
    let s = |k: &str| doc[k].as_str().map(|t| t.trim().to_string()).unwrap_or_default();
    let m = |k: &str| r2(signo * num_json(&doc[k]));
    let ref_doc = doc["numDocfectado"].as_str().map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    Some(ComprobanteRegistro {
        fecha: s("fechaEmision").chars().take(10).collect(),
        tipo_cpe: s("tipoDoc"),
        serie: s("serie"),
        numero: s("correlativo").parse().unwrap_or(0),
        cliente_tipo_doc: doc["client"]["tipoDoc"].as_str().unwrap_or("-").trim().to_string(),
        cliente_numero: doc["client"]["numDoc"].as_str().unwrap_or("").trim().to_string(),
        cliente_nombre: doc["client"]["rznSocial"].as_str().unwrap_or("").trim().to_string(),
        gravadas: m("mtoOperGravadas"),
        exoneradas: m("mtoOperExoneradas"),
        inafectas: m("mtoOperInafectas"),
        gratuitas: m("mtoOperGratuitas"),
        igv: m("mtoIGV"),
        total: m("mtoImpVenta"),
        moneda: { let t = s("tipoMoneda"); if t.is_empty() { "PEN".into() } else { t } },
        tipo_cambio: None,
        estado: String::new(),
        referencia: ref_doc,
        folio_venta: String::new(),
    })
}

/// Un comprobante dado de baja va en el registro con sus montos en 0.
fn como_anulado(mut r: ComprobanteRegistro) -> ComprobanteRegistro {
    for v in [&mut r.gravadas, &mut r.exoneradas, &mut r.inafectas, &mut r.gratuitas, &mut r.igv, &mut r.total] {
        *v = 0.0;
    }
    r.estado = "ANULADO".into();
    r
}

/// Un día antes o después de "AAAA-MM-DD" (para no perder los de la noche,
/// que la base puede guardar con la fecha UTC del día siguiente).
fn dia_vecino(fecha: &str, dias: i64) -> String {
    chrono::NaiveDate::parse_from_str(fecha, "%Y-%m-%d")
        .map(|d| (d + chrono::Duration::days(dias)).format("%Y-%m-%d").to_string())
        .unwrap_or_else(|_| fecha.to_string())
}

/// GET /reportes/comprobantes-sunat?fecha_inicio&fecha_fin — registro de
/// ventas para el contador: boletas, facturas y notas de crédito informadas
/// a SUNAT (aceptadas o aún pendientes), sin notas de venta ni rechazados.
/// Solo el administrador.
pub async fn comprobantes_sunat(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<crate::models::auth::Claims>,
    Query(rango): Query<RangoFechas>,
) -> Result<Json<Vec<ComprobanteRegistro>>, (StatusCode, String)> {
    if !crate::middleware_auth::es_admin(&claims) {
        return Err((StatusCode::FORBIDDEN, "Solo el administrador descarga el registro de comprobantes.".into()));
    }
    let e500 = |e: libsql::Error| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    let conn = tenant.0.connect().map_err(e500)?;
    let (desde, hasta) = (dia_vecino(&rango.fecha_inicio, -1), dia_vecino(&rango.fecha_fin, 1));
    let mut salida: Vec<ComprobanteRegistro> = Vec::new();

    // Boletas y facturas.
    let mut filas = conn
        .query(
            "SELECT ce.tipo, COALESCE(ce.serie, ''), COALESCE(ce.numero, 0), ce.estado, COALESCE(ce.anulacion, ''),
                    COALESCE(ce.fecha_emision, v.fecha_hora), COALESCE(ce.cliente_documento, ''),
                    COALESCE(ce.cliente_nombre, c.nombre_razon_social, ''), CAST(v.total AS REAL), v.folio,
                    ca.documento, ce.tipo_cambio
             FROM comprobantes_electronicos ce
             JOIN ventas v ON v.id = ce.venta_id
             LEFT JOIN clientes c ON c.id = v.cliente_id
             LEFT JOIN comprobante_archivos ca ON ca.comprobante_id = ce.id
             WHERE ce.estado IN ('ACEPTADO', 'PENDIENTE') AND ce.serie IS NOT NULL
               AND substr(COALESCE(ce.fecha_emision, v.fecha_hora), 1, 10) BETWEEN ?1 AND ?2",
            libsql::params![desde.clone(), hasta.clone()],
        )
        .await
        .map_err(e500)?;
    while let Some(f) = filas.next().await.map_err(e500)? {
        let tipo: String = f.get(0).unwrap_or_default();
        let estado: String = f.get(3).unwrap_or_default();
        let anulacion: String = f.get(4).unwrap_or_default();
        let documento: Option<serde_json::Value> = f.get::<String>(10).ok().and_then(|t| serde_json::from_str(&t).ok());
        let mut r = match documento.as_ref().and_then(|d| registro_desde_documento(d, 1.0)) {
            Some(r) => r,
            None => {
                // Sin el documento guardado (comprobantes de FacturaLibre):
                // el total de la venta, sin desglose.
                let doc_cliente: String = f.get(6).unwrap_or_default();
                let doc_cliente = doc_cliente.trim().to_string();
                ComprobanteRegistro {
                    fecha: f.get::<String>(5).unwrap_or_default().chars().take(10).collect(),
                    tipo_cpe: if tipo == "FACTURA" { "01".into() } else { "03".into() },
                    serie: f.get(1).unwrap_or_default(),
                    numero: f.get(2).unwrap_or_default(),
                    cliente_tipo_doc: match doc_cliente.len() { 11 => "6".into(), 8 => "1".into(), _ => "-".into() },
                    cliente_numero: doc_cliente,
                    cliente_nombre: f.get(7).unwrap_or_default(),
                    gravadas: 0.0,
                    exoneradas: 0.0,
                    inafectas: 0.0,
                    gratuitas: 0.0,
                    igv: 0.0,
                    total: r2(f.get(8).unwrap_or(0.0)),
                    moneda: "PEN".into(),
                    tipo_cambio: None,
                    estado: String::new(),
                    referencia: None,
                    folio_venta: String::new(),
                }
            }
        };
        r.folio_venta = f.get(9).unwrap_or_default();
        r.tipo_cambio = f.get::<f64>(11).ok();
        r.estado = estado;
        if anulacion == "ANULADO" {
            r = como_anulado(r);
        }
        salida.push(r);
    }
    drop(filas);

    // Notas de crédito (restan). Una base sin la tabla no tiene notas.
    if let Ok(mut filas) = conn
        .query(
            "SELECT n.documento, n.estado, n.fecha_emision, COALESCE(v.folio, ''), n.serie, n.numero, CAST(n.total AS REAL)
             FROM notas_credito n
             LEFT JOIN ventas v ON v.id = n.venta_id
             WHERE n.estado IN ('ACEPTADO', 'PENDIENTE') AND substr(n.fecha_emision, 1, 10) BETWEEN ?1 AND ?2",
            libsql::params![desde, hasta],
        )
        .await
    {
        while let Some(f) = filas.next().await.map_err(e500)? {
            let documento: Option<serde_json::Value> = f.get::<String>(0).ok().and_then(|t| serde_json::from_str(&t).ok());
            let mut r = match documento.as_ref().and_then(|d| registro_desde_documento(d, -1.0)) {
                Some(r) => r,
                None => ComprobanteRegistro {
                    fecha: f.get::<String>(2).unwrap_or_default().chars().take(10).collect(),
                    tipo_cpe: "07".into(),
                    serie: f.get(4).unwrap_or_default(),
                    numero: f.get(5).unwrap_or_default(),
                    cliente_tipo_doc: "-".into(),
                    cliente_numero: String::new(),
                    cliente_nombre: String::new(),
                    gravadas: 0.0,
                    exoneradas: 0.0,
                    inafectas: 0.0,
                    gratuitas: 0.0,
                    igv: 0.0,
                    total: r2(-f.get::<f64>(6).unwrap_or(0.0)),
                    moneda: "PEN".into(),
                    tipo_cambio: None,
                    estado: String::new(),
                    referencia: None,
                    folio_venta: String::new(),
                },
            };
            r.estado = f.get(1).unwrap_or_default();
            r.folio_venta = f.get(3).unwrap_or_default();
            salida.push(r);
        }
    }

    // El corte exacto, con la fecha de emisión del documento (hora de Perú).
    salida.retain(|r| r.fecha.as_str() >= rango.fecha_inicio.as_str() && r.fecha.as_str() <= rango.fecha_fin.as_str());
    salida.sort_by(|a, b| (a.fecha.as_str(), a.tipo_cpe.as_str(), a.serie.as_str(), a.numero).cmp(&(b.fecha.as_str(), b.tipo_cpe.as_str(), b.serie.as_str(), b.numero)));
    Ok(Json(salida))
}

#[cfg(test)]
mod pruebas_registro {
    use super::*;
    use serde_json::json;

    #[test]
    fn fila_de_boleta_y_de_nota() {
        let boleta = json!({
            "tipoDoc": "03", "serie": "BM01", "correlativo": "15", "fechaEmision": "2026-12-15T22:10:00-05:00",
            "tipoMoneda": "PEN", "client": { "tipoDoc": "1", "numDoc": "12345678", "rznSocial": "JUAN PEREZ" },
            "mtoOperGravadas": 17.88, "mtoOperExoneradas": 0.0, "mtoOperInafectas": 0.0, "mtoOperGratuitas": 0.17,
            "mtoIGV": 3.22, "mtoImpVenta": 21.1
        });
        let r = registro_desde_documento(&boleta, 1.0).unwrap();
        assert_eq!((r.fecha.as_str(), r.tipo_cpe.as_str(), r.serie.as_str(), r.numero), ("2026-12-15", "03", "BM01", 15));
        assert_eq!((r.cliente_tipo_doc.as_str(), r.cliente_numero.as_str()), ("1", "12345678"));
        assert_eq!((r.gravadas, r.igv, r.total, r.gratuitas), (17.88, 3.22, 21.1, 0.17));
        let nota = json!({ "tipoDoc": "07", "serie": "BN01", "correlativo": "2", "fechaEmision": "2026-12-16T09:00:00-05:00",
            "numDocfectado": "BM01-15", "client": { "tipoDoc": "1", "numDoc": "12345678", "rznSocial": "JUAN PEREZ" },
            "mtoOperGravadas": 5.93, "mtoIGV": 1.07, "mtoImpVenta": 7.0 });
        let n = registro_desde_documento(&nota, -1.0).unwrap();
        assert_eq!((n.total, n.igv, n.referencia.as_deref()), (-7.0, -1.07, Some("BM01-15")));
        let a = como_anulado(r);
        assert_eq!((a.total, a.igv, a.estado.as_str()), (0.0, 0.0, "ANULADO"));
        assert!(registro_desde_documento(&json!({}), 1.0).is_none());
        assert_eq!(dia_vecino("2026-12-01", -1), "2026-11-30");
    }
}
