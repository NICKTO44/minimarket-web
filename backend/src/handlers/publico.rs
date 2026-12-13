use axum::{extract::{State, Path, Query}, http::StatusCode, Json};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

use crate::AppState;

#[derive(Serialize)]
pub struct ItemPublico {
    pub nombre: String,
    pub cantidad: f64,
    pub precio: f64,
}

#[derive(Serialize)]
pub struct ComprobantePublicoResponse {
    pub nombre_tienda: String,
    pub direccion: Option<String>,
    /// Establecimiento anexo desde donde emite (migración 0062), si tiene.
    pub sucursal: Option<String>,
    pub telefono: Option<String>,
    pub ruc_emisor: Option<String>,
    pub tipo: String,
    pub serie: Option<String>,
    pub numero: Option<i64>,
    pub hash: Option<String>,
    pub fecha_emision: Option<String>,
    pub igv: f64,
    pub total: f64,
    /// Desglose de IGV tal como se cobró (tasa y totales por tipo).
    pub igv_tasa: f64,
    pub op_gravadas: f64,
    pub op_exoneradas: f64,
    pub op_inafectas: f64,
    pub folio_venta: String,
    pub cliente_nombre: Option<String>,
    pub cliente_documento: Option<String>,
    pub items: Vec<ItemPublico>,
    /// Módulo DOLARES: "USD" si el comprobante es en dólares (los montos ya en US$).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub moneda: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tipo_cambio: Option<f64>,
    /// Módulo VENTA_GRATUITA: código del catálogo 07 y valor referencial sin
    /// IGV. Los precios de los ítems son el valor referencial.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gratuita: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub op_gratuitas: Option<f64>,
}

#[derive(Deserialize)]
pub struct ClaveEnlace {
    /// Firma del enlace (ver logica/enlace_publico.rs).
    pub k: Option<String>,
}

/// Mismo mensaje si falta la clave, si es incorrecta o si el comprobante no
/// existe: así no se puede averiguar qué números existen.
const ENLACE_NO_VALIDO: &str =
    "Este enlace no es válido o ya no está disponible. Pide al negocio que te reenvíe tu comprobante.";

