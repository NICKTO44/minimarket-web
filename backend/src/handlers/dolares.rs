//! Módulo "Dólares" (DOLARES, migración 0077): compras, ventas y caja en US$.
//!
//! Lo encienden y configuran los propios negocios (Configuración → Módulos y
//! Configuración → Dólares). Todo el sistema sigue en soles: el dólar es la
//! moneda del documento, y cada monto en US$ se guarda con su tipo de cambio
//! y su equivalente en soles. Ver `logica::tipo_cambio`.

use std::sync::Arc;

use axum::{
    extract::{Extension, Query},
    http::StatusCode,
    Json,
};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

use crate::handlers::rubros::{exigir_modulo, MODULO_DOLARES};
use crate::logica::tipo_cambio::{self, TipoCambio};
use crate::middleware_auth::exigir_solo_admin;
use crate::models::auth::Claims;
use crate::tenants::TenantDb;

type Fallo = (StatusCode, String);

fn e500<E: std::fmt::Display>(e: E) -> Fallo {
    (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}
fn malo(texto: impl Into<String>) -> Fallo {
    (StatusCode::BAD_REQUEST, texto.into())
}

pub const NOMBRE_MODULO: &str = "Dólares";

/// "AAAA-MM-DD" de un comprobante: válida y no futura (hora de Perú).
pub fn fecha_comprobante(texto: &str) -> Result<NaiveDate, String> {
    let t = texto.trim();
    let fecha = NaiveDate::parse_from_str(t.get(..10).unwrap_or(t), "%Y-%m-%d")
        .map_err(|_| "Escribe la fecha del comprobante (día, mes y año).".to_string())?;
    let hoy = NaiveDate::parse_from_str(&crate::logica::tiempo::hoy_lima(), "%Y-%m-%d").unwrap_or(fecha);
    if fecha > hoy {
        return Err("La fecha del comprobante no puede ser posterior a hoy.".into());
    }
    Ok(fecha)
}

/// Tipo de cambio a usar en un comprobante en US$: el escrito (si viene) o el
/// oficial de su fecha. Error si no hay ninguno: se pide escribirlo.
pub async fn tipo_cambio_para(
    conn: &libsql::Connection,
    fecha: NaiveDate,
    escrito: Option<f64>,
) -> Result<f64, Fallo> {
    if let Some(tc) = escrito.filter(|t| *t > 0.0) {
        if !tipo_cambio::valido(tc) {
            return Err(malo(format!(
                "El tipo de cambio {} no parece correcto (debe estar entre 2 y 6 soles por dólar).",
                tc
            )));
        }
        return Ok(tipo_cambio::normalizar(tc));
    }
    tipo_cambio::para_fecha(conn, fecha).await.map(|t| t.venta).ok_or_else(|| {
        malo("No se pudo traer el tipo de cambio de esa fecha. Escríbelo a mano (el de venta que figura en el comprobante).")
    })
}

#[derive(Deserialize)]
pub struct FiltroTipoCambio {
    pub fecha: Option<String>,
}

/// GET /dolares/tipo-cambio?fecha=AAAA-MM-DD — el oficial de venta (y compra)
/// de esa fecha (sin fecha: hoy). 404 si no se pudo traer: escribirlo a mano.
pub async fn obtener_tipo_cambio(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Query(f): Query<FiltroTipoCambio>,
) -> Result<Json<TipoCambio>, Fallo> {
    let conn = tenant.0.connect().map_err(e500)?;
    exigir_modulo(&conn, MODULO_DOLARES, NOMBRE_MODULO).await?;
    let fecha = match f.fecha.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        Some(t) => fecha_comprobante(t).map_err(malo)?,
        None => fecha_comprobante(&crate::logica::tiempo::hoy_lima()).map_err(malo)?,
    };
    tipo_cambio::para_fecha(&conn, fecha).await.map(Json).ok_or_else(|| {
        (
            StatusCode::NOT_FOUND,
            "No se pudo traer el tipo de cambio de esa fecha. Escríbelo a mano.".to_string(),
        )
    })
}

/// Opciones del módulo que elige cada negocio.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ConfiguracionDolares {
    /// Los productos pueden tener un precio fijo en US$ (si no, el precio en
    /// US$ sale del precio en soles con el tipo de cambio del día).
    pub precio_fijo_usd: bool,
    /// "OFICIAL" o "PROPIO" (oficial + margen) para cobrar en soles una venta en US$.
    pub tc_cobro: String,
    /// Solo con "PROPIO": cuánto se suma al oficial (0 a 1, ej. 0.03).
    pub tc_cobro_margen: f64,
    /// Los US$ se cuadran en su propia caja.
    pub caja_dolares: bool,
}

