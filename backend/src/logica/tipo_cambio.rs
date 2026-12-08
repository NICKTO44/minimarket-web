//! Tipo de cambio oficial (US$ -> S/) para el módulo Dólares.
//!
//! Regla (SUNAT): las operaciones en dólares se expresan en soles con el tipo
//! de cambio promedio ponderado VENTA publicado por la SBS (el que muestra
//! SUNAT) en la fecha de emisión del comprobante. Si ese día no hubo
//! publicación (fin de semana o feriado), vale la publicación anterior.
//!
//! Se consulta a Factiliza (`GET /v1/tipocambio/info/dia?fecha=`, mismo token
//! FACTILIZA_TOKEN que el DNI/RUC) y se guarda en `tipos_cambio` (migración
//! 0077): cada fecha se consulta una sola vez. Si no se puede consultar, quien
//! llama pide escribirlo a mano: nunca se inventa un tipo de cambio.

use chrono::{Duration, NaiveDate};
use serde::{Deserialize, Serialize};

/// Días hacia atrás que se buscan cuando la fecha no tiene publicación.
const DIAS_ATRAS: i64 = 6;
const TIMEOUT_SEGUNDOS: u64 = 5;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TipoCambio {
    /// Fecha pedida (la del comprobante).
    pub fecha: String,
    /// Fecha cuyo valor se usó (la misma o la publicación anterior).
    pub fecha_publicada: String,
    pub compra: f64,
    pub venta: f64,
    pub fuente: String,
}

/// Un tipo de cambio razonable para US$ -> S/ (evita errores de tipeo como 37.5).
pub fn valido(tc: f64) -> bool {
    tc.is_finite() && (2.0..=6.0).contains(&tc)
}

fn redondear(n: f64, decimales: i32) -> f64 {
    let f = 10f64.powi(decimales);
    (n * f).round() / f
}

/// Un precio unitario en US$ a soles (4 decimales, como los costos).
pub fn precio_a_soles(precio_usd: f64, tc: f64) -> f64 {
    redondear(precio_usd * tc, 4)
}

/// Un monto (total, descuento) en US$ a soles (2 decimales).
pub fn monto_a_soles(monto_usd: f64, tc: f64) -> f64 {
    redondear(monto_usd * tc, 2)
}

/// Precio de venta en US$ a partir del precio en soles (sin precio fijo):
/// 2 decimales; si es menos de US$ 1, 4 (algo que se vende por metro o gramo).
/// El POS usa la misma regla (frontend/src/utils/moneda.js).
pub fn precio_en_dolares(precio_soles: f64, tc: f64) -> f64 {
    if !(tc > 0.0) {
        return 0.0;
    }
    let v = precio_soles / tc;
    if v.abs() < 1.0 { redondear(v, 4) } else { redondear(v, 2) }
}

/// Un tipo de cambio escrito a mano: 3 decimales como lo publica SUNAT.
pub fn normalizar(tc: f64) -> f64 {
    redondear(tc, 3)
}

#[derive(Deserialize, Default)]
struct Respuesta {
    #[serde(default)]
    data: Option<serde_json::Value>,
}

fn numero(v: Option<&serde_json::Value>) -> Option<f64> {
    match v? {
        serde_json::Value::Number(n) => n.as_f64(),
        serde_json::Value::String(s) => s.trim().replace(',', ".").parse().ok(),
        _ => None,
    }
}

