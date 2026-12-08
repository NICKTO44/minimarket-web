//! Módulo "Dólares" (DOLARES, migración 0077): compras en US$ con el tipo de
//! cambio de la fecha del comprobante; el costo y la caja siguen en soles.
//!
//!   cargo test --test dolares

use std::sync::Arc;

use axum::{
    extract::{Extension, Path, Query},
    Json,
};
use minimarket_backend::handlers::{dolares, proveedores};
use minimarket_backend::models::auth::Claims;
use minimarket_backend::tenants::TenantDb;
use serde_json::json;

async fn base(nombre: &str, modulos: &str) -> Arc<TenantDb> {
    let ruta = std::env::temp_dir().join(format!("dolares_{}_{}.db", nombre, std::process::id()));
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
    conn.execute_batch(&format!(
        "UPDATE configuracion_tienda SET rubro = 'LUBRICENTRO', modulos = '{}';
         INSERT INTO usuarios (id, username, password_hash, nombre_completo, rol_id) VALUES
            (1, 'admin', 'x', 'Dueño', 1), (2, 'caja', 'x', 'Cajera', 2);
         INSERT INTO categorias (id, nombre) VALUES (900, 'Filtros');
         INSERT INTO productos (id, codigo, nombre, precio, precio_compra, stock, categoria_id) VALUES
            (1001, 'FIL-01', 'Filtro de aceite', 60, 30, 0, 900);
         INSERT INTO proveedores (id, nombre) VALUES (7, 'IMPORTADORA SAC');
         -- Tipo de cambio ya guardado: las pruebas no salen a internet.
         INSERT INTO tipos_cambio (fecha, fecha_publicada, compra, venta, fuente) VALUES
            ('2026-11-13', '2026-11-13', 3.772, 3.781, 'PRUEBA');",
        modulos
    ))
    .await
    .expect("datos de prueba");
    Arc::new(TenantDb(Arc::new(db)))
}

fn cerca(a: f64, b: f64) -> bool {
    (a - b).abs() < 0.005
}

fn usuario(id: i64) -> Claims {
    let rol_id = if id == 1 { 1 } else { 2 };
    Claims { sub: id, username: format!("u{}", id), rol_id, nombre_completo: format!("Usuario {}", id), tienda_id: 1, exp: usize::MAX, tv: 0 }
}

async fn comprar(t: &Arc<TenantDb>, extra: serde_json::Value) -> Result<i64, String> {
    let mut cuerpo = json!({
        "proveedor_id": 7, "fecha_compra": "2026-11-14",
        "items": [{"producto_id": 1001, "cantidad": 10, "precio_compra": 10}],
        "tipo_pago": "TRANSFERENCIA", "usuario_id": 1
    });
    cuerpo.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    let pedido = serde_json::from_value(cuerpo).unwrap();
    proveedores::crear_compra(Extension(t.clone()), Extension(usuario(1)), Json(pedido))
        .await
        .map(|r| r.0.compra_id.unwrap())
        .map_err(|e| e.1)
}