impl Default for ConfiguracionDolares {
    fn default() -> Self {
        ConfiguracionDolares { precio_fijo_usd: false, tc_cobro: "OFICIAL".into(), tc_cobro_margen: 0.0, caja_dolares: false }
    }
}

impl ConfiguracionDolares {
    /// Revisa y deja lista la configuración que manda el administrador.
    pub fn validar(mut self) -> Result<Self, String> {
        self.tc_cobro = self.tc_cobro.trim().to_uppercase();
        if self.tc_cobro != "OFICIAL" && self.tc_cobro != "PROPIO" {
            return Err("Elige el tipo de cambio para cobrar en soles: el oficial o uno propio.".into());
        }
        if self.tc_cobro == "OFICIAL" {
            self.tc_cobro_margen = 0.0;
        } else if !self.tc_cobro_margen.is_finite() || self.tc_cobro_margen < 0.0 || self.tc_cobro_margen > 1.0 {
            return Err("Lo que sumas al tipo de cambio oficial debe estar entre 0 y 1 sol (por ejemplo 0.03).".into());
        } else {
            self.tc_cobro_margen = (self.tc_cobro_margen * 1000.0).round() / 1000.0;
        }
        Ok(self)
    }

    /// Tipo de cambio para cobrar en soles una venta en US$.
    pub fn tc_para_cobrar(&self, oficial: f64) -> f64 {
        tipo_cambio::normalizar(oficial + if self.tc_cobro == "PROPIO" { self.tc_cobro_margen } else { 0.0 })
    }
}

/// Configuración guardada (o la de fábrica si la base aún no tiene la 0077).
pub async fn configuracion(conn: &libsql::Connection) -> ConfiguracionDolares {
    let Ok(mut filas) = conn
        .query(
            "SELECT precio_fijo_usd, tc_cobro, tc_cobro_margen, caja_dolares FROM configuracion_dolares WHERE id = 1",
            (),
        )
        .await
    else {
        return ConfiguracionDolares::default();
    };
    match filas.next().await {
        Ok(Some(f)) => ConfiguracionDolares {
            precio_fijo_usd: f.get::<i64>(0).unwrap_or(0) == 1,
            tc_cobro: f.get(1).unwrap_or_else(|_| "OFICIAL".into()),
            tc_cobro_margen: f.get(2).unwrap_or(0.0),
            caja_dolares: f.get::<i64>(3).unwrap_or(0) == 1,
        },
        _ => ConfiguracionDolares::default(),
    }
}

/// GET /dolares/configuracion — las opciones del negocio (cualquier usuario).
pub async fn obtener_configuracion(
    Extension(tenant): Extension<Arc<TenantDb>>,
) -> Result<Json<ConfiguracionDolares>, Fallo> {
    let conn = tenant.0.connect().map_err(e500)?;
    exigir_modulo(&conn, MODULO_DOLARES, NOMBRE_MODULO).await?;
    Ok(Json(configuracion(&conn).await))
}

/// PUT /configuracion/dolares — el administrador guarda las opciones.
pub async fn guardar_configuracion(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
    Json(datos): Json<ConfiguracionDolares>,
) -> Result<Json<ConfiguracionDolares>, Fallo> {
    exigir_solo_admin(&claims)?;
    let conn = tenant.0.connect().map_err(e500)?;
    exigir_modulo(&conn, MODULO_DOLARES, NOMBRE_MODULO).await?;
    let datos = datos.validar().map_err(malo)?;
    conn.execute(
        "INSERT INTO configuracion_dolares (id, precio_fijo_usd, tc_cobro, tc_cobro_margen, caja_dolares)
         VALUES (1, ?1, ?2, ?3, ?4)
         ON CONFLICT(id) DO UPDATE SET precio_fijo_usd = excluded.precio_fijo_usd, tc_cobro = excluded.tc_cobro,
           tc_cobro_margen = excluded.tc_cobro_margen, caja_dolares = excluded.caja_dolares",
        libsql::params![
            datos.precio_fijo_usd as i64,
            datos.tc_cobro.clone(),
            datos.tc_cobro_margen,
            datos.caja_dolares as i64
        ],
    )
    .await
    .map_err(|e| {
        if e.to_string().contains("no such table") {
            (StatusCode::CONFLICT, "Aún no se puede guardar: el sistema se está actualizando. Intenta en un minuto.".to_string())
        } else {
            e500(e)
        }
    })?;
    Ok(Json(configuracion(&conn).await))
}