/// Consulta Factiliza para una fecha exacta. None si no hay token, no
/// responde o no hay publicación para ese día.
async fn consultar_factiliza(fecha: NaiveDate) -> Option<(f64, f64)> {
    let token = std::env::var("FACTILIZA_TOKEN").ok().filter(|t| !t.trim().is_empty())?;
    let base = std::env::var("FACTILIZA_URL")
        .ok()
        .map(|u| u.trim().trim_end_matches('/').to_string())
        .filter(|u| !u.is_empty())
        .unwrap_or_else(|| "https://api.factiliza.com".to_string());
    let url = format!("{}/v1/tipocambio/info/dia", base);
    let resp = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(TIMEOUT_SEGUNDOS))
        .build()
        .ok()?
        .get(&url)
        .query(&[("fecha", fecha.format("%Y-%m-%d").to_string())])
        .bearer_auth(token)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let cuerpo: Respuesta = resp.json().await.ok()?;
    let data = cuerpo.data?;
    // Si devolvió otra fecha (la última publicada), se acepta solo si no es posterior.
    if let Some(publicada) = data.get("fecha").and_then(|f| f.as_str()) {
        if let Ok(p) = NaiveDate::parse_from_str(publicada.get(..10).unwrap_or(publicada), "%Y-%m-%d") {
            if p > fecha {
                return None;
            }
        }
    }
    let compra = numero(data.get("compra"))?;
    let venta = numero(data.get("venta"))?;
    (valido(compra) && valido(venta)).then_some((compra, venta))
}

async fn guardado(conn: &libsql::Connection, fecha: &str) -> Option<TipoCambio> {
    let mut filas = conn
        .query(
            "SELECT fecha, fecha_publicada, compra, venta, fuente FROM tipos_cambio WHERE fecha = ?1",
            libsql::params![fecha],
        )
        .await
        .ok()?;
    let f = filas.next().await.ok()??;
    Some(TipoCambio {
        fecha: f.get(0).ok()?,
        fecha_publicada: f.get(1).ok()?,
        compra: f.get(2).ok()?,
        venta: f.get(3).ok()?,
        fuente: f.get(4).unwrap_or_default(),
    })
}

/// Tipo de cambio oficial para la fecha de un comprobante: el guardado, o el
/// de Factiliza (esa fecha o, si no hubo publicación, la anterior, hasta 6
/// días atrás), que se guarda para la próxima vez. None = escribirlo a mano.
pub async fn para_fecha(conn: &libsql::Connection, fecha: NaiveDate) -> Option<TipoCambio> {
    let clave = fecha.format("%Y-%m-%d").to_string();
    if let Some(tc) = guardado(conn, &clave).await {
        return Some(tc);
    }
    for atras in 0..=DIAS_ATRAS {
        let dia = fecha - Duration::days(atras);
        let clave_dia = dia.format("%Y-%m-%d").to_string();
        // Una publicación anterior ya guardada como su propia fecha.
        let encontrado = match guardado(conn, &clave_dia).await.filter(|t| t.fecha == t.fecha_publicada) {
            Some(t) => Some((t.compra, t.venta, t.fuente)),
            None => consultar_factiliza(dia).await.map(|(c, v)| (c, v, "FACTILIZA".to_string())),
        };
        if let Some((compra, venta, fuente)) = encontrado {
            let tc = TipoCambio { fecha: clave.clone(), fecha_publicada: clave_dia.clone(), compra, venta, fuente };
            // Se guarda la fecha pedida y, si es otra, también la publicada.
            for (f, p) in [(clave.as_str(), clave_dia.as_str()), (clave_dia.as_str(), clave_dia.as_str())] {
                let _ = conn
                    .execute(
                        "INSERT OR IGNORE INTO tipos_cambio (fecha, fecha_publicada, compra, venta, fuente) VALUES (?1, ?2, ?3, ?4, ?5)",
                        libsql::params![f, p, compra, venta, tc.fuente.clone()],
                    )
                    .await;
            }
            return Some(tc);
        }
    }
    None
}

#[cfg(test)]
mod pruebas {
    use super::*;

    #[test]
    fn conversiones() {
        assert_eq!(precio_a_soles(10.0, 3.781), 37.81);
        assert_eq!(precio_a_soles(0.123456, 3.75), 0.463);
        assert_eq!(monto_a_soles(99.99, 3.781), 378.06);
        assert_eq!(normalizar(3.78149), 3.781);
        assert_eq!(precio_en_dolares(75.0, 3.433), 21.85);
        assert_eq!(precio_en_dolares(0.5, 3.433), 0.1456);
    }

    #[test]
    fn tipo_de_cambio_razonable() {
        assert!(valido(3.781));
        assert!(!valido(37.81));
        assert!(!valido(0.0));
        assert!(!valido(f64::NAN));
    }
}
