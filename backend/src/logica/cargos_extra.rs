//! Comprobantes extra de los ciclos ya cerrados.
//!
//! El uso del ciclo (logica/plan.rs) se calcula al vuelo y, al empezar el
//! ciclo siguiente, el extra del anterior ya no se ve. Aquí se guarda en la
//! base central (tabla `cargos_extra`) como PENDIENTE para cobrarlo en una
//! próxima mensualidad. Cristhian lo marca PAGADO desde el panel cuando el
//! cliente se lo paga, y el negocio lo ve en su Suscripción.
//!
//! No hay tarea programada: cada vez que se calcula el uso de un negocio
//! (panel o Suscripción) se revisan sus últimos ciclos cerrados y se guarda
//! el que falte. Cada ciclo se guarda una sola vez (UNIQUE) y no se guarda
//! uno que se cruce con otro ya guardado (si el día de corte cambió al
//! renovar tarde, no se cobra dos veces el mismo tramo).

use chrono::NaiveDate;
use serde::Serialize;
use std::collections::HashMap;

use crate::logica::plan::{calcular, ciclo_con_prueba, contar_comprobantes, registro_en_lima, Plan};
use crate::logica::tiempo::{ahora_lima, hoy_lima};

/// Solo ciclos que terminan desde este día. Lo anterior a esta función no se
/// cobra de forma automática (si hubo algo, se arregló a mano).
pub const DESDE: &str = "2026-12-09";

/// Cuántos ciclos cerrados hacia atrás se revisan cada vez.
const CICLOS_ATRAS: usize = 3;

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct CargoExtra {
    pub id: i64,
    /// Primer y último día del ciclo ("2026-11-10", "2026-12-09").
    pub ciclo_inicio: String,
    pub ciclo_fin: String,
    pub plan: String,
    pub limite: i64,
    pub usados: i64,
    pub extra: i64,
    pub precio_extra: f64,
    pub monto: f64,
    /// "PENDIENTE" o "PAGADO".
    pub estado: String,
    pub pagado_en: Option<String>,
}

