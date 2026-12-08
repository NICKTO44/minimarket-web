use axum::{extract::{Extension, Query, Path}, http::{StatusCode, header}, response::{IntoResponse, Response}, body::Body, Json};
use serde::Deserialize;
use std::sync::Arc;

use crate::tenants::TenantDb;
use crate::models::comprobante::ComprobanteResumen;

#[derive(Deserialize)]
pub struct FiltrosComprobante {
    pub tipo: Option<String>,
    pub estado: Option<String>,
    /// Solo el comprobante (o la nota simple) de esa venta. Lo usa Reportes
    /// para mostrar el documento en modo lectura.
    pub venta_id: Option<i64>,
}

pub async fn listar_comprobantes(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<crate::models::auth::Claims>,
    Query(filtros): Query<FiltrosComprobante>,
) -> Result<Json<Vec<ComprobanteResumen>>, StatusCode> {
    let conn = tenant.0.connect().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    // El RUC del emisor es el mismo para toda la tienda — se trae una
    // sola vez, no por cada fila, y se copia en cada comprobante para
    // que el frontend tenga todo lo que necesita para el QR sin tener
    // que pedirlo aparte.
    let mut r_ruc = conn
        .query("SELECT ruc FROM configuracion_tienda LIMIT 1", ())
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let ruc_emisor: Option<String> = match r_ruc.next().await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)? {
        Some(row) => row.get(0).ok(),
        None => None,
    };

    // Los enlaces del XML y del CDR van al final de la consulta. Si una base
    // no los tuviera, se repite la consulta de siempre (sin ellos) y la
    // pantalla simplemente no ofrece esas descargas.
    let armar_sql = |con_archivos: bool| {
        let mut sql = format!(
            "SELECT ce.id, v.id, v.folio, COALESCE(ce.tipo, 'NINGUNO'), ce.serie, ce.numero,
                c.nombre_razon_social, v.total, ce.estado, v.fecha_hora, ce.mensaje_sunat, ce.enlace_pdf,
                ce.hash, ce.cliente_documento, substr(COALESCE(ce.fecha_emision, v.fecha_hora), 1, 10){}
         FROM ventas v
         LEFT JOIN comprobantes_electronicos ce ON ce.venta_id = v.id
         LEFT JOIN clientes c ON c.id = v.cliente_id
         WHERE v.estado = 'COMPLETADA'",
            // Emitidos directo a SUNAT: el XML y el CDR están en
            // comprobante_archivos (migración 0020), no en un enlace.
            if con_archivos {
                ", ce.enlace_xml, ce.enlace_cdr,
                 (SELECT a.xml IS NOT NULL FROM comprobante_archivos a WHERE a.comprobante_id = ce.id),
                 (SELECT a.cdr_zip IS NOT NULL FROM comprobante_archivos a WHERE a.comprobante_id = ce.id),
                 ce.proveedor"
            } else {
                ""
            }
        );

        let mut idx = 1;
        if filtros.tipo.is_some() {
            sql.push_str(&format!(" AND COALESCE(ce.tipo, 'NINGUNO') = ?{}", idx));
            idx += 1;
        }
        if filtros.estado.is_some() {
            sql.push_str(&format!(" AND ce.estado = ?{}", idx));
        }
        // Es un número (i64 ya validado por el Query), no texto del usuario.
        if let Some(venta_id) = filtros.venta_id {
            sql.push_str(&format!(" AND v.id = {}", venta_id));
        }
        sql.push_str(" ORDER BY v.fecha_hora DESC LIMIT 100");
        sql
    };

    let consultar = |sql: String| {
        let conn = &conn;
        let filtros = &filtros;
        async move {
            match (&filtros.tipo, &filtros.estado) {
                (Some(t), Some(e)) => conn.query(&sql, libsql::params![t.clone(), e.clone()]).await,
                (Some(t), None) => conn.query(&sql, libsql::params![t.clone()]).await,
                (None, Some(e)) => conn.query(&sql, libsql::params![e.clone()]).await,
                (None, None) => conn.query(&sql, ()).await,
            }
        }
    };

    let mut rows = match consultar(armar_sql(true)).await {
        Ok(rows) => rows,
        Err(_) => consultar(armar_sql(false)).await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?,
    };

    let mut comprobantes = Vec::new();
    while let Some(row) = rows.next().await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)? {
        let enlace_pdf: Option<String> = row.get(11).ok();
        let enlace_cdr = limpio(row.get(16).ok());
        let enlace_xml = enlace_xml_de(row.get(15).ok(), enlace_cdr.as_deref(), enlace_pdf.as_deref());
        let xml_guardado = row.get::<i64>(17).unwrap_or(0) == 1;
        let cdr_guardado = row.get::<i64>(18).unwrap_or(0) == 1;
        let id: Option<i64> = row.get(0).ok();
        comprobantes.push(ComprobanteResumen {
            // Firma del enlace público, solo para comprobantes emitidos.
            clave_publica: id.and_then(|id| crate::logica::enlace_publico::clave(claims.tienda_id, id)),
            id,
            venta_id: row.get(1).unwrap_or_default(),
            folio_venta: row.get(2).unwrap_or_default(),
            tipo: row.get(3).unwrap_or_default(),
            serie: row.get(4).ok(),
            numero: row.get(5).ok(),
            cliente_nombre: row.get(6).ok(),
            monto: row.get(7).unwrap_or_default(),
            estado: row.get(8).ok(),
            fecha_emision: row.get(9).unwrap_or_default(),
            mensaje_sunat: row.get(10).ok(),
            enlace_pdf,
            hash: row.get(12).ok(),
            cliente_documento: row.get(13).ok(),
            ruc_emisor: ruc_emisor.clone(),
            fecha_emision_corta: row.get(14).ok(),
            tiene_xml: enlace_xml.is_some() || xml_guardado,
            tiene_cdr: enlace_cdr.is_some() || cdr_guardado,
            proveedor: row.get::<String>(19).ok(),
            notas: Vec::new(),
            anulacion: None,
            fuera_inventario: None,
            moneda: None,
            monto_moneda: None,
            tipo_cambio: None,
            vendedor: None,
        });
    }

    // Quién vendió cada uno, en una sola consulta para toda la página.
    let ids: Vec<String> = comprobantes.iter().map(|c| c.venta_id.to_string()).collect();
    if !ids.is_empty() {
        // Son números (venta_id de la base), no texto del usuario.
        let sql = format!(
            "SELECT v.id, u.nombre_completo FROM ventas v JOIN usuarios u ON u.id = v.usuario_id WHERE v.id IN ({})",
            ids.join(",")
        );
        if let Ok(mut filas) = conn.query(&sql, ()).await {
            let mut nombres = std::collections::HashMap::new();
            while let Ok(Some(f)) = filas.next().await {
                if let (Ok(id), Ok(nombre)) = (f.get::<i64>(0), f.get::<String>(1)) {
                    nombres.insert(id, nombre.trim().to_string());
                }
            }
            for c in comprobantes.iter_mut() {
                c.vendedor = nombres.get(&c.venta_id).filter(|n| !n.is_empty()).cloned();
            }
        }
    }

    // Notas de crédito de los comprobantes directos de la página.
    let directos: Vec<i64> = comprobantes
        .iter()
        .filter(|c| c.proveedor.as_deref() == Some("SUNAT_DIRECTO"))
        .filter_map(|c| c.id)
        .collect();
    // Lo de afuera (módulo VENTA_FUERA_INVENTARIO): el comprobante es por
    // el total completo; la venta guarda solo lo del inventario.
    let ventas: Vec<i64> = comprobantes.iter().map(|c| c.venta_id).collect();
    let fuera = crate::handlers::fuera_inventario::totales_de(&conn, &ventas).await;
    for c in comprobantes.iter_mut() {
        if let Some(t) = fuera.get(&c.venta_id) {
            c.monto = ((c.monto + t) * 100.0).round() / 100.0;
            c.fuera_inventario = Some(*t);
        }
    }
    // Módulo DOLARES: los comprobantes que salieron en dólares (sin fallar si
    // la base aún no tiene la migración 0077; los de soles quedan igual).
    let con_id: Vec<String> = comprobantes.iter().filter_map(|c| c.id).map(|i| i.to_string()).collect();
    if !con_id.is_empty() {
        if let Ok(mut filas) = conn
            .query(
                &format!(
                    "SELECT id, CAST(total_moneda AS REAL), CAST(tipo_cambio AS REAL) FROM comprobantes_electronicos
                     WHERE moneda = 'USD' AND id IN ({})",
                    con_id.join(",")
                ),
                (),
            )
            .await
        {
            while let Ok(Some(f)) = filas.next().await {
                let id: i64 = f.get(0).unwrap_or_default();
                if let Some(c) = comprobantes.iter_mut().find(|c| c.id == Some(id)) {
                    c.moneda = Some("USD".to_string());
                    c.monto_moneda = f.get::<f64>(1).ok();
                    c.tipo_cambio = f.get::<f64>(2).ok();
                }
            }
        }
    }
    let mut notas = crate::handlers::notas_credito::notas_de(&conn, &directos).await;
    let mut anulaciones = crate::handlers::anulaciones::anulaciones_de(&conn, &directos).await;
    for c in comprobantes.iter_mut() {
        if let Some(id) = c.id {
            if let Some(n) = notas.remove(&id) {
                c.notas = n;
            }
            c.anulacion = anulaciones.remove(&id);
        }
    }

    Ok(Json(comprobantes))
}