#[tokio::test]
async fn compra_en_dolares_con_el_tipo_de_cambio_de_la_factura() {
    let t = base("compra", "DOLARES").await;

    // Factura en US$ del 13-nov: US$ 10 c/u con T.C. 3.781 = S/ 37.81 c/u.
    let id = comprar(&t, json!({"moneda": "USD", "fecha_comprobante": "2026-11-13", "descuento": 4}))
        .await
        .expect("compra en dólares");
    let d = proveedores::detalle_compra(Extension(t.clone()), Path(id)).await.expect("detalle").0;
    assert_eq!(d.moneda, "USD");
    assert_eq!(d.tipo_cambio, Some(3.781));
    assert_eq!(d.total_moneda, Some(96.0)); // 10 × 10 - 4
    assert_eq!(d.fecha_comprobante.as_deref(), Some("2026-11-13"));
    assert_eq!(d.items[0].precio_compra, 37.81);
    assert_eq!(d.items[0].precio_moneda, Some(10.0));

    // En soles: 378.10 - 15.12 de descuento (US$ 4 × 3.781).
    // Cada lectura en su propio bloque: una fila abierta deja la base
    // bloqueada para escribir (y la recepción no podría guardar).
    let (total, descuento) = {
        let conn = t.0.connect().unwrap();
        let mut f = conn.query("SELECT total, descuento FROM compras WHERE id = ?1", libsql::params![id]).await.unwrap();
        let fila = f.next().await.unwrap().unwrap();
        (fila.get::<f64>(0).unwrap(), fila.get::<f64>(1).unwrap())
    };
    assert!(cerca(total, 362.98), "{}", total);
    assert!(cerca(descuento, 15.12), "{}", descuento);

    let lista = proveedores::listar_compras(Extension(t.clone())).await.expect("lista").0;
    let en_lista = lista.iter().find(|c| c.id == id).unwrap();
    assert_eq!(en_lista.moneda, "USD");
    assert_eq!(en_lista.total_moneda, Some(96.0));

    // Al recibirla, el costo del producto queda en soles.
    let detalle_id = d.items[0].id;
    let recibir = serde_json::from_value(json!({
        "compra_id": id, "items": [{"detalle_id": detalle_id, "cantidad_recibida": 10, "cantidad_conforme": 10}]
    }))
    .unwrap();
    if let Err(e) = proveedores::recibir_mercaderia(Extension(t.clone()), Json(recibir)).await {
        panic!("no se pudo recibir: {:?}", e);
    }
    let (costo, stock) = {
        let conn = t.0.connect().unwrap();
        let mut f = conn.query("SELECT precio_compra, stock FROM productos WHERE id = 1001", ()).await.unwrap();
        let fila = f.next().await.unwrap().unwrap();
        (fila.get::<f64>(0).unwrap(), fila.get::<f64>(1).unwrap())
    };
    assert!(cerca(costo, 37.81), "{}", costo);
    assert!(cerca(stock, 10.0), "{}", stock);

    // Una compra en soles sigue igual que siempre.
    let soles = comprar(&t, json!({})).await.expect("compra en soles");
    let d = proveedores::detalle_compra(Extension(t.clone()), Path(soles)).await.unwrap().0;
    assert_eq!(d.moneda, "PEN");
    assert_eq!(d.items[0].precio_compra, 10.0);
    assert_eq!(d.items[0].precio_moneda, None);
}

#[tokio::test]
async fn tipo_de_cambio_escrito_y_reglas() {
    let t = base("reglas", "DOLARES").await;

    // El T.C. escrito en la factura manda (redondeado a 3 decimales).
    let id = comprar(&t, json!({"moneda": "usd", "fecha_comprobante": "2026-11-13", "tipo_cambio": 3.79049}))
        .await
        .expect("con T.C. escrito");
    let d = proveedores::detalle_compra(Extension(t.clone()), Path(id)).await.unwrap().0;
    assert_eq!(d.tipo_cambio, Some(3.79));
    assert_eq!(d.items[0].precio_compra, 37.9);

    // Un T.C. imposible (37.81 en vez de 3.781) no pasa.
    let e = comprar(&t, json!({"moneda": "USD", "fecha_comprobante": "2026-11-13", "tipo_cambio": 37.81})).await.unwrap_err();
    assert!(e.contains("no parece correcto"), "{}", e);
    // Sin fecha del comprobante, o con fecha futura, no.
    assert!(comprar(&t, json!({"moneda": "USD"})).await.unwrap_err().contains("fecha"));
    assert!(comprar(&t, json!({"moneda": "USD", "fecha_comprobante": "2099-01-01"})).await.unwrap_err().contains("posterior"));
    // La caja y el crédito del proveedor están en soles.
    let e = comprar(&t, json!({"moneda": "USD", "fecha_comprobante": "2026-11-13", "tipo_pago": "EFECTIVO_CAJA"})).await.unwrap_err();
    assert!(e.contains("caja"), "{}", e);
    let e = comprar(&t, json!({"moneda": "USD", "fecha_comprobante": "2026-11-13", "credito_aplicado": 10})).await.unwrap_err();
    assert!(e.contains("crédito"), "{}", e);
    assert!(comprar(&t, json!({"moneda": "EUR"})).await.unwrap_err().contains("Moneda"));

    // El T.C. guardado se consulta por fecha (sin salir a internet).
    let tc = dolares::obtener_tipo_cambio(
        Extension(t.clone()),
        Query(serde_json::from_value(json!({"fecha": "2026-11-13"})).unwrap()),
    )
    .await
    .expect("tipo de cambio")
    .0;
    assert_eq!(tc.venta, 3.781);
    assert_eq!(tc.compra, 3.772);
}

