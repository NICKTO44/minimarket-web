use axum::{extract::{Extension, Path}, Json, http::StatusCode};
use std::sync::Arc;

use crate::handlers::ganancias;
use crate::tenants::TenantDb;
use crate::models::producto::*;

/// Unidades de medida soportadas: el catálogo vive en handlers/unidades.rs
/// (no en un CHECK de SQLite), para que agregar una nueva sea solo un
/// cambio de código + redeploy, sin tocar ninguna base de tenant.
/// Stock que se puede vender, para usar dentro de un SELECT sobre
/// `productos p`. Con vencimiento: solo los lotes vigentes (vencen hoy o
/// después, hora de Lima; igual que la venta, ventas.rs). Sin vencimiento:
/// el stock de siempre.
macro_rules! stock_vendible {
    () => {
        "CASE WHEN p.lleva_vencimiento = 1 THEN CAST(COALESCE((
            SELECT SUM(l.cantidad) FROM lotes_producto l
            WHERE l.producto_id = p.id AND l.activo = 1 AND l.cantidad > 0
              AND date(l.fecha_vencimiento) >= date('now', '-5 hours')
        ), 0) AS REAL) ELSE p.stock END"
    };
}

pub(crate) fn unidad_valida(unidad: &str) -> bool {
    crate::handlers::unidades::es_valida(unidad)
}

pub async fn listar_productos(
    Extension(tenant): Extension<Arc<TenantDb>>,
) -> Result<Json<Vec<Producto>>, StatusCode> {
    consultar_productos(&tenant, 1, None).await.map(Json)
}

#[derive(Debug, serde::Deserialize)]
pub struct IdsProductos {
    /// Ids separados por coma: "12,40,41".
    pub ids: Option<String>,
}

/// GET /productos/actualizados?ids=12,40 — los mismos datos que la lista de
/// productos, pero solo de esos productos (activos). El punto de venta lo
/// pide tras cada venta para ver el stock nuevo de lo vendido sin volver a
/// leer todo el catálogo (cada fila recorrida cuenta en Turso). Hasta 300.
pub async fn productos_actualizados(
    Extension(tenant): Extension<Arc<TenantDb>>,
    axum::extract::Query(q): axum::extract::Query<IdsProductos>,
) -> Result<Json<Vec<Producto>>, StatusCode> {
    let ids = ids_de_texto(q.ids.as_deref().unwrap_or(""));
    if ids.is_empty() {
        return Ok(Json(Vec::new()));
    }
    consultar_productos(&tenant, 1, Some(&ids)).await.map(Json)
}

/// Lee "12, 40,x,12" como [12, 40]: solo números positivos, sin repetir,
/// como mucho 300. Lo demás se ignora.
pub fn ids_de_texto(texto: &str) -> Vec<i64> {
    let mut ids: Vec<i64> = Vec::new();
    for parte in texto.split(',') {
        if let Ok(id) = parte.trim().parse::<i64>() {
            if id > 0 && !ids.contains(&id) {
                ids.push(id);
            }
        }
        if ids.len() >= 300 {
            break;
        }
    }
    ids
}

/// Productos desactivados (activo = 0): los que se "archivaron" porque ya
/// tenían ventas o compras. Se listan aparte en Inventario para poder
/// reactivarlos.
pub async fn listar_productos_desactivados(
    Extension(tenant): Extension<Arc<TenantDb>>,
) -> Result<Json<Vec<Producto>>, StatusCode> {
    consultar_productos(&tenant, 0, None).await.map(Json)
}