/// Ruta PÚBLICA (sin login) para que un cliente final vea su comprobante
/// desde un link de WhatsApp. Deliberadamente restringida:
///   - Solo devuelve los datos de ESE comprobante puntual, identificado
///     por su id y la firma del enlace (?k=...) — nunca lista ni permite
///     explorar otros cambiando el número.
///   - No expone la dirección del cliente (solo nombre y documento, que
///     de todas formas ya aparecen impresos en cualquier boleta física).
///   - No incluye nada de configuración interna del negocio (token de
///     FacturaLibre, otros usuarios, otras ventas, etc.) — solo nombre,
///     dirección y teléfono de la tienda, que también son públicos en
///     cualquier boleta física.
pub async fn ver_comprobante_publico(
    State(state): State<Arc<AppState>>,
    Path((identificador, comprobante_id)): Path<(String, i64)>,
    Query(clave): Query<ClaveEnlace>,
) -> Result<Json<ComprobantePublicoResponse>, (StatusCode, String)> {
    let tienda = state
        .tiendas
        .buscar_por_identificador(&identificador)
        .await
        .map_err(|_| (StatusCode::NOT_FOUND, ENLACE_NO_VALIDO.to_string()))?;

    // El enlace tiene que traer la firma de ESTE comprobante de ESTE negocio.
    // Sin ella no se muestra nada (antes bastaba cambiar el número).
    let firma_ok = clave
        .k
        .as_deref()
        .is_some_and(|k| crate::logica::enlace_publico::es_valida(tienda.id, comprobante_id, k));
    if !firma_ok {
        return Err((StatusCode::NOT_FOUND, ENLACE_NO_VALIDO.to_string()));
    }

    let db = state
        .tiendas
        .conectar_cacheado(&tienda)
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "No se pudo conectar al negocio".to_string()))?;

    let conn = db.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut r = conn
        .query(
            "SELECT ce.tipo, ce.serie, ce.numero, ce.hash, substr(ce.fecha_emision,1,10),
                    ce.cliente_documento, ce.cliente_nombre, v.id, v.folio, v.total
             FROM comprobantes_electronicos ce
             JOIN ventas v ON v.id = ce.venta_id
             WHERE ce.id = ?1",
            libsql::params![comprobante_id],
        )
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let row = match r.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
        Some(row) => row,
        None => return Err((StatusCode::NOT_FOUND, ENLACE_NO_VALIDO.to_string())),
    };

    let tipo: String = row.get(0).unwrap_or_default();
    let serie: Option<String> = row.get(1).ok();
    let numero: Option<i64> = row.get(2).ok();
    let hash: Option<String> = row.get(3).ok();
    let fecha_emision: Option<String> = row.get(4).ok();
    let cliente_documento: Option<String> = row.get(5).ok();
    let cliente_nombre: Option<String> = row.get(6).ok();
    let venta_id: i64 = row.get(7).unwrap_or_default();
    let folio_venta: String = row.get(8).unwrap_or_default();
    let total: f64 = row.get(9).unwrap_or_default();

    // Desglose de IGV como se cobró; si algo fallara al leerlo, lo de siempre
    // (todo gravado al 18 %).
    let mut lineas_venta = None;
    let desglose = match crate::handlers::igv::desglose_venta(&conn, venta_id).await {
        Ok((l, d)) => {
            lineas_venta = Some(l);
            d
        }
        Err(_) => crate::logica::igv::desglosar(
            total,
            &[(total, crate::logica::igv::Afectacion::Gravado)],
            crate::logica::igv::TASA_GENERAL,
        ),
    };
    let mut igv = desglose.igv;

    let mut ri = conn
        .query(
            "SELECT COALESCE(dv.nombre_producto, p.nombre), dv.cantidad, dv.precio_unitario
             FROM detalles_venta dv JOIN productos p ON p.id = dv.producto_id
             WHERE dv.venta_id = ?1 ORDER BY dv.id",
            libsql::params![venta_id],
        )
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut items = Vec::new();
    while let Some(row) = ri.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
        items.push(ItemPublico {
            nombre: row.get(0).unwrap_or_default(),
            cantidad: row.get(1).unwrap_or_default(),
            precio: row.get(2).unwrap_or_default(),
        });
    }
    // Lo de afuera (módulo VENTA_FUERA_INVENTARIO) también va en el
    // comprobante del cliente, con el total completo. Sin nada de afuera no
    // cambia nada.
    let mut total = total;
    if let Some(f) = crate::handlers::fuera_inventario::de_venta(&conn, venta_id).await {
        total = ((total + f.total) * 100.0).round() / 100.0;
        for l in f.lineas {
            items.push(ItemPublico { nombre: l.nombre, cantidad: l.cantidad, precio: l.precio_unitario });
        }
    }

    let mut rcfg = conn
        .query("SELECT nombre_tienda, direccion, telefono, ruc FROM configuracion_tienda LIMIT 1", ())
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let (nombre_tienda, direccion, telefono, ruc_emisor): (String, Option<String>, Option<String>, Option<String>) =
        match rcfg.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
            Some(row) => (
                row.get(0).unwrap_or_else(|_| tienda.nombre_negocio.clone()),
                row.get(1).ok(),
                row.get(2).ok(),
                row.get(3).ok(),
            ),
            None => (tienda.nombre_negocio.clone(), None, None, None),
        };

    let sucursal = crate::handlers::facturacion_directa::sucursal_del_negocio(&conn).await.map(|(_, d)| d);

    // Venta gratuita: el valor referencial sin IGV, igual que en el XML.
    let gratuita = crate::handlers::igv::gratuita_de_venta(&conn, venta_id).await;
    let op_gratuitas = match (&gratuita, &lineas_venta) {
        (Some(_), Some(lineas)) => {
            let l: Vec<_> = lineas.iter().map(|x| crate::logica::gratuita::linea(x.cantidad, x.precio_unitario, desglose.tasa)).collect();
            Some(crate::logica::gratuita::totales(&l).0)
        }
        _ => None,
    };

    // Módulo DOLARES: un comprobante en US$ se ve con sus montos en dólares.
    let mut desglose = desglose;
    let moneda = crate::handlers::dolares::moneda_de_venta(&conn, venta_id).await;
    if let (Some(m), Some(lineas)) = (&moneda, lineas_venta) {
        if let Ok((en_dolares, d)) = crate::handlers::dolares::lineas_en_moneda(&conn, venta_id, lineas, desglose.tasa, m).await {
            if en_dolares.len() == items.len() {
                for (item, l) in items.iter_mut().zip(&en_dolares) {
                    item.precio = l.precio_unitario;
                }
            }
            total = d.total;
            igv = d.igv;
            desglose = d;
        }
    }

    Ok(Json(ComprobantePublicoResponse {
        nombre_tienda,
        direccion,
        sucursal,
        telefono,
        ruc_emisor,
        tipo,
        serie,
        numero,
        hash,
        fecha_emision,
        igv,
        total,
        igv_tasa: desglose.tasa,
        op_gravadas: desglose.gravadas,
        op_exoneradas: desglose.exoneradas,
        op_inafectas: desglose.inafectas,
        folio_venta,
        cliente_nombre,
        cliente_documento,
        items,
        moneda: moneda.as_ref().map(|m| m.moneda.clone()),
        tipo_cambio: moneda.as_ref().map(|m| m.tipo_cambio),
        gratuita,
        op_gratuitas,
    }))
}