#[tokio::test]
async fn sin_el_modulo_y_configuracion() {
    let t = base("sin_modulo", "").await;
    let e = comprar(&t, json!({"moneda": "USD", "fecha_comprobante": "2026-11-13"})).await.unwrap_err();
    assert!(e.contains("Dólares"), "{}", e);
    // En soles, igual que siempre.
    assert!(comprar(&t, json!({"moneda": "PEN"})).await.is_ok());

    // Con el módulo: cada negocio elige sus opciones (solo el administrador).
    let t = base("config", "DOLARES").await;
    let c = dolares::obtener_configuracion(Extension(t.clone())).await.unwrap().0;
    assert!(!c.precio_fijo_usd && !c.caja_dolares && c.tc_cobro == "OFICIAL");
    let nueva = || -> dolares::ConfiguracionDolares {
        serde_json::from_value(json!({"precio_fijo_usd": true, "tc_cobro": "PROPIO", "tc_cobro_margen": 0.03, "caja_dolares": true}))
            .unwrap()
    };
    assert!(dolares::guardar_configuracion(Extension(t.clone()), Extension(usuario(2)), Json(nueva())).await.is_err());
    let c = dolares::guardar_configuracion(Extension(t.clone()), Extension(usuario(1)), Json(nueva())).await.unwrap().0;
    assert!(c.precio_fijo_usd && c.caja_dolares);
    assert_eq!(c.tc_cobro, "PROPIO");
    assert_eq!(c.tc_cobro_margen, 0.03);
}

async fn venta_en(t: &Arc<TenantDb>, moneda: &str, productos: serde_json::Value, total: f64) -> Result<minimarket_backend::models::venta::VentaResult, String> {
    let venta: minimarket_backend::models::venta::NuevaVenta = serde_json::from_value(json!({
        "productos": productos, "total": total, "metodo_pago": "EFECTIVO", "monto_recibido": total, "cambio": 0,
        "usuario_id": 1, "cliente_id": null, "moneda": moneda
    }))
    .unwrap();
    minimarket_backend::handlers::ventas::procesar_venta(Extension(t.clone()), Extension(usuario(1)), Json(venta))
        .await
        .map(|r| r.0)
        .map_err(|e| e.1)
}