async fn consultar_productos(tenant: &TenantDb, activo: i64, solo_ids: Option<&[i64]>) -> Result<Vec<Producto>, StatusCode> {
    let conn = tenant.0.connect().map_err(|e| {
        eprintln!("❌ Error conectando en listar_productos: {}", e);
        StatusCode::INTERNAL_SERVER_ERROR
    })?;

    // controla_stock llegó con la migración 0007 y carta_fecha/agotado con
    // la 0009; si esta base todavía no las tiene, se lista igual que antes.
    // Con vencimiento, el stock que se muestra es el que se puede vender
    // (ver stock_vendible!).
    const SQL_BASE: &str = concat!(
        "SELECT p.id, p.codigo, p.nombre, p.descripcion, p.precio, ",
        stock_vendible!(),
        ", p.stock_minimo,
                    p.unidad_medida, p.categoria_id, c.nombre, p.descuento_porcentaje,
                    p.lleva_vencimiento, p.imagen_url, p.activo, p.precio_compra"
    );
    const SQL_DESDE: &str = " FROM productos p
             LEFT JOIN categorias c ON p.categoria_id = c.id
             WHERE p.activo = ?1";
    // Solo algunos productos (tras una venta): los ids ya vienen como números.
    let desde_texto = match solo_ids {
        Some(ids) if !ids.is_empty() => format!(
            "{} AND p.id IN ({})",
            SQL_DESDE,
            ids.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(",")
        ),
        _ => SQL_DESDE.to_string(),
    };
    let desde = desde_texto.as_str();
    // Por nombre (siempre) o por código interno si el negocio marcó la casilla
    // en Configuración (migración 0072). La pantalla y los Excel siguen este orden.
    let orden = crate::handlers::configuracion::sql_orden_productos(&conn).await;
    // Platos de la carta del día: solo los de hoy y solo entre los activos
    // (los de días pasados no aparecen ni en "desactivados").
    let hoy = crate::handlers::carta::hoy_lima();
    let con_carta = format!(
        "{}, p.controla_stock, p.carta_fecha IS NOT NULL, COALESCE(p.agotado, 0){} AND (p.carta_fecha IS NULL OR (?1 = 1 AND p.carta_fecha = ?2)){}",
        SQL_BASE, desde, orden
    );
    // IGV por producto/categoría (migración 0012): efectivo, propio del
    // producto y el de su categoría.
    let con_igv = format!(
        "{}, p.controla_stock, p.carta_fecha IS NOT NULL, COALESCE(p.agotado, 0),
            COALESCE(p.afectacion_igv, c.afectacion_igv, 'GRAVADO'), p.afectacion_igv, COALESCE(c.afectacion_igv, 'GRAVADO'){} AND (p.carta_fecha IS NULL OR (?1 = 1 AND p.carta_fecha = ?2)){}",
        SQL_BASE, desde, orden
    );
    // Tallas y colores (migración 0017): modelo, talla y color de cada producto.
    let con_modelo = con_igv.replacen(
        SQL_DESDE,
        &format!(", p.modelo_id, p.modelo_nombre, p.talla, p.color{}", SQL_DESDE),
        1,
    );
    let intento_modelo = conn.query(&con_modelo, libsql::params![activo, hoy.clone()]).await;
    let (mut rows, columnas) = if let Ok(rows) = intento_modelo {
        (rows, 4)
    } else if let Ok(rows) = conn.query(&con_igv, libsql::params![activo, hoy.clone()]).await {
        (rows, 3)
    } else {
      match conn.query(&con_carta, libsql::params![activo, hoy]).await {
        Ok(rows) => (rows, 2),
        Err(_) => match conn
            .query(&format!("{}, p.controla_stock{}{}", SQL_BASE, desde, orden), libsql::params![activo])
            .await
        {
            Ok(rows) => (rows, 1),
            Err(_) => (
                conn.query(&format!("{}{}{}", SQL_BASE, desde, orden), libsql::params![activo])
                    .await
                    .map_err(|e| {
                        eprintln!("❌ Error en el SELECT de listar_productos: {}", e);
                        StatusCode::INTERNAL_SERVER_ERROR
                    })?,
                0,
            ),
        },
      }
    };

    let mut productos = Vec::new();
    while let Some(row) = rows.next().await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)? {
        productos.push(Producto {
            id: row.get(0).unwrap_or_default(),
            codigo: row.get(1).unwrap_or_default(),
            nombre: row.get(2).unwrap_or_default(),
            descripcion: row.get(3).ok(),
            precio: row.get(4).unwrap_or_default(),
            stock: row.get(5).unwrap_or_default(),
            stock_minimo: row.get(6).unwrap_or_default(),
            unidad_medida: row.get(7).unwrap_or_default(),
            categoria_id: row.get(8).unwrap_or_default(),
            categoria_nombre: row.get(9).ok(),
            descuento_porcentaje: row.get(10).unwrap_or(0.0),
            lleva_vencimiento: row.get::<i64>(11).unwrap_or(0) == 1,
            imagen_url: row.get(12).ok(),
            activo: row.get::<i64>(13).unwrap_or(1) == 1,
            precio_compra: row.get(14).unwrap_or(0.0),
            controla_stock: if columnas >= 1 { row.get::<i64>(15).unwrap_or(1) == 1 } else { true },
            carta_dia: columnas >= 2 && row.get::<i64>(16).unwrap_or(0) == 1,
            agotado: columnas >= 2 && row.get::<i64>(17).unwrap_or(0) == 1,
            afectacion_igv: if columnas >= 3 { row.get(18).unwrap_or_else(|_| "GRAVADO".to_string()) } else { "GRAVADO".to_string() },
            afectacion_propia: if columnas >= 3 { row.get(19).ok() } else { None },
            afectacion_categoria: if columnas >= 3 { row.get(20).unwrap_or_else(|_| "GRAVADO".to_string()) } else { "GRAVADO".to_string() },
            modelo_id: if columnas >= 4 { row.get::<i64>(21).ok() } else { None },
            modelo_nombre: if columnas >= 4 { row.get::<String>(22).ok() } else { None },
            talla: if columnas >= 4 { row.get::<String>(23).ok().filter(|t| !t.is_empty()) } else { None },
            color: if columnas >= 4 { row.get::<String>(24).ok().filter(|t| !t.is_empty()) } else { None },
        });
    }

    Ok(productos)
}

