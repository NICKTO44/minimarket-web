//! Tras una venta el punto de venta pide solo los productos vendidos
//! (GET /productos/actualizados?ids=...) en vez de toda la lista, para leer
//! menos filas en Turso. Deben venir con los mismos datos que en la lista
//! completa, incluido el stock vendible de un producto con lotes.
//!
//!   cargo test --test productos_actualizados

use std::sync::Arc;

use axum::{
    extract::{Extension, Query},
    Json,
};
use minimarket_backend::handlers::productos;
use minimarket_backend::tenants::TenantDb;

async fn base() -> Arc<TenantDb> {
    let ruta = std::env::temp_dir().join(format!("actualizados_{}.db", std::process::id()));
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
        "INSERT INTO categorias (id, nombre) VALUES (900, 'Bebidas');
         INSERT INTO productos (id, codigo, nombre, precio, stock, categoria_id, activo) VALUES
            (1, 'A1', 'Agua', 2, 10, 900, 1),
            (2, 'C1', 'Cerveza', 7, 24, 900, 1),
            (3, 'G1', 'Gaseosa', 3, 5, 900, 1),
            (4, 'V1', 'Vino viejo', 30, 2, 900, 0);
         UPDATE productos SET lleva_vencimiento = 1 WHERE id = 3;
         INSERT INTO lotes_producto (producto_id, cantidad, fecha_vencimiento, activo) VALUES
            (3, 4, '2099-12-31', 1),
            (3, 9, '2000-01-01', 1);",
    )
    .await
    .expect("datos de prueba");
    Arc::new(TenantDb(Arc::new(db)))
}

async fn actualizados(t: &Arc<TenantDb>, ids: &str) -> Vec<productos_tipo::Producto> {
    let Json(lista) = productos::productos_actualizados(
        Extension(t.clone()),
        Query(productos::IdsProductos { ids: Some(ids.to_string()) }),
    )
    .await
    .expect("actualizados");
    lista
}

mod productos_tipo {
    pub use minimarket_backend::models::producto::Producto;
}

#[tokio::test]
async fn solo_los_pedidos_y_con_los_mismos_datos_que_la_lista() {
    let t = base().await;
    let Json(todos) = productos::listar_productos(Extension(t.clone())).await.expect("listar");

    let algunos = actualizados(&t, "3,1").await;
    let ids: Vec<i64> = algunos.iter().map(|p| p.id).collect();
    // En el mismo orden que la lista (por nombre): Agua, Gaseosa.
    assert_eq!(ids, [1, 3]);
    for p in &algunos {
        let igual = todos.iter().find(|x| x.id == p.id).expect("está en la lista");
        assert_eq!(serde_json::to_value(p).unwrap(), serde_json::to_value(igual).unwrap());
    }
    // La gaseosa va por lotes: solo cuenta el lote vigente (4), no el vencido.
    assert_eq!(algunos.iter().find(|p| p.id == 3).unwrap().stock, 4.0);

    // Un desactivado no viene (igual que en la lista); sin ids, nada.
    assert!(actualizados(&t, "4").await.is_empty());
    assert!(actualizados(&t, "").await.is_empty());
    assert!(actualizados(&t, "x, -2, 0").await.is_empty());
}

#[test]
fn lee_los_ids_con_cuidado() {
    assert_eq!(productos::ids_de_texto("12, 40,x,12,-1,0"), [12, 40]);
    let muchos: String = (1..=400).map(|i| i.to_string()).collect::<Vec<_>>().join(",");
    assert_eq!(productos::ids_de_texto(&muchos).len(), 300);
}
