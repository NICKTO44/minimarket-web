//! Registro de ventas para el contador (Reportes → "Excel para el contador"):
//! solo boletas, facturas y notas de crédito informadas a SUNAT.
//!
//!   cargo test --test registro_comprobantes_sunat

use std::sync::Arc;

use axum::extract::{Extension, Query};
use minimarket_backend::handlers::reportes;
use minimarket_backend::models::auth::Claims;
use minimarket_backend::tenants::TenantDb;

fn usuario(rol_id: i64) -> Claims {
    Claims { sub: 1, username: "u".into(), rol_id, nombre_completo: "U".into(), tienda_id: 1, exp: usize::MAX, tv: 0 }
}

#[tokio::test]
async fn solo_lo_que_va_a_sunat() {
    let ruta = std::env::temp_dir().join(format!("registro_sunat_{}.db", std::process::id()));
    let _ = std::fs::remove_file(&ruta);
    let db = libsql::Builder::new_local(&ruta).build().await.unwrap();
    let conn = db.connect().unwrap();
    conn.execute_batch(include_str!("../schema.sql")).await.unwrap();
    let mut migraciones: Vec<_> = std::fs::read_dir("migraciones")
        .unwrap()
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().map(|x| x == "sql").unwrap_or(false))
        .collect();
    migraciones.sort();
    for m in &migraciones {
        conn.execute_batch(&std::fs::read_to_string(m).unwrap()).await.unwrap();
    }
    let doc = |tipo: &str, serie: &str, n: i64, fecha: &str, total: f64| {
        format!(
            r#"{{"tipoDoc":"{tipo}","serie":"{serie}","correlativo":"{n}","fechaEmision":"{fecha}T21:30:00-05:00","tipoMoneda":"PEN",
               "client":{{"tipoDoc":"1","numDoc":"12345678","rznSocial":"JUAN"}},"mtoOperGravadas":{g},"mtoIGV":{i},"mtoImpVenta":{total},
               "numDocfectado":"BM01-1"}}"#,
            g = ((total / 1.18) * 100.0_f64).round() / 100.0,
            i = ((total - (total / 1.18 * 100.0).round() / 100.0) * 100.0_f64).round() / 100.0,
        )
    };
    conn.execute_batch(&format!(
        "INSERT INTO usuarios (id, username, password_hash, nombre_completo, rol_id) VALUES (1, 'a', 'x', 'A', 1);
         INSERT INTO ventas (id, folio, subtotal, total, metodo_pago, usuario_id, estado, fecha_hora) VALUES
           (1, 'V-1', 11.8, 11.8, 'EFECTIVO', 1, 'COMPLETADA', '2026-12-15 15:00:00'),
           (2, 'V-2', 5.9, 5.9, 'EFECTIVO', 1, 'COMPLETADA', '2026-12-15 16:00:00'),
           (3, 'V-3', 3.0, 3.0, 'EFECTIVO', 1, 'COMPLETADA', '2026-12-15 17:00:00'),
           (4, 'V-4', 2.0, 2.0, 'EFECTIVO', 1, 'COMPLETADA', '2026-12-16 02:30:00'),
           (5, 'V-5', 9.0, 9.0, 'EFECTIVO', 1, 'COMPLETADA', '2026-12-15 18:00:00');
         INSERT INTO comprobantes_electronicos (id, venta_id, tipo, proveedor, serie, numero, estado, fecha_emision, anulacion) VALUES
           (1, 1, 'BOLETA', 'SUNAT_DIRECTO', 'BM01', 1, 'ACEPTADO', '2026-12-15 15:00:00', NULL),
           (2, 2, 'BOLETA', 'SUNAT_DIRECTO', 'BM01', 2, 'RECHAZADO', '2026-12-15 16:00:00', NULL),
           (3, 3, 'BOLETA', 'SUNAT_DIRECTO', 'BM01', 3, 'ACEPTADO', '2026-12-15 17:00:00', 'ANULADO'),
           (4, 4, 'BOLETA', 'SUNAT_DIRECTO', 'BM01', 4, 'ACEPTADO', '2026-12-16 02:30:00', NULL);
         INSERT INTO comprobante_archivos (comprobante_id, documento) VALUES
           (1, '{}'), (2, '{}'), (3, '{}'), (4, '{}');
         INSERT INTO notas_credito (comprobante_id, venta_id, serie, numero, motivo_codigo, motivo, total, estado, documento, fecha_emision)
           VALUES (1, 1, 'BN01', 1, '07', 'Devolución', 5.9, 'ACEPTADO', '{}', '2026-12-15 20:00:00');",
        doc("03", "BM01", 1, "2026-12-15", 11.8).replace('\'', "''"),
        doc("03", "BM01", 2, "2026-12-15", 5.9).replace('\'', "''"),
        doc("03", "BM01", 3, "2026-12-15", 3.0).replace('\'', "''"),
        // Emitida a las 9:30 p. m. del 15 (la base la guardó con fecha UTC del 16).
        doc("03", "BM01", 4, "2026-12-15", 2.0).replace('\'', "''"),
        doc("07", "BN01", 1, "2026-12-15", 5.9).replace('\'', "''"),
    ))
    .await
    .unwrap();
    let t = Arc::new(TenantDb(Arc::new(db)));
    let rango = || Query(reportes::RangoFechas { fecha_inicio: "2026-12-15".into(), fecha_fin: "2026-12-15".into() });

    // Un cajero no lo descarga.
    assert!(reportes::comprobantes_sunat(Extension(t.clone()), Extension(usuario(2)), rango()).await.is_err());

    let filas = reportes::comprobantes_sunat(Extension(t.clone()), Extension(usuario(1)), rango()).await.unwrap().0;
    let claves: Vec<(String, i64, String, f64)> = filas.iter().map(|r| (r.serie.clone(), r.numero, r.estado.clone(), r.total)).collect();
    assert_eq!(
        claves,
        vec![
            ("BM01".into(), 1, "ACEPTADO".into(), 11.8),
            ("BM01".into(), 3, "ANULADO".into(), 0.0),
            ("BM01".into(), 4, "ACEPTADO".into(), 2.0),
            ("BN01".into(), 1, "ACEPTADO".into(), -5.9),
        ]
    );
    assert_eq!(filas[0].tipo_cpe, "03");
    assert_eq!(filas[3].referencia.as_deref(), Some("BM01-1"));
    assert_eq!(filas[0].folio_venta, "V-1");
}