/// Al arrancar: crea la tabla en la central si falta. Solo agrega.
pub async fn preparar(central: &libsql::Connection) -> Result<(), String> {
    central
        .execute(
            "CREATE TABLE IF NOT EXISTS cargos_extra (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                tienda_id INTEGER NOT NULL,
                ciclo_inicio TEXT NOT NULL,
                ciclo_fin TEXT NOT NULL,
                plan TEXT NOT NULL,
                limite INTEGER NOT NULL,
                usados INTEGER NOT NULL,
                extra INTEGER NOT NULL,
                precio_extra REAL NOT NULL,
                monto REAL NOT NULL,
                estado TEXT NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE', 'PAGADO')),
                creado_en TEXT NOT NULL,
                pagado_en TEXT,
                UNIQUE (tienda_id, ciclo_inicio)
            )",
            (),
        )
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Desde qué día se cobran ciclos: DESDE, o CARGOS_EXTRA_DESDE (opcional,
/// AAAA-MM-DD) solo para probar en local.
fn desde_configurado(hoy: NaiveDate) -> NaiveDate {
    std::env::var("CARGOS_EXTRA_DESDE")
        .ok()
        .and_then(|v| NaiveDate::parse_from_str(v.trim(), "%Y-%m-%d").ok())
        .or_else(|| NaiveDate::parse_from_str(DESDE, "%Y-%m-%d").ok())
        .unwrap_or(hoy)
}

/// Ciclos cerrados a revisar, del más reciente al más antiguo: (inicio,
/// siguiente). Sin vencimiento (demos) no hay ciclos que cobrar.
pub fn ciclos_cerrados(vence: Option<NaiveDate>, registro: Option<NaiveDate>, hoy: NaiveDate) -> Vec<(NaiveDate, NaiveDate)> {
    ciclos_cerrados_desde(vence, registro, hoy, desde_configurado(hoy))
}

fn ciclos_cerrados_desde(
    vence: Option<NaiveDate>,
    registro: Option<NaiveDate>,
    hoy: NaiveDate,
    desde: NaiveDate,
) -> Vec<(NaiveDate, NaiveDate)> {
    let Some(_) = vence else { return Vec::new() };
    let (mut inicio_actual, _, _) = ciclo_con_prueba(vence, registro, hoy);
    let mut salida = Vec::new();
    for _ in 0..CICLOS_ATRAS {
        let Some(dia) = inicio_actual.pred_opt() else { break };
        let (inicio, siguiente, _) = ciclo_con_prueba(vence, registro, dia);
        // Terminó antes de DESDE, o antes de que existiera el negocio.
        if siguiente <= desde || registro.is_some_and(|r| siguiente <= r) || inicio >= inicio_actual {
            break;
        }
        salida.push((inicio, siguiente));
        inicio_actual = inicio;
    }
    salida
}

/// Guarda como PENDIENTE el extra de los ciclos cerrados que aún no estén.
/// `tenant` es la base del negocio; `central`, la base central.
pub async fn registrar_cerrados(
    central: &libsql::Connection,
    tenant: &libsql::Connection,
    tienda_id: i64,
    fecha_vencimiento: Option<&str>,
    fecha_creacion: Option<&str>,
    plan: &Plan,
) -> Result<usize, String> {
    let hoy = NaiveDate::parse_from_str(&hoy_lima(), "%Y-%m-%d").map_err(|e| e.to_string())?;
    registrar_en(central, tenant, tienda_id, fecha_vencimiento, fecha_creacion, plan, hoy, desde_configurado(hoy)).await
}

#[allow(clippy::too_many_arguments)]
async fn registrar_en(
    central: &libsql::Connection,
    tenant: &libsql::Connection,
    tienda_id: i64,
    fecha_vencimiento: Option<&str>,
    fecha_creacion: Option<&str>,
    plan: &Plan,
    hoy: NaiveDate,
    desde: NaiveDate,
) -> Result<usize, String> {
    let vence = fecha_vencimiento.and_then(|f| NaiveDate::parse_from_str(f.get(..10).unwrap_or(f), "%Y-%m-%d").ok());
    let registro = fecha_creacion.and_then(registro_en_lima);
    let mut nuevos = 0;
    for (inicio, siguiente) in ciclos_cerrados_desde(vence, registro, hoy, desde) {
        let uso_inicio = inicio.format("%Y-%m-%d").to_string();
        let ultimo = siguiente.pred_opt().unwrap_or(siguiente).format("%Y-%m-%d").to_string();
        // Ya guardado, o se cruza con un ciclo guardado: nada que hacer.
        let mut filas = central
            .query(
                "SELECT 1 FROM cargos_extra WHERE tienda_id = ?1 AND ciclo_inicio <= ?2 AND ciclo_fin >= ?3 LIMIT 1",
                libsql::params![tienda_id, ultimo.clone(), uso_inicio.clone()],
            )
            .await
            .map_err(|e| e.to_string())?;
        if filas.next().await.map_err(|e| e.to_string())?.is_some() {
            continue;
        }
        drop(filas);
        let (boletas, facturas) = contar_comprobantes(tenant, inicio, siguiente).await?;
        let uso = calcular(plan, inicio, siguiente, boletas, facturas);
        if uso.extra <= 0 {
            continue;
        }
        nuevos += central
            .execute(
                "INSERT OR IGNORE INTO cargos_extra
                    (tienda_id, ciclo_inicio, ciclo_fin, plan, limite, usados, extra, precio_extra, monto, estado, creado_en)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'PENDIENTE', ?10)",
                libsql::params![
                    tienda_id,
                    uso.ciclo_inicio,
                    uso.ciclo_fin,
                    uso.plan,
                    uso.limite,
                    uso.usados,
                    uso.extra,
                    uso.precio_extra,
                    uso.monto_extra,
                    ahora_lima()
                ],
            )
            .await
            .map_err(|e| e.to_string())? as usize;
    }
    Ok(nuevos)
}

/// Los cargos de un negocio, del ciclo más reciente al más antiguo.
pub async fn listar(central: &libsql::Connection, tienda_id: i64) -> Result<Vec<CargoExtra>, String> {
    let mut filas = central
        .query(
            "SELECT id, ciclo_inicio, ciclo_fin, plan, limite, usados, extra, precio_extra, monto, estado, pagado_en
             FROM cargos_extra WHERE tienda_id = ?1 ORDER BY ciclo_inicio DESC",
            libsql::params![tienda_id],
        )
        .await
        .map_err(|e| e.to_string())?;
    let mut salida = Vec::new();
    while let Some(f) = filas.next().await.map_err(|e| e.to_string())? {
        salida.push(CargoExtra {
            id: f.get(0).unwrap_or(0),
            ciclo_inicio: f.get(1).unwrap_or_default(),
            ciclo_fin: f.get(2).unwrap_or_default(),
            plan: f.get(3).unwrap_or_default(),
            limite: f.get(4).unwrap_or(0),
            usados: f.get(5).unwrap_or(0),
            extra: f.get(6).unwrap_or(0),
            precio_extra: f.get(7).unwrap_or(0.0),
            monto: f.get(8).unwrap_or(0.0),
            estado: f.get(9).unwrap_or_else(|_| "PENDIENTE".into()),
            pagado_en: f.get(10).unwrap_or(None),
        });
    }
    Ok(salida)
}