// ---------------------------------------------------------------------------
// Precio fijo en US$ por producto (opción precio_fijo_usd)
// ---------------------------------------------------------------------------

/// GET /dolares/precios — {producto_id: precio en US$} de los productos que
/// tienen precio fijo en dólares (vacío si la opción está apagada).
pub async fn listar_precios(
    Extension(tenant): Extension<Arc<TenantDb>>,
) -> Result<Json<std::collections::HashMap<i64, f64>>, Fallo> {
    let conn = tenant.0.connect().map_err(e500)?;
    exigir_modulo(&conn, MODULO_DOLARES, NOMBRE_MODULO).await?;
    let mut mapa = std::collections::HashMap::new();
    if !configuracion(&conn).await.precio_fijo_usd {
        return Ok(Json(mapa));
    }
    if let Ok(mut filas) = conn
        .query("SELECT id, CAST(precio_usd AS REAL) FROM productos WHERE precio_usd > 0 AND activo = 1", ())
        .await
    {
        while let Ok(Some(f)) = filas.next().await {
            if let (Ok(id), Ok(usd)) = (f.get::<i64>(0), f.get::<f64>(1)) {
                mapa.insert(id, usd);
            }
        }
    }
    Ok(Json(mapa))
}

#[derive(Deserialize, Serialize)]
pub struct PrecioUsd {
    /// None o 0 = sin precio fijo (se convierte del precio en soles).
    pub precio_usd: Option<f64>,
}

/// PUT /productos/:id/precio-usd — pone o quita el precio fijo en US$.
pub async fn guardar_precio(
    Extension(tenant): Extension<Arc<TenantDb>>,
    axum::extract::Path(id): axum::extract::Path<i64>,
    Json(datos): Json<PrecioUsd>,
) -> Result<Json<PrecioUsd>, Fallo> {
    let conn = tenant.0.connect().map_err(e500)?;
    exigir_modulo(&conn, MODULO_DOLARES, NOMBRE_MODULO).await?;
    if !configuracion(&conn).await.precio_fijo_usd {
        return Err(malo("Enciende \"Precio fijo en dólares por producto\" en Configuración → Dólares."));
    }
    let precio = datos.precio_usd.filter(|p| *p > 0.0);
    if let Some(p) = precio {
        if !p.is_finite() || p > 10_000_000.0 {
            return Err(malo("Ese precio en dólares no es válido."));
        }
    }
    let precio = precio.map(|p| (p * 10000.0).round() / 10000.0);
    let n = conn
        .execute("UPDATE productos SET precio_usd = ?1 WHERE id = ?2", libsql::params![precio, id])
        .await
        .map_err(e500)?;
    if n == 0 {
        return Err((StatusCode::NOT_FOUND, "Producto no encontrado.".into()));
    }
    Ok(Json(PrecioUsd { precio_usd: precio }))
}

// ---------------------------------------------------------------------------
// Ventas en US$ (fase 2)
// ---------------------------------------------------------------------------

/// Lo que necesita una venta en dólares: el tipo de cambio oficial de venta
/// de hoy (el del comprobante), el de cobro en soles y los precios fijos en
/// US$ de los productos de la venta (solo con esa opción encendida).
#[derive(Debug, Clone, PartialEq)]
pub struct VentaEnDolares {
    pub tc_oficial: f64,
    pub tc_cobro: f64,
    pub fijos: std::collections::HashMap<i64, f64>,
    /// El negocio cuadra los US$ en su propia caja (opción caja_dolares).
    pub caja_dolares: bool,
}

impl VentaEnDolares {
    /// Precio en soles que vale para un producto con precio fijo en US$.
    pub fn soles_de_fijo(&self, producto_id: i64) -> Option<f64> {
        self.fijos.get(&producto_id).map(|usd| (usd * self.tc_cobro * 100.0).round() / 100.0)
    }

    /// Precio unitario en US$ de una línea vendida a `precio_soles`.
    pub fn precio_linea(&self, producto_id: i64, precio_soles: f64) -> f64 {
        if let (Some(usd), Some(soles)) = (self.fijos.get(&producto_id), self.soles_de_fijo(producto_id)) {
            if (precio_soles - soles).abs() < 0.006 {
                return *usd;
            }
        }
        tipo_cambio::precio_en_dolares(precio_soles, self.tc_oficial)
    }
}

