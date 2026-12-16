use axum::{extract::Extension, Json, http::StatusCode};
use std::sync::Arc;

use crate::tenants::TenantDb;
use crate::models::facturacion::*;
use crate::logica::facturacion::{emitir_facturalibre, codigo_tipo_documento_identidad, DatosParaEmitir, ItemFactura};

/// POST /comprobantes (la ruta usa esta). Igual que `emitir_comprobante`, y
/// la respuesta lleva además la firma del enlace público del comprobante
/// (para el mensaje de WhatsApp; ver logica/enlace_publico.rs).
pub async fn emitir_comprobante_con_enlace(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<crate::models::auth::Claims>,
    Json(payload): Json<EmitirComprobanteRequest>,
) -> Result<Json<ComprobanteResponse>, (StatusCode, String)> {
    let Json(mut respuesta) = emitir_comprobante(Extension(tenant), Json(payload)).await?;
    respuesta.clave_publica = respuesta
        .comprobante_id
        .and_then(|id| crate::logica::enlace_publico::clave(claims.tienda_id, id));
    Ok(Json(respuesta))
}

pub async fn emitir_comprobante(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Json(payload): Json<EmitirComprobanteRequest>,
) -> Result<Json<ComprobanteResponse>, (StatusCode, String)> {
    let conn = tenant.0.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    // Líneas y desglose de IGV tal como se cobró la venta: tasa del
    // negocio y qué líneas son gravadas, exoneradas o inafectas.
    let (lineas, desglose) = crate::handlers::igv::desglose_venta(&conn, payload.venta_id)
        .await
        .map_err(|e| {
            if e == "Venta no encontrada" { (StatusCode::NOT_FOUND, e) } else { (StatusCode::INTERNAL_SERVER_ERROR, e) }
        })?;
    // Módulo DOLARES: una venta en dólares se emite en US$ (sus líneas con el
    // precio en dólares guardado al vender). En soles, nada cambia.
    let total_soles = desglose.total;
    let moneda_venta = crate::handlers::dolares::moneda_de_venta(&conn, payload.venta_id).await;
    let (lineas, desglose) = match &moneda_venta {
        Some(m) => crate::handlers::dolares::lineas_en_moneda(&conn, payload.venta_id, lineas, desglose.tasa, m)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?,
        None => (lineas, desglose),
    };
    let total = desglose.total;
    let igv = desglose.igv;
    let base_sin_igv = desglose.gravadas;

    // La venta tiene que seguir vigente: no se emite boleta o factura de una
    // venta cancelada ni de una que ya se devolvió completa (para eso está la
    // nota de crédito).
    let (vigente, por_devolver, ya_tiene) = estado_para_emitir(&conn, payload.venta_id).await?;
    if !vigente {
        return Err((StatusCode::BAD_REQUEST, "Esa venta no está vigente: no se le puede emitir comprobante.".into()));
    }
    // Una venta que lleva algo de afuera (módulo VENTA_FUERA_INVENTARIO)
    // siempre tiene qué emitir: lo de afuera no se devuelve. Sin nada de
    // afuera es 0 y todo queda como siempre.
    let fuera_total = crate::handlers::fuera_inventario::total_de(&conn, payload.venta_id).await;
    if por_devolver == 0 && fuera_total <= 0.0 {
        return Err((
            StatusCode::BAD_REQUEST,
            "Esa venta ya se devolvió completa: no se le puede emitir comprobante.".into(),
        ));
    }

    // Módulo VENTA_GRATUITA: transferencia gratuita (las líneas traen el
    // valor referencial). Solo con emisión directa y con productos gravados:
    // el código que eligió el negocio (13, 16...) es de retiro gravado.
    let gratuita = crate::handlers::igv::gratuita_de_venta(&conn, payload.venta_id).await;
    if gratuita.is_some() && lineas.iter().any(|l| l.afectacion != crate::logica::igv::Afectacion::Gravado) {
        return Err((
            StatusCode::BAD_REQUEST,
            "La venta gratuita solo lleva productos gravados (con IGV). Anula la venta y vuelve a registrarla sin los exonerados o inafectos.".into(),
        ));
    }

    let items: Vec<ItemFactura> = lineas
        .into_iter()
        .map(|l| ItemFactura {
            descripcion: l.descripcion,
            cantidad: l.cantidad,
            precio_unitario: l.precio_unitario,
            unidad_medida: l.unidad_medida,
            afectacion: l.afectacion,
            regalo: l.regalo,
        })
        .collect();

    // Dirección del cliente de la venta (una sola consulta).
    let mut cliente_direccion: Option<String> = None;
    let mut cliente_id: Option<i64> = None;
    let mut r_cliente = conn
        .query(
            "SELECT c.direccion, c.id FROM ventas v JOIN clientes c ON c.id = v.cliente_id WHERE v.id = ?1",
            libsql::params![payload.venta_id],
        )
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if let Some(row) = r_cliente.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
        cliente_direccion = row.get(0).ok();
        cliente_id = row.get(1).ok();
    }
    drop(r_cliente);

    // Factura a un cliente guardado sin dirección (registrado a mano o
    // antes de que el sistema la trajera sola): se busca su dirección
    // fiscal en SUNAT, sale en la factura y queda guardada en el cliente.
    // Es una ayuda: si la consulta falla, se emite igual que siempre.
    let sin_direccion = cliente_direccion.as_deref().map(str::trim).unwrap_or_default().is_empty();
    if payload.tipo == "FACTURA" && sin_direccion {
        let ruc = payload.cliente_documento.as_deref().unwrap_or_default().trim();
        if let Some(direccion) = crate::logica::validacion_documento::direccion_fiscal(ruc).await {
            if let Some(id) = cliente_id {
                let _ = conn
                    .execute(
                        "UPDATE clientes SET direccion = ?1
                         WHERE id = ?2 AND numero_documento = ?3 AND (direccion IS NULL OR TRIM(direccion) = '')",
                        libsql::params![direccion.clone(), id, ruc],
                    )
                    .await;
            }
            cliente_direccion = Some(direccion);
        }
    }

    // Valor de respaldo si el tenant no tiene nada guardado en
    // codigo_producto_sunat_generico (columna vacía/NULL) — antes este
    // era el único valor posible para todos los tenants; ahora es solo
    // el "por defecto" cuando nadie configuró uno específico.
    const CODIGO_PRODUCTO_SUNAT_RESPALDO: &str = "50000000";

    // Se agrega codigo_producto_sunat_generico a la consulta — existía
    // en la tabla desde el schema original pero nunca se leía; el
    // sistema siempre mandaba la constante fija sin importar lo que
    // tuviera guardado cada tenant.
    // Configuración de emisión y, en la misma consulta, la de detracción
    // (un viaje a la base en vez de cuatro). Si la base aún no tiene las
    // columnas nuevas (migraciones 0011/0013), se lee como antes.
    const COLUMNAS_EMISION: &str = "facturalibre_token, facturalibre_ruta, ruc, serie_boleta, serie_factura, codigo_producto_sunat_generico";
    let completa = conn
        .query(
            &format!(
                "SELECT {}, modulos, CAST(detraccion_porcentaje AS REAL), detraccion_codigo,
                        CAST(detraccion_minimo AS REAL), detraccion_cuenta, facturacion_proveedor
                 FROM configuracion_tienda LIMIT 1",
                COLUMNAS_EMISION
            ),
            (),
        )
        .await;
    let (mut rcfg, con_detraccion) = match completa {
        Ok(filas) => (filas, true),
        Err(_) => (
            conn.query(&format!("SELECT {} FROM configuracion_tienda LIMIT 1", COLUMNAS_EMISION), ())
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?,
            false,
        ),
    };

    let mut cfg_detraccion_leida = None;
    // 'SUNAT_DIRECTO' = emisión directa a SUNAT (handlers/facturacion_directa.rs).
    // Cualquier otro valor, o una base sin esa columna, sigue con FacturaLibre.
    let mut proveedor: Option<String> = None;
    let (token, ruta, ruc_emisor, serie_boleta, serie_factura, codigo_sunat_cfg): (
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    ) = match rcfg.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
        Some(row) => {
            if con_detraccion {
                cfg_detraccion_leida = Some(crate::handlers::detraccion::desde_columnas(
                    row.get::<String>(6).ok(),
                    row.get::<f64>(7).ok(),
                    row.get::<String>(8).ok(),
                    row.get::<f64>(9).ok(),
                    row.get::<String>(10).ok(),
                ));
                proveedor = row.get::<String>(11).ok();
            }
            (row.get(0).ok(), row.get(1).ok(), row.get(2).ok(), row.get(3).ok(), row.get(4).ok(), row.get(5).ok())
        }
        None => (None, None, None, None, None, None),
    };
    drop(rcfg);

    let serie_boleta = serie_boleta.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "B001".to_string());
    let serie_factura = serie_factura.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "F001".to_string());
    let codigo_sunat = codigo_sunat_cfg
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| CODIGO_PRODUCTO_SUNAT_RESPALDO.to_string());

    let directo = proveedor.as_deref().map(str::trim) == Some("SUNAT_DIRECTO");
    if gratuita.is_some() && !directo {
        return Err((StatusCode::BAD_REQUEST, "La venta gratuita solo se emite con la emisión directa a SUNAT.".into()));
    }
    if moneda_venta.is_some() && !directo {
        return Err((
            StatusCode::BAD_REQUEST,
            "Los comprobantes en dólares solo se emiten con la emisión directa a SUNAT.".into(),
        ));
    }
    let (token, ruta) = match (token, ruta) {
        (Some(t), Some(r)) if !t.trim().is_empty() && !r.trim().is_empty() => (t, r),
        // La emisión directa no usa el token ni la URL de FacturaLibre.
        _ if directo => (String::new(), String::new()),
        _ => {
            return Err((
                StatusCode::BAD_REQUEST,
                "Falta configurar el Token y la URL de FacturaLibre en Configuración antes de emitir comprobantes.".into(),
            ))
        }
    };

    let tipo_doc_cliente = if payload.tipo == "FACTURA" {
        Some("RUC".to_string())
    } else {
        payload.cliente_documento.as_ref().map(|d| {
            if d.len() == 11 { "RUC".to_string() } else { "DNI".to_string() }
        })
    };

    // Detracción: solo facturas de un negocio que la tiene encendida y con
    // su cuenta configurada, cuando el total supera el mínimo.
    let cfg_detraccion = match cfg_detraccion_leida {
        Some(cfg) => cfg,
        None => crate::handlers::detraccion::configuracion(&conn).await,
    };
    // La detracción se calcula y deposita en soles (en una factura en US$,
    // sobre su equivalente con el tipo de cambio oficial).
    let total_para_detraccion = match &moneda_venta {
        Some(m) => ((total * m.tipo_cambio) * 100.0).round() / 100.0,
        None => total,
    };
    let detraccion = crate::logica::detraccion::calcular(&payload.tipo, total_para_detraccion, &cfg_detraccion, payload.detraccion);

    let datos = DatosParaEmitir {
        tipo: payload.tipo.clone(),
        cliente_tipo_documento: tipo_doc_cliente.clone(),
        cliente_documento: payload.cliente_documento.clone(),
        cliente_nombre: payload.cliente_nombre.clone(),
        cliente_direccion,
        subtotal: base_sin_igv,
        igv,
        total,
        tasa: desglose.tasa,
        exoneradas: desglose.exoneradas,
        inafectas: desglose.inafectas,
        items,
        detraccion: detraccion.clone(),
        // Venta al crédito con saldo pendiente: la factura sale "al crédito".
        // (Solo la factura lleva forma de pago; en boleta no se consulta.)
        credito: if payload.tipo == "FACTURA" {
            // El cliente debe también lo de afuera (no está en Créditos, que
            // es solo del inventario): la cuota de la factura lo suma.
            crate::handlers::creditos::pendiente_de_venta(&conn, payload.venta_id)
                .await
                .map(|(saldo, vence)| if fuera_total > 0.0 { (((saldo + fuera_total) * 100.0).round() / 100.0, vence) } else { (saldo, vence) })
                // En dólares: lo pendiente (en soles) en la misma proporción que el total.
                .map(|(saldo, vence)| match &moneda_venta {
                    Some(_) if total_soles > 0.0 => (((saldo * total / total_soles) * 100.0).round() / 100.0, vence),
                    _ => (saldo, vence),
                })
        } else {
            None
        },
        moneda: moneda_venta.as_ref().map(|m| m.moneda.clone()),
        tipo_cambio: moneda_venta.as_ref().map(|m| m.tipo_cambio),
        gratuita,
    };

    if directo {
        let pedido = crate::handlers::facturacion_directa::Pedido {
            venta_id: payload.venta_id,
            serie: if payload.tipo == "FACTURA" { serie_factura } else { serie_boleta },
            codigo_producto_sunat: codigo_sunat,
            desglose: &desglose,
            detraccion,
            fecha_hora: payload.fecha_hora.clone(),
        };
        return crate::handlers::facturacion_directa::emitir(&conn, pedido, datos).await;
    }

    // FacturaLibre pone el número: no se puede reservar antes como en la
    // emisión directa, pero al menos no se emite otro si ya hay uno aceptado.
    if let Some(documento) = ya_tiene {
        return Err((StatusCode::CONFLICT, format!("Esta venta ya tiene el comprobante {} aceptado.", documento)));
    }

    let resultado = emitir_facturalibre(&datos, &token, &ruta, &codigo_sunat, &serie_boleta, &serie_factura).await;

    let numero = if resultado.numero > 0 {
        resultado.numero
    } else {
        let mut rn = conn
            .query(
                "SELECT COALESCE(MAX(numero),0)+1 FROM comprobantes_electronicos WHERE serie = ?1",
                libsql::params![resultado.serie.clone()],
            )
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        match rn.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
            Some(row) => row.get(0).unwrap_or(1),
            None => 1,
        }
    };

    let estado = if resultado.aceptado { "ACEPTADO" } else { "RECHAZADO" };

    conn.execute(
        "INSERT INTO comprobantes_electronicos
            (venta_id, tipo, proveedor, serie, numero, cliente_documento, cliente_nombre, estado, mensaje_sunat, enlace_pdf, enlace_cdr, external_id, hash)
         VALUES (?1, ?2, 'FACTURALIBRE', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        libsql::params![
            payload.venta_id, payload.tipo.clone(), resultado.serie.clone(), numero,
            payload.cliente_documento.clone(), payload.cliente_nombre.clone(), estado, resultado.mensaje.clone(),
            resultado.enlace_pdf.clone(), resultado.enlace_cdr.clone(), resultado.external_id.clone(), resultado.hash.clone()
        ],
    ).await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Error al guardar comprobante: {}", e)))?;

    let comprobante_id = conn.last_insert_rowid();

    // El enlace del XML firmado va aparte y sin fallar: el comprobante ya
    // quedó registrado y nada de la emisión depende de este dato (solo la
    // descarga del XML desde Comprobantes).
    if let Some(enlace_xml) = resultado.enlace_xml.clone() {
        let _ = conn
            .execute(
                "UPDATE comprobantes_electronicos SET enlace_xml = ?1 WHERE id = ?2",
                libsql::params![enlace_xml, comprobante_id],
            )
            .await;
    }

    // Se guarda la detracción enviada para reimprimir el ticket igual. Va
    // aparte y sin fallar: una base sin la migración 0013 nunca llega aquí
    // con detracción, y si algo falla el comprobante ya quedó registrado.
    if let Some(d) = &detraccion {
        let _ = conn
            .execute(
                "UPDATE comprobantes_electronicos SET detraccion_porcentaje = ?1, detraccion_monto = ?2, detraccion_cuenta = ?3 WHERE id = ?4",
                libsql::params![d.porcentaje, d.monto, d.cuenta.clone(), comprobante_id],
            )
            .await;
    }

    let cliente_tipo_documento_codigo = match &tipo_doc_cliente {
        Some(t) => codigo_tipo_documento_identidad(t).to_string(),
        None => "0".to_string(),
    };
    let cliente_numero_documento = payload
        .cliente_documento
        .clone()
        .filter(|d| !d.trim().is_empty())
        .unwrap_or_else(|| "-".to_string());

    Ok(Json(ComprobanteResponse {
        success: resultado.aceptado,
        comprobante_id: Some(comprobante_id),
        tipo: payload.tipo,
        serie: resultado.serie,
        numero,
        estado: estado.to_string(),
        mensaje: resultado.mensaje,
        enlace_pdf: resultado.enlace_pdf,
        hash: resultado.hash,
        ruc_emisor,
        fecha_emision: Some(resultado.fecha_emision),
        igv,
        total_venta: total,
        igv_tasa: desglose.tasa,
        op_gravadas: desglose.gravadas,
        op_exoneradas: desglose.exoneradas,
        op_inafectas: desglose.inafectas,
        cliente_tipo_documento_codigo,
        cliente_numero_documento,
        detraccion_porcentaje: detraccion.as_ref().map(|d| d.porcentaje),
        detraccion_monto: detraccion.as_ref().map(|d| d.monto),
        detraccion_cuenta: detraccion.as_ref().map(|d| d.cuenta.clone()),
        clave_publica: None,
        moneda: None,
        tipo_cambio: None,
        lineas_moneda: None,
        gratuita: None,
        op_gratuitas: None,
    }))
}
/// Para emitir: (venta vigente, líneas con algo sin devolver, comprobante ya
/// aceptado "SERIE-NUMERO" si lo hay). Una sola consulta.
async fn estado_para_emitir(
    conn: &libsql::Connection,
    venta_id: i64,
) -> Result<(bool, i64, Option<String>), (StatusCode, String)> {
    let e500 = |e: libsql::Error| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    let mut filas = conn
        .query(
            "SELECT COALESCE(v.estado, 'COMPLETADA'),
                    (SELECT COUNT(*) FROM detalles_venta dv
                      WHERE dv.venta_id = v.id
                        AND dv.cantidad - COALESCE((SELECT SUM(dd.cantidad_devuelta) FROM detalles_devolucion dd
                                                      JOIN devoluciones d ON d.id = dd.devolucion_id
                                                     WHERE dd.detalle_venta_id = dv.id AND d.estado = 'PROCESADA'), 0) > 0.000001),
                    (SELECT ce.serie || '-' || ce.numero FROM comprobantes_electronicos ce
                      WHERE ce.venta_id = v.id AND ce.estado = 'ACEPTADO' ORDER BY ce.id DESC LIMIT 1)
             FROM ventas v WHERE v.id = ?1",
            libsql::params![venta_id],
        )
        .await
        .map_err(e500)?;
    match filas.next().await.map_err(e500)? {
        Some(f) => Ok((
            f.get::<String>(0).unwrap_or_default() == "COMPLETADA",
            f.get::<i64>(1).unwrap_or(1),
            f.get::<String>(2).ok().filter(|d| !d.is_empty()),
        )),
        None => Err((StatusCode::NOT_FOUND, "Venta no encontrada".to_string())),
    }
}