pub async fn productos_stock_bajo(
    Extension(tenant): Extension<Arc<TenantDb>>,
) -> Result<Json<Vec<Producto>>, StatusCode> {
    let conn = tenant.0.connect().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    // Los preparados al momento (controla_stock = 0) no tienen stock que
    // reponer, así que no se listan como "stock bajo".
    // Con vencimiento cuenta solo lo vigente: un producto con todo vencido
    // está en cero aunque sus lotes sigan sin descartar.
    const SQL_STOCK_BAJO: &str = concat!(
        "SELECT * FROM (SELECT p.id, p.codigo, p.nombre, ",
        stock_vendible!(),
        " AS stock_vendible, p.stock_minimo, p.unidad_medida, c.nombre
             FROM productos p
             LEFT JOIN categorias c ON p.categoria_id = c.id
             WHERE p.activo = 1 FILTRO) p WHERE p.stock_vendible <= p.stock_minimo"
    );
    const SQL_ORDEN: &str = " ORDER BY (p.stock_vendible - p.stock_minimo), p.nombre";
    let mut rows = match conn
        .query(&format!("{}{}", SQL_STOCK_BAJO.replace("FILTRO", "AND p.controla_stock = 1"), SQL_ORDEN), ())
        .await
    {
        Ok(rows) => rows,
        Err(_) => conn
            .query(&format!("{}{}", SQL_STOCK_BAJO.replace("FILTRO", ""), SQL_ORDEN), ())
            .await
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?,
    };

    let mut productos = Vec::new();
    while let Some(row) = rows.next().await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)? {
        productos.push(Producto {
            id: row.get(0).unwrap_or_default(),
            codigo: row.get(1).unwrap_or_default(),
            nombre: row.get(2).unwrap_or_default(),
            descripcion: None,
            precio: 0.0,
            stock: row.get(3).unwrap_or_default(),
            stock_minimo: row.get(4).unwrap_or_default(),
            unidad_medida: row.get(5).unwrap_or_default(),
            categoria_id: 0,
            categoria_nombre: row.get(6).ok(),
            descuento_porcentaje: 0.0,
            lleva_vencimiento: false,
            imagen_url: None,
            activo: true,
            precio_compra: 0.0,
            controla_stock: true,
            carta_dia: false,
            agotado: false,
            afectacion_igv: "GRAVADO".to_string(),
            afectacion_propia: None,
            afectacion_categoria: "GRAVADO".to_string(),
            modelo_id: None,
            modelo_nombre: None,
            talla: None,
            color: None,
        });
    }

    Ok(Json(productos))
}