/// Revisa y prepara una venta en dólares (módulo encendido, tipo de cambio de
/// hoy y precios fijos de esos productos).
pub async fn preparar_venta(conn: &libsql::Connection, productos: &[i64]) -> Result<VentaEnDolares, Fallo> {
    exigir_modulo(conn, MODULO_DOLARES, NOMBRE_MODULO).await?;
    let hoy = fecha_comprobante(&crate::logica::tiempo::hoy_lima()).map_err(malo)?;
    let oficial = tipo_cambio::para_fecha(conn, hoy).await.map(|t| t.venta).ok_or_else(|| {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            "No se pudo traer el tipo de cambio de hoy para vender en dólares. Intenta en un minuto o cobra en soles.".to_string(),
        )
    })?;
    let cfg = configuracion(conn).await;
    let mut fijos = std::collections::HashMap::new();
    if cfg.precio_fijo_usd && !productos.is_empty() {
        let lista = productos.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(",");
        if let Ok(mut filas) = conn
            .query(
                &format!("SELECT id, CAST(precio_usd AS REAL) FROM productos WHERE id IN ({}) AND precio_usd > 0", lista),
                (),
            )
            .await
        {
            while let Ok(Some(f)) = filas.next().await {
                if let (Ok(id), Ok(usd)) = (f.get::<i64>(0), f.get::<f64>(1)) {
                    fijos.insert(id, usd);
                }
            }
        }
    }
    Ok(VentaEnDolares { tc_oficial: oficial, tc_cobro: cfg.tc_para_cobrar(oficial), fijos, caja_dolares: cfg.caja_dolares })
}

/// Moneda de una venta ya hecha (None = en soles, o base sin la 0077).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MonedaVenta {
    pub moneda: String,
    pub tipo_cambio: f64,
    pub tipo_cambio_cobro: f64,
    pub total_moneda: Option<f64>,
}

pub async fn moneda_de_venta(conn: &libsql::Connection, venta_id: i64) -> Option<MonedaVenta> {
    let mut filas = conn
        .query(
            "SELECT moneda, CAST(tipo_cambio AS REAL), CAST(tipo_cambio_cobro AS REAL), CAST(total_moneda AS REAL)
             FROM ventas WHERE id = ?1",
            libsql::params![venta_id],
        )
        .await
        .ok()?;
    let f = filas.next().await.ok()??;
    let moneda: String = f.get(0).ok()?;
    if moneda != "USD" {
        return None;
    }
    let tc: f64 = f.get(1).ok().filter(|t: &f64| *t > 0.0)?;
    Some(MonedaVenta {
        moneda,
        tipo_cambio: tc,
        tipo_cambio_cobro: f.get::<f64>(2).ok().filter(|t| *t > 0.0).unwrap_or(tc),
        total_moneda: f.get::<f64>(3).ok(),
    })
}

fn r2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

/// Las líneas de una venta en US$ (para el comprobante): cada línea de
/// inventario con su precio en dólares guardado al vender; lo de afuera
/// (módulo VENTA_FUERA_INVENTARIO, siempre al final) con el T.C. oficial.
/// Con descuento, el precio cobrado se convierte en la misma proporción.
pub async fn lineas_en_moneda(
    conn: &libsql::Connection,
    venta_id: i64,
    lineas: Vec<crate::handlers::igv::LineaVenta>,
    tasa: f64,
    m: &MonedaVenta,
) -> Result<(Vec<crate::handlers::igv::LineaVenta>, crate::logica::igv::Desglose), String> {
    let mut precios: Vec<(f64, Option<f64>)> = Vec::new();
    let mut filas = conn
        .query(
            "SELECT CAST(precio_unitario AS REAL), CAST(precio_moneda AS REAL) FROM detalles_venta WHERE venta_id = ?1 ORDER BY id",
            libsql::params![venta_id],
        )
        .await
        .map_err(|e| e.to_string())?;
    while let Some(f) = filas.next().await.map_err(|e| e.to_string())? {
        precios.push((f.get::<f64>(0).unwrap_or(0.0), f.get::<f64>(1).ok()));
    }
    drop(filas);
    let convertidas: Vec<crate::handlers::igv::LineaVenta> = lineas
        .into_iter()
        .enumerate()
        .map(|(i, mut l)| {
            let (lista_soles, en_moneda) = precios.get(i).copied().unwrap_or((0.0, None));
            let sin_descuento = (l.precio_unitario - lista_soles).abs() < 1e-6 && lista_soles > 0.0;
            // Regalo: sigue en 0; solo su valor referencial pasa a US$.
            if l.regalo {
                l.precio_unitario = match en_moneda {
                    Some(pm) => pm,
                    None => l.precio_unitario / m.tipo_cambio,
                };
                return l;
            }
            match en_moneda {
                Some(pm) if sin_descuento => {
                    l.precio_unitario = pm;
                    l.total = r2(pm * l.cantidad);
                }
                Some(pm) if lista_soles > 0.0 => {
                    let factor = pm / lista_soles;
                    l.total = r2(l.total * factor);
                    l.precio_unitario = if l.cantidad > 0.0 { l.total / l.cantidad } else { 0.0 };
                }
                _ => {
                    // Lo de afuera (o una línea sin precio en US$): con el T.C. oficial.
                    l.total = r2(l.total / m.tipo_cambio);
                    l.precio_unitario = if l.cantidad > 0.0 { l.total / l.cantidad } else { 0.0 };
                }
            }
            l
        })
        .collect();
    let total = r2(convertidas.iter().map(|l| l.total).sum::<f64>());
    let partes: Vec<(f64, crate::logica::igv::Afectacion)> = convertidas.iter().map(|l| (l.total, l.afectacion)).collect();
    Ok((convertidas, crate::logica::igv::desglosar(total, &partes, tasa)))
}