/// Puente para el PDF: en vez de que el navegador le pida el PDF directo
/// a FacturaLibre (que fuerza descarga por sus propias cabeceras), se lo
/// pide este backend y se lo re-entrega con cabeceras propias que sí
/// permiten mostrarlo embebido (Content-Disposition: inline).
pub async fn descargar_pdf(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Path(id): Path<i64>,
) -> Result<Response, (StatusCode, String)> {
    let conn = tenant.0.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut rows = conn
        .query("SELECT enlace_pdf FROM comprobantes_electronicos WHERE id = ?1", libsql::params![id])
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let enlace: Option<String> = match rows.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
        Some(row) => row.get(0).ok(),
        None => return Err((StatusCode::NOT_FOUND, "Comprobante no encontrado".into())),
    };

    let enlace = enlace.ok_or((StatusCode::NOT_FOUND, "Este comprobante no tiene PDF disponible".into()))?;

    let cliente = reqwest::Client::new();
    let resp = cliente
        .get(&enlace)
        .send()
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("No se pudo obtener el PDF de FacturaLibre: {}", e)))?;

    if !resp.status().is_success() {
        return Err((StatusCode::BAD_GATEWAY, "FacturaLibre no devolvió el PDF correctamente".into()));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Error leyendo el PDF: {}", e)))?;

    let respuesta = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/pdf")
        .header(header::CONTENT_DISPOSITION, "inline; filename=\"comprobante.pdf\"")
        .body(Body::from(bytes))
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(respuesta.into_response())
}

