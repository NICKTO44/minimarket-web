//! Configuración → Usuarios → "Nombre": el administrador corrige el nombre
//! completo de un usuario (el que sale como cajero o vendedor). Pedido de
//! PFASA (dic-2026).
//!
//!   cargo test --test nombre_usuario

use std::sync::Arc;

use axum::{extract::{Extension, Path}, http::StatusCode, Json};
use minimarket_backend::handlers::configuracion::{cambiar_nombre_usuario, NuevoNombreUsuario};
use minimarket_backend::models::auth::Claims;
use minimarket_backend::tenants::TenantDb;

async fn base(caso: &str) -> Arc<TenantDb> {
    let ruta = std::env::temp_dir().join(format!("nombre_usuario_{}_{}.db", caso, std::process::id()));
    let _ = std::fs::remove_file(&ruta);
    let db = libsql::Builder::new_local(&ruta).build().await.expect("base local");
    let conn = db.connect().unwrap();
    conn.execute_batch(include_str!("../schema.sql")).await.expect("schema.sql");
    let mut migraciones: Vec<_> = std::fs::read_dir("migraciones")
        .unwrap()
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().map(|x| x == "sql").unwrap_or(false))
        .collect();
    migraciones.sort();
    for m in &migraciones {
        conn.execute_batch(&std::fs::read_to_string(m).unwrap())
            .await
            .unwrap_or_else(|e| panic!("{}: {}", m.display(), e));
    }
    conn.execute_batch(
        "INSERT INTO usuarios (id, username, password_hash, nombre_completo, rol_id) VALUES
            (1, 'admin', 'x', 'Pfasa Automotriz', 1),
            (2, 'leonardo', 'x', 'LEONARDO SHANDE', 2);",
    )
    .await
    .expect("usuarios");
    Arc::new(TenantDb(Arc::new(db)))
}

fn usuario(id: i64, rol_id: i64) -> Claims {
    Claims { sub: id, username: format!("u{}", id), rol_id, nombre_completo: format!("Usuario {}", id), tienda_id: 1, exp: usize::MAX, tv: 0 }
}

async fn nombre_de(t: &Arc<TenantDb>, id: i64) -> String {
    let conn = t.0.connect().unwrap();
    let mut f = conn.query("SELECT nombre_completo FROM usuarios WHERE id = ?1", libsql::params![id]).await.unwrap();
    f.next().await.unwrap().unwrap().get(0).unwrap()
}

async fn cambiar(t: &Arc<TenantDb>, quien: Claims, id: i64, nombre: &str) -> Result<(), StatusCode> {
    cambiar_nombre_usuario(
        Extension(t.clone()),
        Extension(quien),
        Path(id),
        Json(NuevoNombreUsuario { nombre_completo: nombre.to_string() }),
    )
    .await
    .map(|_| ())
    .map_err(|(c, _)| c)
}

#[tokio::test]
async fn el_admin_cambia_el_nombre_de_un_usuario_y_el_suyo() {
    let t = base("admin").await;
    cambiar(&t, usuario(1, 1), 2, "  Leonardo   Saldívar Alarcón ").await.unwrap();
    assert_eq!(nombre_de(&t, 2).await, "Leonardo Saldívar Alarcón");
    cambiar(&t, usuario(1, 1), 1, "PFASA AUTOMOTRIZ E.I.R.L.").await.unwrap();
    assert_eq!(nombre_de(&t, 1).await, "PFASA AUTOMOTRIZ E.I.R.L.");
}

#[tokio::test]
async fn un_vendedor_no_puede_cambiar_nombres() {
    let t = base("vendedor").await;
    assert!(cambiar(&t, usuario(2, 2), 2, "Otro").await.is_err());
    assert_eq!(nombre_de(&t, 2).await, "LEONARDO SHANDE");
}

#[tokio::test]
async fn nombre_vacio_largo_o_usuario_inexistente() {
    let t = base("errores").await;
    assert_eq!(cambiar(&t, usuario(1, 1), 2, "   ").await, Err(StatusCode::BAD_REQUEST));
    assert_eq!(cambiar(&t, usuario(1, 1), 2, &"x".repeat(101)).await, Err(StatusCode::BAD_REQUEST));
    assert_eq!(cambiar(&t, usuario(1, 1), 99, "Nadie").await, Err(StatusCode::NOT_FOUND));
    assert_eq!(nombre_de(&t, 2).await, "LEONARDO SHANDE");
}