/// Deja en dólares una venta recién guardada (dentro de su transacción): el
/// precio en US$ de cada línea, los tipos de cambio y el total en US$.
/// Devuelve el total en US$.
pub async fn guardar_venta(conn: &libsql::Connection, venta_id: i64, v: &VentaEnDolares) -> Result<f64, Fallo> {
    let actualizando =
        || (StatusCode::CONFLICT, "Aún no se puede vender en dólares: el sistema se está actualizando. Intenta en un minuto.".to_string());
    let mut lineas: Vec<(i64, i64, f64)> = Vec::new();
    {
        let mut filas = conn
            .query(
                "SELECT id, producto_id, CAST(precio_unitario AS REAL) FROM detalles_venta WHERE venta_id = ?1 ORDER BY id",
                libsql::params![venta_id],
            )
            .await
            .map_err(e500)?;
        while let Some(f) = filas.next().await.map_err(e500)? {
            lineas.push((f.get(0).map_err(e500)?, f.get(1).unwrap_or_default(), f.get(2).unwrap_or(0.0)));
        }
    }
    for (id, producto, precio) in &lineas {
        conn.execute(
            "UPDATE detalles_venta SET precio_moneda = ?1 WHERE id = ?2",
            libsql::params![v.precio_linea(*producto, *precio), *id],
        )
        .await
        .map_err(|_| actualizando())?;
    }
    conn.execute(
        "UPDATE ventas SET moneda = 'USD', tipo_cambio = ?1, tipo_cambio_cobro = ?2 WHERE id = ?3",
        libsql::params![v.tc_oficial, v.tc_cobro, venta_id],
    )
    .await
    .map_err(|_| actualizando())?;
    let m = MonedaVenta { moneda: "USD".into(), tipo_cambio: v.tc_oficial, tipo_cambio_cobro: v.tc_cobro, total_moneda: None };
    let (lineas_venta, desglose) = crate::handlers::igv::desglose_venta(conn, venta_id).await.map_err(e500)?;
    let (_, en_dolares) = lineas_en_moneda(conn, venta_id, lineas_venta, desglose.tasa, &m).await.map_err(e500)?;
    conn.execute(
        "UPDATE ventas SET total_moneda = ?1 WHERE id = ?2",
        libsql::params![en_dolares.total, venta_id],
    )
    .await
    .map_err(|_| actualizando())?;
    Ok(en_dolares.total)
}

// ---------------------------------------------------------------------------
// Caja en dólares (fase 3, opción caja_dolares)
// ---------------------------------------------------------------------------

/// Venta en US$ pagada en efectivo en dólares.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct PagoDolares {
    /// US$ que entregó el cliente.
    pub recibido: f64,
    /// "USD" = el vuelto se da en dólares; "PEN" = en soles.
    #[serde(default)]
    pub vuelto_en: Option<String>,
}

impl PagoDolares {
    /// Vuelto en US$ (y si va en soles). Error si no alcanza.
    pub fn vuelto(&self, total_usd: f64) -> Result<(f64, bool), String> {
        if !self.recibido.is_finite() || self.recibido <= 0.0 {
            return Err("Escribe cuántos dólares entregó el cliente.".into());
        }
        let vuelto = r2(self.recibido - total_usd);
        if vuelto < 0.0 {
            return Err(format!("El cliente entregó US$ {:.2} y la venta es de US$ {:.2}.", self.recibido, total_usd));
        }
        let en_soles = matches!(self.vuelto_en.as_deref().map(|v| v.trim().to_ascii_uppercase()).as_deref(), Some("PEN"));
        Ok((vuelto, en_soles))
    }
}