// ---------------------------------------------------------------------
// XML firmado y constancia de SUNAT (CDR): los archivos que piden los
// contadores y algunos clientes. Igual que con el PDF, el servidor los
// trae de FacturaLibre y los entrega él, así el navegador los recibe como
// un archivo normal del sistema.
// ---------------------------------------------------------------------

/// Un enlace vacío ("") cuenta como que no hay enlace.
fn limpio(enlace: Option<String>) -> Option<String> {
    enlace.map(|e| e.trim().to_string()).filter(|e| !e.is_empty())
}

/// Enlace del XML firmado. Los comprobantes emitidos antes de que el
/// sistema guardara ese enlace no lo tienen: se deduce del enlace del CDR
/// o del PDF, pero solo cuando siguen la ruta estándar de FacturaLibre
/// (…/downloads/document/<tipo>/<id>), que es la misma para los tres
/// archivos. Si la ruta es otra, no se inventa nada.
pub fn enlace_xml_de(xml: Option<String>, cdr: Option<&str>, pdf: Option<&str>) -> Option<String> {
    if let Some(xml) = limpio(xml) {
        return Some(xml);
    }
    for (enlace, tramo) in [(cdr, "/downloads/document/cdr/"), (pdf, "/downloads/document/pdf/")] {
        if let Some(enlace) = enlace.map(str::trim) {
            if enlace.starts_with("http") && enlace.matches(tramo).count() == 1 {
                return Some(enlace.replace(tramo, "/downloads/document/xml/"));
            }
        }
    }
    None
}