#[tokio::test]
async fn venta_en_dolares_con_precio_convertido_y_precio_fijo() {
    let t = base("venta", "DOLARES").await;
    let hoy = minimarket_backend::logica::tiempo::hoy_lima();
    {
        let conn = t.0.connect().unwrap();
        conn.execute_batch(&format!(
            "INSERT INTO tipos_cambio (fecha, fecha_publicada, compra, venta, fuente) VALUES ('{hoy}', '{hoy}', 3.426, 3.433, 'PRUEBA');
             UPDATE configuracion_dolares SET precio_fijo_usd = 1, tc_cobro = 'PROPIO', tc_cobro_margen = 0.03;
             INSERT INTO productos (id, codigo, nombre, precio, precio_compra, stock, categoria_id, precio_usd) VALUES
                (1002, 'BAT-01', 'Batería importada', 75, 50, 10, 900, 20);
             UPDATE productos SET stock = 10 WHERE id = 1001;"
        ))
        .await
        .expect("datos de la venta");
    }
    minimarket_backend::handlers::cajas::abrir_caja(
        Extension(t.clone()),
        Extension(usuario(1)),
        Json(minimarket_backend::models::caja::AbrirCajaRequest { usuario_id: 1, numero_caja: None, monto_inicial: 0.0, observaciones: None }),
    )
    .await
    .map_err(|e| e.1)
    .expect("caja");

    // Filtro (S/ 60) convertido: 60 / 3.433 = US$ 17.48 c/u. Batería con
    // precio fijo US$ 20: en soles se cobra 20 × (3.433 + 0.03) = S/ 69.26.
    let productos = json!([
        {"id": 1001, "nombre": "Filtro de aceite", "precio": 60, "cantidad": 2, "descuentoMonto": 0},
        {"id": 1002, "nombre": "Batería importada", "precio": 69.26, "cantidad": 1, "descuentoMonto": 0}
    ]);
    let r = venta_en(&t, "USD", productos.clone(), 189.26).await.expect("venta en dólares");
    let m = r.moneda.expect("moneda de la venta");
    assert_eq!(m.moneda, "USD");
    assert_eq!(m.tipo_cambio, 3.433);
    assert_eq!(m.tipo_cambio_cobro, 3.463);
    assert_eq!(m.total_moneda, Some(54.96)); // 17.48 × 2 + 20

    // Reimprimir: los montos y las líneas en US$.
    let d = minimarket_backend::handlers::igv::obtener_desglose(Extension(t.clone()), Path(r.venta_id))
        .await
        .expect("desglose")
        .0;
    assert_eq!(d.moneda.as_deref(), Some("USD"));
    assert!(cerca(d.total, 54.96), "{}", d.total);
    let lineas = d.lineas_moneda.expect("líneas en US$");
    assert_eq!(lineas[0].precio_unitario, 17.48);
    assert!(cerca(lineas[0].total, 34.96));
    assert_eq!(lineas[1].precio_unitario, 20.0);
    assert!(cerca(d.op_gravadas + d.igv, 54.96));

    // La venta en soles queda igual (y el precio en dólares no vale en soles).
    let e = venta_en(&t, "PEN", productos, 189.26).await.unwrap_err();
    assert!(e.contains("cambió"), "{}", e);
    let r = venta_en(&t, "PEN", json!([{"id": 1001, "nombre": "Filtro", "precio": 60, "cantidad": 1, "descuentoMonto": 0}]), 60.0)
        .await
        .expect("venta en soles");
    assert!(r.moneda.is_none());
    let d = minimarket_backend::handlers::igv::obtener_desglose(Extension(t.clone()), Path(r.venta_id)).await.unwrap().0;
    assert!(d.moneda.is_none() && cerca(d.total, 60.0));
}

#[tokio::test]
async fn venta_en_dolares_sin_el_modulo() {
    let t = base("venta_sin", "").await;
    minimarket_backend::handlers::cajas::abrir_caja(
        Extension(t.clone()),
        Extension(usuario(1)),
        Json(minimarket_backend::models::caja::AbrirCajaRequest { usuario_id: 1, numero_caja: None, monto_inicial: 0.0, observaciones: None }),
    )
    .await
    .map_err(|e| e.1)
    .expect("caja");
    {
        let conn = t.0.connect().unwrap();
        conn.execute("UPDATE productos SET stock = 5 WHERE id = 1001", ()).await.unwrap();
    }
    let e = venta_en(&t, "USD", json!([{"id": 1001, "nombre": "Filtro", "precio": 60, "cantidad": 1, "descuentoMonto": 0}]), 60.0)
        .await
        .unwrap_err();
    assert!(e.contains("Dólares"), "{}", e);
}