pub async fn obtener_categorias(
    Extension(tenant): Extension<Arc<TenantDb>>,
) -> Result<Json<Vec<Categoria>>, StatusCode> {
    let conn = tenant.0.connect().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    // afectacion_igv llegó con la migración 0012; sin ella, todo es gravado.
    let mut rows = match conn
        .query("SELECT id, nombre, COALESCE(afectacion_igv, 'GRAVADO') FROM categorias WHERE activo = 1 ORDER BY nombre", ())
        .await
    {
        Ok(rows) => rows,
        Err(_) => conn
            .query("SELECT id, nombre, 'GRAVADO' FROM categorias WHERE activo = 1 ORDER BY nombre", ())
            .await
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?,
    };

    let mut categorias = Vec::new();
    while let Some(row) = rows.next().await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)? {
        categorias.push(Categoria {
            id: row.get(0).unwrap_or_default(),
            nombre: row.get(1).unwrap_or_default(),
            afectacion_igv: row.get(2).unwrap_or_else(|_| "GRAVADO".to_string()),
        });
    }

    Ok(Json(categorias))
}

/// Nuevo -- antes no existía forma de crear categorías desde la
/// interfaz, todo negocio dependía de las 10 categorías de minimarket
/// que schema.sql insertaba por defecto. Ahora cada negocio arma las
/// suyas propias, sin importar su rubro.
pub async fn crear_categoria(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Json(payload): Json<NuevaCategoria>,
) -> Result<Json<Categoria>, (StatusCode, String)> {
    if payload.nombre.trim().is_empty() {
        return Err((StatusCode::BAD_REQUEST, "El nombre de la categoría es obligatorio.".into()));
    }

    let conn = tenant.0.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    conn.execute(
        "INSERT INTO categorias (nombre, descripcion) VALUES (?1, ?2)",
        libsql::params![payload.nombre.trim().to_string(), payload.descripcion.clone()],
    )
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Error al crear categoría (¿nombre duplicado?): {}", e)))?;

    let id = conn.last_insert_rowid();

    Ok(Json(Categoria { id, nombre: payload.nombre.trim().to_string(), afectacion_igv: "GRAVADO".to_string() }))
}