#[derive(Clone, Copy, PartialEq)]
enum Archivo {
    Xml,
    Cdr,
}

/// Qué es lo que llegó, mirando sus primeros bytes: FacturaLibre entrega
/// XML, y el CDR puede venir como XML o comprimido (ZIP). Una página web
/// (por ejemplo un aviso de error) no es ninguno de los dos.
fn tipo_de_contenido(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(b"PK") {
        return Some(("application/zip", "zip"));
    }
    let sin_bom = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let inicio: String = String::from_utf8_lossy(&sin_bom[..sin_bom.len().min(300)]).trim_start().to_lowercase();
    if inicio.starts_with('<') && !inicio.starts_with("<!doctype html") && !inicio.starts_with("<html") {
        return Some(("application/xml", "xml"));
    }
    None
}

async fn descargar_archivo(tenant: Arc<TenantDb>, id: i64, archivo: Archivo) -> Result<Response, (StatusCode, String)> {
    // La base se consulta y se suelta antes de salir a buscar el archivo.
    let (tipo, serie, numero, estado, enlace_xml, enlace_cdr, ruc, guardados) = {
        let interno = |e: libsql::Error| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
        let conn = tenant.0.connect().map_err(interno)?;
        // Emitidos directo a SUNAT: XML y CDR (ZIP en base64) guardados en la
        // base. Si la tabla no existe todavía, se sigue con los enlaces.
        let guardados: (Option<String>, Option<String>) = match conn
            .query("SELECT xml, cdr_zip FROM comprobante_archivos WHERE comprobante_id = ?1", libsql::params![id])
            .await
        {
            Ok(mut filas) => match filas.next().await {
                Ok(Some(f)) => (limpio(f.get(0).ok()), limpio(f.get(1).ok())),
                _ => (None, None),
            },
            Err(_) => (None, None),
        };
        let sql = |columna_xml: &str| {
            format!(
                "SELECT tipo, serie, numero, estado, {}, enlace_cdr, enlace_pdf,
                        (SELECT ruc FROM configuracion_tienda LIMIT 1)
                 FROM comprobantes_electronicos WHERE id = ?1",
                columna_xml
            )
        };
        // Igual que en la lista: si la base no guardara el enlace del XML,
        // se trabaja con los enlaces de siempre.
        let mut filas = match conn.query(&sql("enlace_xml"), libsql::params![id]).await {
            Ok(filas) => filas,
            Err(_) => conn.query(&sql("NULL"), libsql::params![id]).await.map_err(interno)?,
        };
        let fila = filas
            .next()
            .await
            .map_err(interno)?
            .ok_or((StatusCode::NOT_FOUND, "Comprobante no encontrado".to_string()))?;

        let enlace_cdr = limpio(fila.get(5).ok());
        let enlace_pdf: Option<String> = fila.get(6).ok();
        let enlace_xml = enlace_xml_de(fila.get(4).ok(), enlace_cdr.as_deref(), enlace_pdf.as_deref());
        (
            fila.get::<String>(0).unwrap_or_default(),
            fila.get::<String>(1).unwrap_or_default(),
            fila.get::<i64>(2).unwrap_or_default(),
            fila.get::<String>(3).unwrap_or_default(),
            enlace_xml,
            enlace_cdr,
            limpio(fila.get(7).ok()),
            guardados,
        )
    };

    if estado != "ACEPTADO" {
        return Err((
            StatusCode::CONFLICT,
            "Este comprobante no fue aceptado por SUNAT: no tiene XML ni constancia (CDR).".into(),
        ));
    }

    let guardado: Option<Vec<u8>> = match archivo {
        Archivo::Xml => guardados.0.map(String::into_bytes),
        Archivo::Cdr => guardados.1.and_then(|b64| {
            use base64::Engine;
            base64::engine::general_purpose::STANDARD.decode(b64.trim()).ok()
        }),
    };

    let bytes: Vec<u8> = match guardado {
        Some(bytes) => bytes,
        None => {
            let (enlace, que) = match archivo {
                Archivo::Xml => (enlace_xml, "el XML"),
                Archivo::Cdr => (enlace_cdr, "la constancia de SUNAT (CDR)"),
            };
            let enlace = enlace.ok_or((StatusCode::NOT_FOUND, format!("Este comprobante no tiene {} disponible.", que)))?;

            let no_llego = || match archivo {
                Archivo::Xml => (StatusCode::BAD_GATEWAY, "FacturaLibre no entregó el XML. Intenta de nuevo en un momento.".to_string()),
                Archivo::Cdr => (
                    StatusCode::BAD_GATEWAY,
                    "La constancia de SUNAT (CDR) de este comprobante todavía no está disponible. Intenta más tarde.".to_string(),
                ),
            };

            let cliente = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(30))
                .build()
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            let resp = cliente
                .get(&enlace)
                .send()
                .await
                .map_err(|_| (StatusCode::BAD_GATEWAY, "No se pudo conectar con FacturaLibre. Intenta de nuevo en un momento.".to_string()))?;
            if !resp.status().is_success() {
                return Err(no_llego());
            }
            resp.bytes().await.map_err(|_| no_llego())?.to_vec()
        }
    };
    let (tipo_mime, extension) = tipo_de_contenido(&bytes).ok_or((
        StatusCode::BAD_GATEWAY,
        "El archivo de este comprobante no es válido. Intenta de nuevo en un momento.".to_string(),
    ))?;

    // Nombre con el que SUNAT identifica al comprobante:
    // RUC-tipo-serie-número (y "R-" delante para la constancia).
    let codigo_tipo = if tipo == "FACTURA" { "01" } else { "03" };
    let base = match ruc {
        Some(ruc) => format!("{}-{}-{}-{}", ruc, codigo_tipo, serie, numero),
        None => format!("{}-{}-{}", codigo_tipo, serie, numero),
    };
    let nombre = format!("{}{}.{}", if archivo == Archivo::Cdr { "R-" } else { "" }, base, extension);

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, tipo_mime)
        .header(header::CONTENT_DISPOSITION, format!("attachment; filename=\"{}\"", nombre))
        .body(Body::from(bytes))
        .map(|r| r.into_response())
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