/// Revisa, antes de vender, que se pueda cobrar en efectivo en dólares.
pub fn revisar_pago_dolares(venta: Option<&VentaEnDolares>, metodo_pago: &str, al_credito: bool) -> Result<(), String> {
    let Some(v) = venta else {
        return Err("Solo una venta en dólares se puede cobrar en dólares.".into());
    };
    if !v.caja_dolares {
        return Err("Para recibir efectivo en dólares, enciende \"Caja en dólares\" en Configuración → Dólares.".into());
    }
    if al_credito || metodo_pago != "EFECTIVO" {
        return Err("En dólares se cobra en efectivo (no al crédito ni con pago mixto).".into());
    }
    Ok(())
}

/// Registra el cobro en dólares de una venta recién guardada (dentro de su
/// transacción). La venta entró en la caja en soles como efectivo por su
/// total: un retiro automático la saca de ahí (y el vuelto en soles, si lo
/// hay), y los US$ entran a la caja en dólares. Así las dos cajas cuadran con
/// lo que hay físicamente. Devuelve el vuelto en US$.
pub async fn registrar_pago_dolares(
    conn: &libsql::Connection,
    venta_id: i64,
    folio: &str,
    caja_id: i64,
    usuario_id: i64,
    total_usd: f64,
    tc_cobro: f64,
    pago: &PagoDolares,
) -> Result<f64, Fallo> {
    let (vuelto, en_soles) = pago.vuelto(total_usd).map_err(malo)?;
    let total_soles: f64 = {
        let mut f = conn
            .query("SELECT CAST(total AS REAL) FROM ventas WHERE id = ?1", libsql::params![venta_id])
            .await
            .map_err(e500)?;
        f.next().await.map_err(e500)?.and_then(|r| r.get::<f64>(0).ok()).unwrap_or(0.0)
    };
    let vuelto_soles = if en_soles { r2(vuelto * tc_cobro) } else { 0.0 };
    let retiro = r2(total_soles + vuelto_soles);
    if vuelto_soles > 0.0 {
        let disponible = crate::handlers::cajas::efectivo_en_caja(conn, caja_id).await?;
        if retiro > disponible + 0.005 {
            return Err(malo(format!(
                "No hay S/ {:.2} en la caja para dar el vuelto en soles. Dalo en dólares.",
                vuelto_soles
            )));
        }
    }
    if retiro > 0.0 {
        let motivo = if vuelto_soles > 0.0 {
            format!("Venta {} cobrada en dólares (US$ {:.2}); vuelto S/ {:.2}", folio, pago.recibido, vuelto_soles)
        } else {
            format!("Venta {} cobrada en dólares (US$ {:.2})", folio, pago.recibido)
        };
        conn.execute(
            "INSERT INTO movimientos_caja (caja_id, tipo, monto, motivo, usuario_id) VALUES (?1, 'RETIRO', ?2, ?3, ?4)",
            libsql::params![caja_id, retiro, motivo, usuario_id],
        )
        .await
        .map_err(e500)?;
        conn.execute(
            "UPDATE cajas SET retiros_total = COALESCE(retiros_total, 0) + ?1 WHERE id = ?2",
            libsql::params![retiro, caja_id],
        )
        .await
        .map_err(e500)?;
    }
    let sin_tabla = |e: libsql::Error| {
        if e.to_string().contains("no such table") {
            (StatusCode::CONFLICT, "Aún no se puede cobrar en dólares: el sistema se está actualizando. Intenta en un minuto.".to_string())
        } else {
            e500(e)
        }
    };
    conn.execute("INSERT OR IGNORE INTO cajas_dolares (caja_id) VALUES (?1)", libsql::params![caja_id])
        .await
        .map_err(sin_tabla)?;
    conn.execute(
        "INSERT INTO movimientos_dolares (caja_id, venta_id, tipo, monto, tipo_cambio, usuario_id) VALUES (?1, ?2, 'VENTA', ?3, ?4, ?5)",
        libsql::params![caja_id, venta_id, r2(pago.recibido), tc_cobro, usuario_id],
    )
    .await
    .map_err(sin_tabla)?;
    if vuelto > 0.0 && !en_soles {
        conn.execute(
            "INSERT INTO movimientos_dolares (caja_id, venta_id, tipo, monto, tipo_cambio, usuario_id) VALUES (?1, ?2, 'VUELTO', ?3, ?4, ?5)",
            libsql::params![caja_id, venta_id, -vuelto, tc_cobro, usuario_id],
        )
        .await
        .map_err(sin_tabla)?;
    }
    Ok(vuelto)
}