#[tokio::test]
async fn cobro_en_efectivo_en_dolares_y_caja_en_dolares() {
    let t = base("caja", "DOLARES").await;
    let hoy = minimarket_backend::logica::tiempo::hoy_lima();
    {
        let conn = t.0.connect().unwrap();
        conn.execute_batch(&format!(
            "INSERT INTO tipos_cambio (fecha, fecha_publicada, compra, venta, fuente) VALUES ('{hoy}', '{hoy}', 3.426, 3.433, 'PRUEBA');
             UPDATE configuracion_dolares SET caja_dolares = 1;
             UPDATE productos SET stock = 10 WHERE id = 1001;"
        ))
        .await
        .expect("datos");
    }
    let caja = minimarket_backend::handlers::cajas::abrir_caja(
        Extension(t.clone()),
        Extension(usuario(1)),
        Json(minimarket_backend::models::caja::AbrirCajaRequest { usuario_id: 1, numero_caja: None, monto_inicial: 200.0, observaciones: None }),
    )
    .await
    .map_err(|e| e.1)
    .expect("caja")
    .0
    .caja_id
    .unwrap();

    let cobrar = |pago: serde_json::Value| {
        let t = t.clone();
        async move {
            let venta: minimarket_backend::models::venta::NuevaVenta = serde_json::from_value(json!({
                "productos": [{"id": 1001, "nombre": "Filtro", "precio": 60, "cantidad": 1, "descuentoMonto": 0}],
                "total": 60, "metodo_pago": "EFECTIVO", "monto_recibido": 60, "cambio": 0,
                "usuario_id": 1, "cliente_id": null, "moneda": "USD", "pago_dolares": pago
            }))
            .unwrap();
            minimarket_backend::handlers::ventas::procesar_venta(Extension(t), Extension(usuario(1)), Json(venta))
                .await
                .map(|r| r.0)
                .map_err(|e| e.1)
        }
    };

    // US$ 17.48 (60 / 3.433). Paga US$ 20, vuelto en dólares US$ 2.52.
    cobrar(json!({"recibido": 20, "vuelto_en": "USD"})).await.expect("pago en dólares");
    // Paga US$ 20, vuelto en soles: 2.52 × 3.433 = S/ 8.65.
    cobrar(json!({"recibido": 20, "vuelto_en": "PEN"})).await.expect("vuelto en soles");
    // No alcanza.
    assert!(cobrar(json!({"recibido": 10})).await.unwrap_err().contains("entregó"));

    let resumen = minimarket_backend::handlers::dolares::obtener_caja(
        Extension(t.clone()),
        Extension(usuario(1)),
        Query(serde_json::from_value(json!({})).unwrap()),
    )
    .await
    .expect("caja en dólares")
    .0;
    assert_eq!(resumen.ventas, 40.0);
    assert_eq!(resumen.vueltos, 2.52);
    assert_eq!(resumen.esperado, 37.48);

    // La caja en soles cuadra con lo que hay: 200 iniciales - 8.65 de vuelto.
    {
        let conn = t.0.connect().unwrap();
        let mut f = conn
            .query(
                "SELECT CAST(monto_inicial + ventas_efectivo + ingresos_total - retiros_total - gastos_total AS REAL) FROM cajas WHERE id = ?1",
                libsql::params![caja],
            )
            .await
            .unwrap();
        let esperado = f.next().await.unwrap().unwrap().get::<f64>(0).unwrap();
        assert!(cerca(esperado, 191.35), "{}", esperado);
    }

    // Al cerrar: lo contado y su diferencia.
    let r = minimarket_backend::handlers::dolares::guardar_caja(
        Extension(t.clone()),
        Extension(usuario(1)),
        Json(serde_json::from_value(json!({"contado": 37.0})).unwrap()),
    )
    .await
    .expect("contado")
    .0;
    assert_eq!(r.diferencia, Some(-0.48));
}