// Si el producto es perecible (lleva_vencimiento), el stock inicial se
// fuerza a 0 — el trigger de lotes lo calcula solo apenas se cree el
// primer lote. Mismo patrón defensivo que usaba Lubricentro con
// productos que tienen variantes/tallas.
pub async fn agregar_producto(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Json(payload): Json<NuevoProducto>,
) -> Result<Json<ProductoResponse>, (StatusCode, String)> {
    if !unidad_valida(&payload.unidad_medida) {
        return Err((StatusCode::BAD_REQUEST, format!("Unidad de medida no reconocida: {}", payload.unidad_medida)));
    }

    let conn = tenant.0.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    crate::handlers::carta::revisar_categoria_fija(&conn, payload.categoria_id, None).await?;

    // Código repetido: mensaje claro en vez del error técnico de la base.
    // Si pertenece a un producto desactivado, lo correcto es reactivarlo
    // (conserva su historial) en lugar de crear un duplicado.
    let mut r_codigo = conn
        .query("SELECT nombre, activo FROM productos WHERE codigo = ?1", libsql::params![payload.codigo.clone()])
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if let Some(fila) = r_codigo.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
        let nombre_existente: String = fila.get(0).unwrap_or_default();
        let activo: i64 = fila.get(1).unwrap_or(1);
        let mensaje = if activo == 0 {
            format!(
                "El código {} pertenece a \"{}\", que está desactivado. Reactívalo desde Inventario → Desactivados en lugar de crear uno nuevo.",
                payload.codigo, nombre_existente
            )
        } else {
            format!("Ya existe un producto con el código {}: \"{}\".", payload.codigo, nombre_existente)
        };
        return Err((StatusCode::CONFLICT, mensaje));
    }
    drop(r_codigo);
    // Presentaciones (migración 0064): el código tampoco puede ser el de un
    // six pack o una caja (al escanearlo no se sabría qué agregar).
    if let Ok(mut r) = conn
        .query(
            "SELECT p.nombre, pp.nombre FROM producto_presentaciones pp JOIN productos p ON p.id = pp.producto_id
             WHERE pp.activo = 1 AND p.activo = 1 AND lower(pp.codigo_barras) = lower(?1) LIMIT 1",
            libsql::params![payload.codigo.clone()],
        )
        .await
    {
        if let Ok(Some(f)) = r.next().await {
            let producto: String = f.get(0).unwrap_or_default();
            let pres: String = f.get(1).unwrap_or_default();
            return Err((
                StatusCode::CONFLICT,
                format!("El código {} ya es de \"{}\" de {}.", payload.codigo, pres, producto),
            ));
        }
    }

    // Reporte de ganancias encendido: el precio de compra es obligatorio.
    let con_ganancias = ganancias::activo(&conn).await;
    if con_ganancias {
        ganancias::exigir_precio(payload.controla_stock.unwrap_or(true), payload.precio_compra)?;
    }

    let lleva_vencimiento = payload.lleva_vencimiento.unwrap_or(false);
    let stock_inicial = if lleva_vencimiento { 0.0 } else { payload.stock };

    conn.execute(
        "INSERT INTO productos (codigo, nombre, descripcion, precio, stock, stock_minimo, unidad_medida,
            categoria_id, descuento_porcentaje, lleva_vencimiento, imagen_url, precio_compra)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
        libsql::params![
            payload.codigo.clone(), payload.nombre.clone(), payload.descripcion.clone(),
            payload.precio, stock_inicial, payload.stock_minimo, payload.unidad_medida.clone(),
            payload.categoria_id, payload.descuento_porcentaje.unwrap_or(0.0),
            if lleva_vencimiento { 1 } else { 0 },
            payload.imagen_url.clone(), payload.precio_compra.unwrap_or(0.0)
        ],
    ).await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Error al agregar producto (¿código duplicado?): {}", e)))?;

    let producto_id = conn.last_insert_rowid();

    if let Some(controla) = payload.controla_stock {
        conn.execute(
            "UPDATE productos SET controla_stock = ?1 WHERE id = ?2",
            libsql::params![controla as i64, producto_id],
        ).await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    }

    // Su costo arranca en el precio de compra y el stock inicial cuenta
    // como mercadería que entró.
    if con_ganancias {
        ganancias::conciliar(&conn, &ganancias::Foto::new(), &ganancias::Donde::Producto(producto_id), "PRODUCTO", None, true).await;
    }

    Ok(Json(ProductoResponse {
        success: true,
        message: "Producto agregado exitosamente".into(),
        producto_id: Some(producto_id),
    }))
}

