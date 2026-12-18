//! Número para pagos por Yape o Plin (Configuración → Datos del negocio).
//!
//!   cargo test --test numero_pagos

use std::sync::Arc;

use axum::{extract::Extension, Json};
use minimarket_backend::handlers::configuracion::{guardar_numero_pagos, numero_pagos, NumeroPagos};
use minimarket_backend::models::auth::Claims;
use minimarket_backend::tenants::TenantDb;

fn usuario(rol_id: i64) -> Claims {
    Claims { sub: 1, username: "u".into(), rol_id, nombre_completo: "U".into(), tienda_id: 1, exp: usize::MAX, tv: 0 }
}

#[tokio::test]
async fn guardar_y_leer_el_numero() {
    let ruta = std::env::temp_dir().join(format!("numero_pagos_{}.db", std::process::id()));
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
    let t = Arc::new(TenantDb(Arc::new(db)));
    let pedir = |n: &str, ti: &str| Json(NumeroPagos { numero: Some(n.into()), titular: Some(ti.into()) });

    // Sin guardar: nada.
    assert_eq!(numero_pagos(&conn).await, NumeroPagos::default());
    // Un cajero no lo cambia.
    assert!(guardar_numero_pagos(Extension(t.clone()), Extension(usuario(2)), pedir("919059247", "")).await.is_err());
    // Número mal escrito.
    assert!(guardar_numero_pagos(Extension(t.clone()), Extension(usuario(1)), pedir("12345", "")).await.is_err());

    let r = guardar_numero_pagos(Extension(t.clone()), Extension(usuario(1)), pedir("+51 919 059 247", "  Lavandería   La Cubana "))
        .await
        .unwrap()
        .0;
    assert_eq!(r, NumeroPagos { numero: Some("919059247".into()), titular: Some("Lavandería La Cubana".into()) });
    assert_eq!(numero_pagos(&conn).await, r);

    // Vacío: se quita (y el titular con él).
    let _ = guardar_numero_pagos(Extension(t.clone()), Extension(usuario(1)), pedir("", "Alguien")).await.unwrap();
    assert_eq!(numero_pagos(&conn).await, NumeroPagos::default());
}