/// Resumen de la caja en dólares de una caja (en soles).
#[derive(Debug, Serialize, PartialEq)]
pub struct CajaDolares {
    pub caja_id: i64,
    pub abierta: bool,
    pub monto_inicial: f64,
    /// US$ recibidos por ventas.
    pub ventas: f64,
    /// US$ dados de vuelto.
    pub vueltos: f64,
    /// Lo que debería haber: inicial + ventas - vueltos.
    pub esperado: f64,
    pub contado: Option<f64>,
    pub diferencia: Option<f64>,
    pub fecha_cierre: Option<String>,
}

pub async fn resumen_caja(conn: &libsql::Connection, caja_id: i64) -> Result<CajaDolares, Fallo> {
    let abierta = {
        let mut f = conn
            .query("SELECT estado FROM cajas WHERE id = ?1", libsql::params![caja_id])
            .await
            .map_err(e500)?;
        match f.next().await.map_err(e500)? {
            Some(r) => r.get::<String>(0).unwrap_or_default() == "ABIERTA",
            None => return Err((StatusCode::NOT_FOUND, "La caja no existe.".into())),
        }
    };
    let (mut inicial, mut contado, mut diferencia, mut fecha_cierre) = (0.0, None, None, None);
    if let Ok(mut f) = conn
        .query(
            "SELECT CAST(monto_inicial AS REAL), CAST(contado AS REAL), CAST(diferencia AS REAL), fecha_cierre FROM cajas_dolares WHERE caja_id = ?1",
            libsql::params![caja_id],
        )
        .await
    {
        if let Ok(Some(r)) = f.next().await {
            inicial = r.get::<f64>(0).unwrap_or(0.0);
            contado = r.get::<f64>(1).ok();
            diferencia = r.get::<f64>(2).ok();
            fecha_cierre = r.get::<String>(3).ok();
        }
    }
    let (mut ventas, mut vueltos) = (0.0, 0.0);
    if let Ok(mut f) = conn
        .query(
            "SELECT CAST(COALESCE(SUM(CASE WHEN tipo = 'VENTA' THEN monto END), 0) AS REAL),
                    CAST(COALESCE(-SUM(CASE WHEN tipo = 'VUELTO' THEN monto END), 0) AS REAL)
             FROM movimientos_dolares WHERE caja_id = ?1",
            libsql::params![caja_id],
        )
        .await
    {
        if let Ok(Some(r)) = f.next().await {
            ventas = r.get::<f64>(0).unwrap_or(0.0);
            vueltos = r.get::<f64>(1).unwrap_or(0.0);
        }
    }
    Ok(CajaDolares {
        caja_id,
        abierta,
        monto_inicial: r2(inicial),
        ventas: r2(ventas),
        vueltos: r2(vueltos),
        esperado: r2(inicial + ventas - vueltos),
        contado,
        diferencia,
        fecha_cierre,
    })
}

#[derive(Deserialize)]
pub struct FiltroCaja {
    /// Una caja en particular (historial); sin ella, la abierta de quien consulta.
    pub caja_id: Option<i64>,
}

async fn caja_pedida(conn: &libsql::Connection, claims: &Claims, caja_id: Option<i64>) -> Result<i64, Fallo> {
    if let Some(id) = caja_id {
        return Ok(id);
    }
    let varias = crate::handlers::cajas::varias_cajas(conn).await;
    crate::handlers::cajas::caja_de_usuario(conn, claims.sub, varias)
        .await?
        .ok_or_else(|| (StatusCode::NOT_FOUND, "No hay una caja abierta.".to_string()))
}

/// GET /dolares/caja[?caja_id=] — la caja en dólares (la abierta de quien consulta).
pub async fn obtener_caja(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
    Query(f): Query<FiltroCaja>,
) -> Result<Json<CajaDolares>, Fallo> {
    let conn = tenant.0.connect().map_err(e500)?;
    exigir_modulo(&conn, MODULO_DOLARES, NOMBRE_MODULO).await?;
    let caja = caja_pedida(&conn, &claims, f.caja_id).await?;
    Ok(Json(resumen_caja(&conn, caja).await?))
}