// Si el producto es perecible, el stock del formulario se IGNORA — se
// mantiene el que ya está calculado por los lotes, para no desincronizar
// el stock real con lo que dice FEFO. Mismo patrón que usaba Lubricentro
// con productos de variantes en actualizar_producto.
pub async fn actualizar_producto(
    Extension(tenant): Extension<Arc<TenantDb>>,
    claims: Option<Extension<crate::models::auth::Claims>>,
    Path(id): Path<i64>,
    Json(payload): Json<ActualizarProducto>,
) -> Result<Json<ProductoResponse>, (StatusCode, String)> {
    if !unidad_valida(&payload.unidad_medida) {
        return Err((StatusCode::BAD_REQUEST, format!("Unidad de medida no reconocida: {}", payload.unidad_medida)));
    }

    let conn = tenant.0.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let lleva_vencimiento = payload.lleva_vencimiento.unwrap_or(false);

    // Traemos el estado actual del producto una sola vez: sirve tanto para
    // no desincronizar el stock de perecibles (ya existía) como para NO
    // pisar imagen_url con NULL cuando el payload no trae una foto nueva
    // (bug reportado 2026-09-13: al editar solo el nombre, se borraba la
    // imagen porque el UPDATE siempre escribía payload.imagen_url tal cual,
    // y el frontend no reenvía la imagen existente si el usuario no eligió
    // una nueva).
    let mut r_actual = conn.query(
        "SELECT stock, imagen_url, categoria_id FROM productos WHERE id = ?1",
        libsql::params![id],
    ).await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let (stock_actual, imagen_actual, categoria_actual): (f64, Option<String>, Option<i64>) =
        match r_actual.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
            Some(row) => (row.get(0).unwrap_or(0.0), row.get(1).ok(), row.get(2).ok()),
            None => (0.0, None, None),
        };
    drop(r_actual);
    crate::handlers::carta::revisar_categoria_fija(&conn, payload.categoria_id, categoria_actual).await?;

    let stock_a_guardar = if lleva_vencimiento {
        stock_actual
    } else {
        payload.stock
    };

    // Reporte de ganancias encendido: precio de compra obligatorio, y se
    // anota cómo estaba el producto para recalcular su costo promedio si
    // entra mercadería. Apagado, nada de esto se ejecuta.
    let antes_ganancias = if ganancias::activo(&conn).await {
        let antes = ganancias::foto(&conn, &ganancias::Donde::Producto(id)).await;
        let controla = payload.controla_stock.unwrap_or_else(|| antes.get(&id).map(|f| f.controla_stock).unwrap_or(true));
        ganancias::exigir_precio(controla, payload.precio_compra)?;
        Some(antes)
    } else {
        None
    };

    // Solo reemplazamos la imagen si el payload trae una URL nueva y no
    // vacía; si no, conservamos la que ya estaba guardada.
    let imagen_a_guardar = match payload.imagen_url.clone() {
        Some(nueva) if !nueva.trim().is_empty() => Some(nueva),
        _ => imagen_actual,
    };

    conn.execute(
        "UPDATE productos SET codigo=?1, nombre=?2, descripcion=?3, precio=?4, stock=?5,
            stock_minimo=?6, unidad_medida=?7, categoria_id=?8, descuento_porcentaje=?9,
            lleva_vencimiento=?10, imagen_url=?11, precio_compra=?12,
            fecha_actualizacion = datetime('now','localtime')
         WHERE id = ?13",
        libsql::params![
            payload.codigo.clone(), payload.nombre.clone(), payload.descripcion.clone(),
            payload.precio, stock_a_guardar, payload.stock_minimo, payload.unidad_medida.clone(),
            payload.categoria_id, payload.descuento_porcentaje.unwrap_or(0.0),
            if lleva_vencimiento { 1 } else { 0 },
            imagen_a_guardar, payload.precio_compra.unwrap_or(0.0), id
        ],
    ).await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Error al actualizar: {}", e)))?;

    if let Some(controla) = payload.controla_stock {
        conn.execute(
            "UPDATE productos SET controla_stock = ?1 WHERE id = ?2",
            libsql::params![controla as i64, id],
        ).await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    }

    // Kárdex: el stock cambiado a mano al editar el producto.
    if !lleva_vencimiento && (stock_a_guardar - stock_actual).abs() > 0.000_001 {
        crate::handlers::kardex::anotar(
            &conn, id, "AJUSTE", stock_a_guardar - stock_actual, stock_actual, stock_a_guardar,
            claims.map(|c| c.0.sub), None, "Stock cambiado al editar el producto",
        ).await;
    }

    if let Some(antes) = &antes_ganancias {
        ganancias::conciliar(&conn, antes, &ganancias::Donde::Producto(id), "PRODUCTO", None, true).await;
    }

    Ok(Json(ProductoResponse {
        success: true,
        message: "Producto actualizado exitosamente".into(),
        producto_id: Some(id),
    }))
}