/// Total pendiente de cada negocio (solo los que deben algo).
pub async fn pendientes_por_negocio(central: &libsql::Connection) -> Result<HashMap<i64, f64>, String> {
    let mut filas = central
        .query("SELECT tienda_id, SUM(monto) FROM cargos_extra WHERE estado = 'PENDIENTE' GROUP BY tienda_id", ())
        .await
        .map_err(|e| e.to_string())?;
    let mut salida = HashMap::new();
    while let Some(f) = filas.next().await.map_err(|e| e.to_string())? {
        if let (Ok(id), Ok(monto)) = (f.get::<i64>(0), f.get::<f64>(1)) {
            salida.insert(id, (monto * 100.0).round() / 100.0);
        }
    }
    Ok(salida)
}

/// Total pendiente de los cargos de un negocio.
pub fn total_pendiente(cargos: &[CargoExtra]) -> f64 {
    let suma: f64 = cargos.iter().filter(|c| c.estado == "PENDIENTE").map(|c| c.monto).sum();
    (suma * 100.0).round() / 100.0
}

/// Marca un cargo como pagado (o lo devuelve a pendiente si se marcó por
/// error). Devuelve el tienda_id del cargo, o None si no existe.
pub async fn marcar(central: &libsql::Connection, id: i64, pagado: bool) -> Result<Option<i64>, String> {
    let cambiados = if pagado {
        central
            .execute(
                "UPDATE cargos_extra SET estado = 'PAGADO', pagado_en = ?2 WHERE id = ?1",
                libsql::params![id, ahora_lima()],
            )
            .await
    } else {
        central
            .execute("UPDATE cargos_extra SET estado = 'PENDIENTE', pagado_en = NULL WHERE id = ?1", libsql::params![id])
            .await
    }
    .map_err(|e| e.to_string())?;
    if cambiados == 0 {
        return Ok(None);
    }
    let mut filas = central
        .query("SELECT tienda_id FROM cargos_extra WHERE id = ?1", libsql::params![id])
        .await
        .map_err(|e| e.to_string())?;
    Ok(filas.next().await.map_err(|e| e.to_string())?.and_then(|f| f.get::<i64>(0).ok()))
}

#[cfg(test)]
mod pruebas {
    use super::*;

    fn f(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }

    #[test]
    fn samantha_su_ciclo_de_noviembre_se_revisa_el_10() {
        // Registro 7-nov, paga los 10, hoy 10-dic: el ciclo cerrado es 10-nov → 9-dic.
        let ciclos = ciclos_cerrados_desde(Some(f("2027-01-10")), Some(f("2026-11-07")), f("2026-12-10"), f(DESDE));
        assert_eq!(ciclos, vec![(f("2026-11-07"), f("2026-12-10"))]);
    }

    #[test]
    fn lo_que_termino_antes_de_desde_no_se_revisa() {
        // PFASA: su ciclo cerrado terminó el 5-dic (antes del 9-dic).
        assert!(ciclos_cerrados_desde(Some(f("2027-01-06")), Some(f("2026-11-04")), f("2026-12-10"), f(DESDE)).is_empty());
    }

    #[test]
    fn sin_vencimiento_no_hay_cargos() {
        assert!(ciclos_cerrados_desde(None, Some(f("2026-11-04")), f("2027-03-10"), f(DESDE)).is_empty());
    }

    #[test]
    fn revisa_hasta_tres_ciclos_atras() {
        let ciclos = ciclos_cerrados_desde(Some(f("2027-04-15")), Some(f("2026-10-01")), f("2027-03-20"), f(DESDE));
        assert_eq!(
            ciclos,
            vec![(f("2027-02-15"), f("2027-03-15")), (f("2027-01-15"), f("2027-02-15")), (f("2026-12-15"), f("2027-01-15"))]
        );
    }

    #[test]
    fn total_solo_de_pendientes() {
        let c = |monto: f64, estado: &str| CargoExtra {
            id: 1,
            ciclo_inicio: "2026-11-10".into(),
            ciclo_fin: "2026-12-09".into(),
            plan: "Plan comercial".into(),
            limite: 700,
            usados: 714,
            extra: 14,
            precio_extra: 0.1,
            monto,
            estado: estado.into(),
            pagado_en: None,
        };
        assert_eq!(total_pendiente(&[c(1.4, "PENDIENTE"), c(2.1, "PAGADO"), c(0.3, "PENDIENTE")]), 1.7);
    }