#[derive(Deserialize)]
pub struct DatosCajaDolares {
    /// Con qué US$ empieza la caja (opcional).
    pub monto_inicial: Option<f64>,
    /// Lo contado al cerrar (opcional): queda con su diferencia.
    pub contado: Option<f64>,
}

/// PUT /dolares/caja — inicial y/o lo contado al cerrar de la caja abierta.
pub async fn guardar_caja(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
    Json(d): Json<DatosCajaDolares>,
) -> Result<Json<CajaDolares>, Fallo> {
    let conn = tenant.0.connect().map_err(e500)?;
    exigir_modulo(&conn, MODULO_DOLARES, NOMBRE_MODULO).await?;
    let caja = caja_pedida(&conn, &claims, None).await?;
    let valido = |n: f64| n.is_finite() && (0.0..=10_000_000.0).contains(&n);
    conn.execute("INSERT OR IGNORE INTO cajas_dolares (caja_id) VALUES (?1)", libsql::params![caja])
        .await
        .map_err(e500)?;
    if let Some(inicial) = d.monto_inicial {
        if !valido(inicial) {
            return Err(malo("El monto inicial en dólares no es válido."));
        }
        conn.execute(
            "UPDATE cajas_dolares SET monto_inicial = ?1 WHERE caja_id = ?2",
            libsql::params![r2(inicial), caja],
        )
        .await
        .map_err(e500)?;
    }
    if let Some(contado) = d.contado {
        if !valido(contado) {
            return Err(malo("Lo contado en dólares no es válido."));
        }
        let esperado = resumen_caja(&conn, caja).await?.esperado;
        conn.execute(
            "UPDATE cajas_dolares SET contado = ?1, diferencia = ?2, fecha_cierre = ?3 WHERE caja_id = ?4",
            libsql::params![r2(contado), r2(contado - esperado), crate::logica::tiempo::ahora_lima(), caja],
        )
        .await
        .map_err(e500)?;
    }
    Ok(Json(resumen_caja(&conn, caja).await?))
}

#[cfg(test)]
mod pruebas {
    use super::*;

    #[test]
    fn precio_de_cada_linea() {
        let v = VentaEnDolares { tc_oficial: 3.433, tc_cobro: 3.463, fijos: [(7, 20.0)].into_iter().collect(), caja_dolares: false };
        // Sin precio fijo: el de soles entre el oficial.
        assert_eq!(v.precio_linea(1, 75.0), 21.85);
        // Con precio fijo: en soles se cobra US$ 20 × 3.463 = S/ 69.26.
        assert_eq!(v.soles_de_fijo(7), Some(69.26));
        assert_eq!(v.precio_linea(7, 69.26), 20.0);
        // Si se cobró otro precio (por mayor, cotizado), se convierte.
        assert_eq!(v.precio_linea(7, 60.0), 17.48);
    }

    #[test]
    fn vuelto_en_dolares_o_soles() {
        let p = PagoDolares { recibido: 100.0, vuelto_en: Some("USD".into()) };
        assert_eq!(p.vuelto(54.96), Ok((45.04, false)));
        let p = PagoDolares { recibido: 100.0, vuelto_en: Some("pen".into()) };
        assert_eq!(p.vuelto(54.96), Ok((45.04, true)));
        assert!(PagoDolares { recibido: 50.0, vuelto_en: None }.vuelto(54.96).is_err());
        assert!(PagoDolares { recibido: 0.0, vuelto_en: None }.vuelto(1.0).is_err());
    }

    #[test]
    fn configuracion_valida() {
        let c = ConfiguracionDolares { tc_cobro: " propio ".into(), tc_cobro_margen: 0.03149, ..Default::default() };
        let c = c.validar().unwrap();
        assert_eq!(c.tc_cobro, "PROPIO");
        assert_eq!(c.tc_cobro_margen, 0.031);
        assert_eq!(c.tc_para_cobrar(3.781), 3.812);
        let oficial = ConfiguracionDolares { tc_cobro_margen: 0.5, ..Default::default() }.validar().unwrap();
        assert_eq!(oficial.tc_cobro_margen, 0.0);
        assert_eq!(oficial.tc_para_cobrar(3.781), 3.781);
        assert!(ConfiguracionDolares { tc_cobro: "PROPIO".into(), tc_cobro_margen: 2.0, ..Default::default() }.validar().is_err());
        assert!(ConfiguracionDolares { tc_cobro: "OTRO".into(), ..Default::default() }.validar().is_err());
    }
}