// Misma protección que Lubricentro: solo se elimina si el producto nunca
// se usó en una venta o una compra. Si ya tiene historial real, en vez de
// borrar se debe desactivar (activo = 0) — eso lo maneja el frontend
// llamando a este mismo endpoint, que devuelve success:false si no se
// puede borrar, y el frontend decide ofrecer "desactivar" en su lugar.
pub async fn eliminar_producto(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Path(id): Path<i64>,
) -> Result<Json<ProductoResponse>, (StatusCode, String)> {
    let conn = tenant.0.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut r1 = conn.query("SELECT COUNT(*) FROM detalles_venta WHERE producto_id = ?1", libsql::params![id])
        .await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let usado_ventas: i64 = match r1.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
        Some(row) => row.get(0).unwrap_or(0), None => 0,
    };

    let mut r2 = conn.query("SELECT COUNT(*) FROM detalles_compra WHERE producto_id = ?1", libsql::params![id])
        .await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let usado_compras: i64 = match r2.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
        Some(row) => row.get(0).unwrap_or(0), None => 0,
    };

    if usado_ventas > 0 || usado_compras > 0 {
        return Ok(Json(ProductoResponse {
            success: false,
            message: "Este producto ya tiene historial de ventas o compras, no se puede eliminar. Puedes desactivarlo en su lugar.".into(),
            producto_id: Some(id),
        }));
    }

    conn.execute("DELETE FROM productos WHERE id = ?1", libsql::params![id])
        .await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Error al eliminar: {}", e)))?;

    Ok(Json(ProductoResponse {
        success: true,
        message: "Producto eliminado".into(),
        producto_id: Some(id),
    }))
}

pub async fn desactivar_producto(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Path(id): Path<i64>,
) -> Result<Json<ProductoResponse>, (StatusCode, String)> {
    let conn = tenant.0.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    conn.execute(
        "UPDATE productos SET activo = 0, fecha_actualizacion = datetime('now','localtime') WHERE id = ?1",
        libsql::params![id],
    ).await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Error al desactivar: {}", e)))?;

    Ok(Json(ProductoResponse {
        success: true,
        message: "Producto desactivado".into(),
        producto_id: Some(id),
    }))
}

/// Vuelve a activar un producto desactivado: reaparece en el POS y en el
/// inventario con su mismo código, stock e historial.
pub async fn reactivar_producto(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Path(id): Path<i64>,
) -> Result<Json<ProductoResponse>, (StatusCode, String)> {
    let conn = tenant.0.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let filas = conn.execute(
        "UPDATE productos SET activo = 1, fecha_actualizacion = datetime('now','localtime') WHERE id = ?1 AND activo = 0",
        libsql::params![id],
    ).await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Error al reactivar: {}", e)))?;

    if filas == 0 {
        return Err((StatusCode::NOT_FOUND, "El producto no existe o ya está activo".into()));
    }

    Ok(Json(ProductoResponse {
        success: true,
        message: "Producto reactivado".into(),
        producto_id: Some(id),
    }))
}