    /// De punta a punta, con bases en memoria (como Samantha): se guarda el
    /// extra del ciclo cerrado una sola vez, se lista, se marca pagado y se
    /// devuelve a pendiente; un ciclo que se cruza con uno guardado no se
    /// vuelve a cobrar.
    #[tokio::test]
    async fn guardar_listar_y_marcar_pagado() {
        let central_db = libsql::Builder::new_local(":memory:").build().await.unwrap();
        let central = central_db.connect().unwrap();
        preparar(&central).await.unwrap();
        preparar(&central).await.unwrap(); // dos veces: no falla

        let tenant_db = libsql::Builder::new_local(":memory:").build().await.unwrap();
        let tenant = tenant_db.connect().unwrap();
        tenant
            .execute(
                "CREATE TABLE comprobantes_electronicos (id INTEGER PRIMARY KEY, tipo TEXT, proveedor TEXT, estado TEXT, fecha_emision TEXT)",
                (),
            )
            .await
            .unwrap();
        // Ciclo cerrado 7-nov → 9-dic (incluye la prueba): 5 que cuentan.
        // Más uno MOCK y uno rechazado (no cuentan) y uno del ciclo nuevo.
        for (tipo, proveedor, estado, fecha) in [
            ("BOLETA", "SUNAT_DIRECTO", "ACEPTADO", "2026-11-08 10:00:00"),
            ("BOLETA", "SUNAT_DIRECTO", "ACEPTADO", "2026-11-20 12:00:00"),
            ("FACTURA", "SUNAT_DIRECTO", "ACEPTADO", "2026-12-01 09:00:00"),
            ("BOLETA", "SUNAT_DIRECTO", "PENDIENTE", "2026-12-09 23:30:00"),
            ("BOLETA", "SUNAT_DIRECTO", "ACEPTADO", "2026-12-09 23:59:00"),
            ("BOLETA", "MOCK", "ACEPTADO", "2026-12-02 10:00:00"),
            ("BOLETA", "SUNAT_DIRECTO", "RECHAZADO", "2026-12-03 10:00:00"),
            ("BOLETA", "SUNAT_DIRECTO", "ACEPTADO", "2026-12-10 00:10:00"),
        ] {
            tenant
                .execute(
                    "INSERT INTO comprobantes_electronicos (tipo, proveedor, estado, fecha_emision) VALUES (?1, ?2, ?3, ?4)",
                    libsql::params![tipo, proveedor, estado, fecha],
                )
                .await
                .unwrap();
        }
        let plan = Plan { nombre: "Plan comercial".into(), precio: 89.0, limite: 3, precio_extra: 0.10 };
        let (vence, registro, hoy, desde) = (Some("2027-01-10"), Some("2026-11-07 15:00:00"), f("2026-12-10"), f(DESDE));

        // Se guarda una sola vez.
        assert_eq!(registrar_en(&central, &tenant, 7, vence, registro, &plan, hoy, desde).await.unwrap(), 1);
        assert_eq!(registrar_en(&central, &tenant, 7, vence, registro, &plan, hoy, desde).await.unwrap(), 0);

        let cargos = listar(&central, 7).await.unwrap();
        assert_eq!(cargos.len(), 1);
        let c = &cargos[0];
        assert_eq!((c.ciclo_inicio.as_str(), c.ciclo_fin.as_str()), ("2026-11-07", "2026-12-09"));
        assert_eq!((c.usados, c.limite, c.extra, c.monto), (5, 3, 2, 0.2));
        assert_eq!(c.estado, "PENDIENTE");
        assert_eq!(total_pendiente(&cargos), 0.2);
        assert_eq!(pendientes_por_negocio(&central).await.unwrap().get(&7), Some(&0.2));
        // Otro negocio no ve nada.
        assert!(listar(&central, 8).await.unwrap().is_empty());

        // Marcar pagado: ya no queda pendiente.
        assert_eq!(marcar(&central, c.id, true).await.unwrap(), Some(7));
        let cargos = listar(&central, 7).await.unwrap();
        assert_eq!(cargos[0].estado, "PAGADO");
        assert!(cargos[0].pagado_en.is_some());
        assert_eq!(total_pendiente(&cargos), 0.0);
        assert!(pendientes_por_negocio(&central).await.unwrap().get(&7).is_none());

        // Volver a pendiente (si se marcó por error).
        assert_eq!(marcar(&central, c.id, false).await.unwrap(), Some(7));
        let cargos = listar(&central, 7).await.unwrap();
        assert_eq!(cargos[0].estado, "PENDIENTE");
        assert!(cargos[0].pagado_en.is_none());

        // Un cargo que no existe.
        assert_eq!(marcar(&central, 999, true).await.unwrap(), None);

        // Renovó tarde y su día de corte pasó al 15: el ciclo 15-nov → 14-dic
        // se cruza con el ya guardado, así que no se cobra otra vez.
        assert_eq!(
            registrar_en(&central, &tenant, 7, Some("2027-01-15"), registro, &plan, f("2026-12-16"), desde).await.unwrap(),
            0
        );
        assert_eq!(listar(&central, 7).await.unwrap().len(), 1);

        // Dentro del límite no se guarda nada.
        let holgado = Plan { limite: 700, ..plan.clone() };
        assert_eq!(registrar_en(&central, &tenant, 9, vence, registro, &holgado, hoy, desde).await.unwrap(), 0);
    }
}