/// GET /comprobantes/:id/xml — XML firmado del comprobante.
pub async fn descargar_xml(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Path(id): Path<i64>,
) -> Result<Response, (StatusCode, String)> {
    descargar_archivo(tenant, id, Archivo::Xml).await
}

/// GET /comprobantes/:id/cdr — constancia de recepción de SUNAT.
pub async fn descargar_cdr(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Path(id): Path<i64>,
) -> Result<Response, (StatusCode, String)> {
    descargar_archivo(tenant, id, Archivo::Cdr).await
}

/// GET /comprobantes/:id/documento — el documento tal como se envió a SUNAT
/// (solo emisión directa). El frontend arma con él el A4, así la hoja
/// impresa coincide exactamente con el XML: mismas líneas, cuotas y fechas.
pub async fn documento_enviado(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let conn = tenant.0.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let no_hay = || (StatusCode::NOT_FOUND, "Este comprobante no tiene documento guardado.".to_string());
    let mut filas = conn
        .query("SELECT documento FROM comprobante_archivos WHERE comprobante_id = ?1", libsql::params![id])
        .await
        .map_err(|_| no_hay())?;
    let texto: String = match filas.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
        Some(f) => f.get(0).map_err(|_| no_hay())?,
        None => return Err(no_hay()),
    };
    serde_json::from_str(&texto)
        .map(Json)
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "El documento guardado no es válido.".to_string()))
}
