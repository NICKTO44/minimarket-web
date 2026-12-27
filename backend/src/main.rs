use axum::{
    extract::DefaultBodyLimit,
    http::HeaderValue,
    routing::{get, post},
    Router,
};
use std::sync::Arc;
use tower_http::cors::{AllowOrigin, CorsLayer, Any};
use tower_http::services::ServeDir;
use libsql::Builder;

use minimarket_backend::{crypto, estado_impresion, handlers, middleware_auth, migraciones, rate_limit, tenants, AppState};

/// Fotos de productos (y sus miniaturas): el navegador las guarda 30 días y
/// no las vuelve a pedir cada vez que se abre el Catálogo o el punto de
/// venta. Al reemplazar una foto cambia su dirección (?v=), así que no se ve
/// la anterior. Solo las respuestas correctas: un 404 (miniatura que aún no
/// existe) no se guarda. Los logos (uploads/tienda) siguen como siempre.
async fn cache_de_fotos(req: axum::extract::Request, next: axum::middleware::Next) -> axum::response::Response {
    let de_productos = req.uri().path().starts_with("/uploads/productos/");
    let mut res = next.run(req).await;
    if de_productos && res.status().is_success() {
        res.headers_mut().insert(
            axum::http::header::CACHE_CONTROL,
            axum::http::HeaderValue::from_static("public, max-age=2592000"),
        );
    }
    res
}

async fn health() -> &'static str {
    "minimarket-backend OK"
}

#[tokio::main]
async fn main() {
    dotenvy::dotenv().ok();

    let db_url = std::env::var("TURSO_DATABASE_URL").expect("Falta TURSO_DATABASE_URL en .env");
    let db_token = std::env::var("TURSO_AUTH_TOKEN").expect("Falta TURSO_AUTH_TOKEN en .env");
    let jwt_secret = std::env::var("JWT_SECRET").expect("Falta JWT_SECRET en .env (agrega una clave larga y aleatoria)");
    std::env::var("AGENTE_IMPRESION_TOKEN").expect("Falta AGENTE_IMPRESION_TOKEN en .env (token para el agente de impresión)");

    let central_db_url = std::env::var("CENTRAL_DATABASE_URL").expect("Falta CENTRAL_DATABASE_URL en .env");
    let central_db_token = std::env::var("CENTRAL_AUTH_TOKEN").expect("Falta CENTRAL_AUTH_TOKEN en .env");
    let clave_cifrado = crypto::cargar_clave_desde_env();

    std::fs::create_dir_all("uploads/productos").ok();

    let db = Builder::new_remote(db_url, db_token)
        .build()
        .await
        .expect("No se pudo conectar a Turso");

    let conn = db.connect().expect("No se pudo abrir conexión");
    conn.query("SELECT 1", ())
        .await
        .expect("La conexión a Turso no respondió");
    println!("Conectado a Turso correctamente");

    let central_db = Builder::new_remote(central_db_url, central_db_token)
        .build()
        .await
        .expect("No se pudo conectar a la base central");

    let conn_central = central_db.connect().expect("No se pudo abrir conexión a la base central");
    conn_central
        .query("SELECT 1", ())
        .await
        .expect("La base central no respondió");
    println!("Conectado a la base central correctamente");

    // Dirección propia de cada negocio (monspeet.pages.dev/verane): crea la
    // columna si falta y da dirección a quien no tenga. Si falla, el sistema
    // sigue igual (solo sin direcciones nuevas) y se avisa en el registro.
    match handlers::direcciones::preparar_central(&conn_central).await {
        Ok(0) => {}
        Ok(n) => println!("🔗 Direcciones asignadas a {} negocio(s).", n),
        Err(e) => eprintln!("⚠️  No se pudieron preparar las direcciones de los negocios: {}", e),
    }
    // Tipo de cada negocio (CLIENTE o DEMO) para el panel: crea la columna si falta.
    if let Err(e) = handlers::panel::preparar_tipos(&conn_central).await {
        eprintln!("⚠️  No se pudo preparar el tipo de los negocios (cliente/demo): {}", e);
    }
    // Plan de cada negocio (Básico, Comercial o Pro): crea la columna si falta.
    if let Err(e) = handlers::panel::preparar_planes(&conn_central).await {
        eprintln!("⚠️  No se pudo preparar el plan de los negocios: {}", e);
    }
    // WhatsApp del dueño y recordatorio de vencimiento: crea las columnas si faltan.
    if let Err(e) = handlers::panel::preparar_contactos(&conn_central).await {
        eprintln!("⚠️  No se pudieron preparar los contactos de los negocios: {}", e);
    }
    // Comprobantes extra de ciclos cerrados (pendientes de cobro): crea la tabla si falta.
    if let Err(e) = minimarket_backend::logica::cargos_extra::preparar(&conn_central).await {
        eprintln!("⚠️  No se pudo preparar la tabla de comprobantes extra: {}", e);
    }

    let state = Arc::new(AppState {
        db,
        tiendas: tenants::RegistroTiendas::nuevo(central_db, clave_cifrado),
        estado_impresion: estado_impresion::EstadoImpresion::nuevo(),
        limitador_login: rate_limit::LimitadorIntentos::estricto(),
        limitador_verificar: rate_limit::LimitadorIntentos::laxo(),
        limitador_registro: rate_limit::LimitadorRegistro::nuevo(),
        jwt_secret,
    });

    // Miniaturas de las fotos de producto subidas antes de que existieran
    // (las usa el Catálogo). En segundo plano y de a una; si ya están, no
    // hace nada.
    tokio::spawn(async {
        let creadas = handlers::imagenes::crear_miniaturas_faltantes(std::path::Path::new("uploads/productos")).await;
        if creadas > 0 {
            println!("🖼️  {} miniatura(s) de productos creadas", creadas);
        }
    });

    // Migraciones automáticas para TODOS los negocios ya existentes --
    // corre en segundo plano, sin bloquear el arranque del servidor ni
    // el chequeo de salud de deploy.sh. Cada vez que el contenedor se
    // reconstruye (cada deploy), cualquier negocio que ya exista queda
    // al día solo con las migraciones nuevas que haya en migraciones/
    // -- ya no hace falta correr ./migrar a mano, ni para negocios
    // viejos ni para los que se registren después (esos ya quedan al
    // día en el momento de crearse, en registro.rs).
    {
        let state_migraciones = state.clone();
        tokio::spawn(async move {
            println!("🔄 Aplicando migraciones pendientes a los negocios existentes...");
            match state_migraciones.tiendas.listar_todas().await {
                Ok(tiendas) => {
                    let mut ok = 0;
                    let mut fallos = 0;
                    for tienda in &tiendas {
                        match migraciones::aplicar_migraciones_a_tienda(tienda, std::path::Path::new("migraciones")).await {
                            Ok(aplicadas) if aplicadas.is_empty() => ok += 1,
                            Ok(aplicadas) => {
                                println!(
                                    "  ✅ {} ({}) — {} migración(es) nueva(s): {}",
                                    tienda.nombre_negocio,
                                    tienda.identificador,
                                    aplicadas.len(),
                                    aplicadas.join(", ")
                                );
                                ok += 1;
                            }
                            Err(e) => {
                                eprintln!("  ❌ {} ({}) — FALLÓ: {}", tienda.nombre_negocio, tienda.identificador, e);
                                fallos += 1;
                            }
                        }
                    }
                    println!("🔄 Migraciones automáticas: {} al día, {} con error(es).", ok, fallos);

                    // Revisión (solo lectura): ventas que quedaron sin
                    // productos por un corte a mitad de una venta. No toca
                    // nada; solo avisa en el registro para decidir qué hacer.
                    let mut incompletas = 0;
                    for tienda in &tiendas {
                        if let Ok(ventas) = migraciones::ventas_sin_productos(tienda).await {
                            for (folio, fecha, total) in &ventas {
                                println!(
                                    "  ⚠️  {} ({}) — venta sin productos: {} · {} · S/ {:.2}",
                                    tienda.nombre_negocio, tienda.identificador, folio, fecha, total
                                );
                            }
                            incompletas += ventas.len();
                        }
                    }
                    println!("🔎 Ventas sin productos (cortadas a mitad): {}.", incompletas);

                    // Índice central de usuarios: registra a los cajeros que
                    // se crearon antes de que crear_usuario los agregara
                    // (sin esto no pueden iniciar sesión en un dispositivo
                    // nuevo). Solo agrega filas, nunca borra ni modifica.
                    for tienda in &tiendas {
                        match state_migraciones.tiendas.sincronizar_indice_usuarios(tienda).await {
                            Ok((agregados, conflictos)) => {
                                if agregados > 0 {
                                    println!("  👤 {} ({}) — {} usuario(s) agregado(s) al índice de login", tienda.nombre_negocio, tienda.identificador, agregados);
                                }
                                for nombre in conflictos {
                                    eprintln!(
                                        "  ⚠️  {} ({}) — el usuario '{}' ya lo usa otro negocio; no podrá entrar desde un dispositivo nuevo hasta que se le cambie el nombre",
                                        tienda.nombre_negocio, tienda.identificador, nombre
                                    );
                                }
                            }
                            Err(e) => eprintln!("  ❌ {} ({}) — no se pudo sincronizar el índice de usuarios: {}", tienda.nombre_negocio, tienda.identificador, e),
                        }
                    }
                }
                Err(e) => eprintln!("⚠️  No se pudo listar los negocios para aplicar migraciones automáticas: {}", e),
            }
        });
    }

    // Reintento automático de lo que quedó pendiente con SUNAT (solo con
    // SUNAT_REINTENTOS=1 y LYCET_URL en el .env; ver handlers/envios_sunat.rs).
    handlers::envios_sunat::iniciar_tarea(state.clone());

    // Dominios desde los que se puede usar la API. Los de siempre más los
    // que se agreguen en el .env, separados por coma (para tener el frontend
    // en otro lugar sin dejar de aceptar el actual), por ejemplo:
    //   FRONTEND_ORIGENES=https://monspeet.pages.dev,https://app.monspeet.com
    let mut origenes = vec![
        HeaderValue::from_static("https://frontend-sigma-three-23.vercel.app"),
        HeaderValue::from_static("http://localhost:5173"),
    ];
    for origen in std::env::var("FRONTEND_ORIGENES").unwrap_or_default().split(',') {
        let origen = origen.trim().trim_end_matches('/');
        if origen.starts_with("https://") {
            match HeaderValue::from_str(origen) {
                Ok(valor) => origenes.push(valor),
                Err(_) => eprintln!("⚠️  FRONTEND_ORIGENES: '{}' no es un dominio válido, se ignora.", origen),
            }
        } else if !origen.is_empty() {
            eprintln!("⚠️  FRONTEND_ORIGENES: '{}' debe empezar con https://, se ignora.", origen);
        }
    }
    let origenes_permitidos = AllowOrigin::list(origenes);

    let cors = CorsLayer::new()
        .allow_origin(origenes_permitidos)
        .allow_methods(Any)
        .allow_headers(Any);

    let rutas_sensibles = Router::new()
        .route("/login", post(handlers::auth::login))
        .route("/login/identificar", post(handlers::auth::identificar_usuario))
        .route("/panel/login", post(handlers::panel::login))
        .route_layer(axum::middleware::from_fn_with_state(state.clone(), rate_limit::limitar_login));

    // Registro de negocios: tope por IP y por día (cada registro crea una
    // base en Turso). El de login no servía aquí: el registro nunca da 401.
    let rutas_registro = Router::new()
        .route("/registro", post(handlers::registro::registrar_negocio))
        .route_layer(axum::middleware::from_fn_with_state(state.clone(), rate_limit::limitar_registro));

    let rutas_verificacion = Router::new()
        .route("/registro/verificar-usuario", get(handlers::registro::verificar_usuario))
        .route_layer(axum::middleware::from_fn_with_state(state.clone(), rate_limit::limitar_verificar));

    // Tarjeta del RUC en el formulario de registro (consulta a Factiliza).
    let rutas_consulta_ruc = Router::new()
        .route("/registro/consultar-ruc", get(handlers::registro::consultar_ruc))
        .route_layer(axum::middleware::from_fn(rate_limit::limitar_consulta_ruc));

    let rutas_autenticacion =
        rutas_sensibles.merge(rutas_registro).merge(rutas_verificacion).merge(rutas_consulta_ruc);

    let rutas_publicas = Router::new()
        .route("/", get(health))
        .route("/agente-impresion/ws", get(handlers::agente_impresion::agente_websocket))
        .route("/publico/comprobante/:identificador/:id", get(handlers::publico::ver_comprobante_publico))
        .route("/publico/negocio/:direccion", get(handlers::direcciones::negocio_publico))
        // El sistema como app instalable, con el nombre y logo de cada negocio.
        .route("/publico/app/:direccion/manifest", get(handlers::app_instalable::manifiesto))
        .route("/publico/app/:direccion/icono/:tam", get(handlers::app_instalable::icono))
        // App Monspeet (avisos de Yape y Plin): el celular entra con su clave,
        // no con usuario (handlers/avisos_pago.rs).
        .route("/dispositivo/yo", get(handlers::avisos_pago::yo))
        .route("/dispositivo/pagos", post(handlers::avisos_pago::recibir))
        .route("/dispositivo/pagos/esperar", get(handlers::avisos_pago::esperar))
        .route("/dispositivo/pagos/hoy", get(handlers::avisos_pago::hoy_dispositivo))
        .merge(Router::new().nest_service("/uploads", ServeDir::new("uploads")).layer(axum::middleware::from_fn(cache_de_fotos)))
        .merge(rutas_autenticacion);

    let rutas_protegidas = Router::new()
        .route("/productos", get(handlers::productos::listar_productos))
        .route("/productos", post(handlers::productos::agregar_producto))
        .route("/productos/stock-bajo", get(handlers::productos::productos_stock_bajo))
        // Tras una venta: solo los productos vendidos (menos lecturas en Turso).
        .route("/productos/actualizados", get(handlers::productos::productos_actualizados))
        // Presentaciones (rollo, caja...) y precio por mayor (handlers/presentaciones.rs).
        .route("/productos/opciones-venta", get(handlers::presentaciones::todas))
        .route("/productos/presentaciones/importar", post(handlers::presentaciones::importar))
        .route("/medicamentos/fichas", get(handlers::medicamentos::todas))
        .route("/recetas", get(handlers::recetas::libro))
        // Lubricentro / Repuestos (handlers/repuestos.rs).
        .route("/repuestos/fichas", get(handlers::repuestos::todas))
        .route("/repuestos/compatibilidades", get(handlers::compatibilidad::todas))
        // Librería: ficha del libro y ventas por editorial (handlers/libros.rs).
        .route("/libros/fichas", get(handlers::libros::todas))
        .route("/libros/ventas-por-editorial", get(handlers::libros::ventas_por_editorial))
        .route(
            "/productos/:id/libro",
            axum::routing::put(handlers::libros::guardar).delete(handlers::libros::quitar),
        )
        // Equivalentes elegidos por el dueño (handlers/equivalentes.rs).
        .route("/equivalentes", get(handlers::equivalentes::todos))
        .route("/productos/:id/equivalentes", axum::routing::put(handlers::equivalentes::guardar))
        // Módulo "3 precios de venta" (handlers/precios_venta.rs).
        .route("/precios-venta", get(handlers::precios_venta::todos))
        .route("/productos/:id/precios-venta", axum::routing::put(handlers::precios_venta::guardar))
        .route("/productos/:id/compatibilidad", axum::routing::put(handlers::compatibilidad::guardar))
        .route("/vehiculos", get(handlers::vehiculos::listar).post(handlers::vehiculos::crear))
        .route("/vehiculos/recordatorios", get(handlers::vehiculos::recordatorios))
        .route("/vehiculos/placa/:placa", get(handlers::vehiculos::por_placa))
        .route("/vehiculos/:id", axum::routing::put(handlers::vehiculos::actualizar))
        .route("/vehiculos/:id/historial", get(handlers::vehiculos::historial))
        .route("/ordenes", get(handlers::ordenes::listar).post(handlers::ordenes::crear))
        .route("/ordenes/comisiones", get(handlers::ordenes::comisiones))
        .route("/ordenes/:id", get(handlers::ordenes::obtener).put(handlers::ordenes::actualizar))
        .route("/ordenes/:id/items", axum::routing::put(handlers::ordenes::guardar_items))
        .route("/ordenes/:id/estado", post(handlers::ordenes::cambiar_estado))
        .route("/mecanicos", get(handlers::ordenes::mecanicos).post(handlers::ordenes::crear_mecanico))
        .route("/mecanicos/:id", axum::routing::put(handlers::ordenes::actualizar_mecanico))
        // Producción del día, mermas y recetas de producción (módulos PRODUCCION e INSUMOS).
        .route("/produccion", get(handlers::produccion::listar_produccion).post(handlers::produccion::registrar_produccion))
        .route("/produccion/resumen", get(handlers::produccion::resumen))
        .route("/produccion/:id/anular", post(handlers::produccion::anular_produccion))
        .route("/mermas", get(handlers::produccion::listar_mermas).post(handlers::produccion::registrar_merma))
        .route("/mermas/:id/anular", post(handlers::produccion::anular_merma))
        .route("/formulas", get(handlers::produccion::formulas))
        .route(
            "/formulas/:producto_id",
            get(handlers::produccion::formula).put(handlers::produccion::guardar_formula).delete(handlers::produccion::borrar_formula),
        )
        // Pastelería: pedidos por encargo (módulo ENCARGOS).
        .route("/encargos", get(handlers::encargos::listar).post(handlers::encargos::crear))
        .route("/encargos/:id", get(handlers::encargos::obtener).put(handlers::encargos::actualizar))
        .route("/encargos/:id/estado", post(handlers::encargos::cambiar_estado))
        // Tecnología: órdenes de reparación (módulo REPARACIONES; son encargos por dentro).
        .route("/reparaciones", get(handlers::reparaciones::listar).post(handlers::reparaciones::crear))
        .route("/reparaciones/garantia", get(handlers::reparaciones::garantia))
        .route("/reparaciones/tecnicos", get(handlers::reparaciones::tecnicos))
        .route("/reparaciones/:id", get(handlers::reparaciones::obtener).put(handlers::reparaciones::actualizar))
        .route("/reparaciones/:id/etapa", post(handlers::reparaciones::cambiar_etapa))
        .route("/reparaciones/:id/devolver", post(handlers::reparaciones::devolver))
        .route("/encargos/:id/adelantos", post(handlers::encargos::agregar_adelanto))
        .route("/encargos/:id/cancelar", post(handlers::encargos::cancelar))
        .route(
            "/encargos/:id/foto",
            post(handlers::encargos::subir_foto)
                .delete(handlers::encargos::quitar_foto)
                .layer(DefaultBodyLimit::max(12 * 1024 * 1024)),
        )
        .route("/paquetes", get(handlers::paquetes::listar).post(handlers::paquetes::crear))
        .route(
            "/paquetes/:id",
            axum::routing::put(handlers::paquetes::actualizar).delete(handlers::paquetes::quitar),
        )
        .route(
            "/productos/:id/repuesto",
            axum::routing::put(handlers::repuestos::guardar).delete(handlers::repuestos::quitar),
        )
        .route(
            "/productos/:id/ficha",
            axum::routing::put(handlers::medicamentos::guardar).delete(handlers::medicamentos::quitar),
        )
        .route(
            "/productos/:id/presentaciones",
            get(handlers::presentaciones::del_producto).put(handlers::presentaciones::guardar),
        )
        // Importar desde Excel/CSV: hasta 5,000 filas en una sola petición.
        .route(
            "/productos/importar",
            post(handlers::importacion::importar_productos).layer(DefaultBodyLimit::max(6 * 1024 * 1024)),
        )
        .route("/productos/desactivados", get(handlers::productos::listar_productos_desactivados))
        .route("/productos/:id", axum::routing::put(handlers::productos::actualizar_producto))
        .route("/productos/:id", axum::routing::delete(handlers::productos::eliminar_producto))
        .route("/productos/:id/desactivar", post(handlers::productos::desactivar_producto))
        .route("/productos/:id/reactivar", post(handlers::productos::reactivar_producto))
        // Axum corta por defecto en 2 MB y una foto de celular pesa más: el
        // handler ya valida su propio máximo (10 MB imagen, 5 MB logo).
        .route(
            "/productos/:id/imagen",
            post(handlers::imagenes::subir_imagen_producto).layer(DefaultBodyLimit::max(12 * 1024 * 1024)),
        )
        // Foto 2 del producto, solo con el módulo Catálogo (handlers/imagenes.rs).
        .route("/productos/fotos-extra", get(handlers::imagenes::listar_fotos_extra))
        .route(
            "/productos/:id/foto-2",
            post(handlers::imagenes::subir_foto_2)
                .delete(handlers::imagenes::quitar_foto_2)
                .layer(DefaultBodyLimit::max(12 * 1024 * 1024)),
        )
        .route("/categorias", get(handlers::productos::obtener_categorias))
        .route("/categorias", post(handlers::productos::crear_categoria))
        .route("/categorias/:id/igv", axum::routing::put(handlers::igv::cambiar_igv_categoria))
        .route("/igv/venta/:id", get(handlers::igv::obtener_desglose))
        .route("/productos/:id/igv", axum::routing::put(handlers::igv::cambiar_igv_producto))
        .route("/clientes", get(handlers::clientes::buscar_clientes))
        .route("/documentos/consultar", get(handlers::documentos::consultar_documento))
        .route("/clientes", post(handlers::clientes::crear_cliente))
        .route("/clientes/todos", get(handlers::clientes::listar_clientes))
        .route("/clientes/:id", axum::routing::put(handlers::clientes::actualizar_cliente))
        .route("/clientes/:id/desactivar", post(handlers::clientes::desactivar_cliente))
        .route("/clientes/desactivados", get(handlers::clientes::listar_clientes_desactivados))
        .route("/clientes/:id/reactivar", post(handlers::clientes::reactivar_cliente))
        .route("/ventas", post(handlers::ventas::procesar_venta))
        // Módulo VENTA_SIN_CONEXION: lo que se hizo sin internet, al volver la conexión.
        .route("/sin-conexion/operaciones", post(handlers::sin_conexion::subir_operacion))
        .route("/ventas/:identificador", get(handlers::devoluciones::buscar_venta_para_devolucion))
        .route("/devoluciones", post(handlers::devoluciones::procesar_devolucion))
        .route("/lotes", post(handlers::lotes::agregar_lote))
        .route("/productos/:id/lotes", get(handlers::lotes::obtener_lotes_de_producto))
        .route("/lotes/por-vencer", get(handlers::lotes::lotes_por_vencer))
        .route("/lotes/vigentes", get(handlers::lotes::lotes_vigentes))
        .route("/lotes/mermas", get(handlers::lotes::reporte_mermas))
        .route("/lotes/:id/ventas", get(handlers::lotes::ventas_de_lote))
        .route("/lotes/:id/descartar", post(handlers::lotes::descartar_lote))
        .route("/cajas/abrir", post(handlers::cajas::abrir_caja))
        .route("/cajas/cerrar", post(handlers::cajas::cerrar_caja))
        .route("/cajas/movimiento", post(handlers::cajas::registrar_movimiento))
        .route("/cajas/abierta", get(handlers::cajas::obtener_caja_abierta))
        // Módulo VARIAS_CAJAS: el administrador ve todas las cajas abiertas.
        .route("/cajas/abiertas", get(handlers::cajas::listar_cajas_abiertas))
        .route("/cajas/movimientos", get(handlers::cajas::movimientos_caja_abierta))
        .route("/cajas/:id/detalle", get(handlers::cajas::detalle_caja))
        // Gastos del negocio (alquiler, luz, sueldos...); ver handlers/gastos.rs.
        .route("/gastos", get(handlers::gastos::listar).post(handlers::gastos::registrar))
        .route("/gastos/:id/anular", post(handlers::gastos::anular))
        .route("/gastos/categorias", get(handlers::gastos::listar_categorias).post(handlers::gastos::crear_categoria))
        .route("/gastos/categorias/:id", axum::routing::put(handlers::gastos::actualizar_categoria))
        .route("/cajas", get(handlers::cajas::listar_cajas))
        .route("/proveedores", get(handlers::proveedores::obtener_proveedores))
        .route("/proveedores", post(handlers::proveedores::agregar_proveedor))
        .route("/compras", post(handlers::proveedores::crear_compra))
        .route("/compras", get(handlers::proveedores::listar_compras))
        .route("/compras/:id", get(handlers::proveedores::detalle_compra))
        .route("/compras/recibir", post(handlers::proveedores::recibir_mercaderia))
        // Ingreso rápido de productos: compra ya recibida, sin elegir proveedor.
        .route("/compras/rapida", post(handlers::compra_rapida::ingreso_rapido))
        .route("/compras/peso", post(handlers::compra_peso::registrar))
        .route(
            "/compras/excel/proveedor/:id",
            get(handlers::compra_excel::obtener).post(handlers::compra_excel::aprender),
        )
        // Ajustes y Kárdex (módulo AJUSTES_KARDEX).
        .route("/kardex/:producto_id", get(handlers::kardex::ver))
        .route("/inventario/ajustes", post(handlers::kardex::ajustar))
        .route("/devoluciones-proveedor", post(handlers::devoluciones_proveedor::registrar_devolucion))
        .route("/devoluciones-proveedor", get(handlers::devoluciones_proveedor::listar_devoluciones))
        .route("/devoluciones-proveedor/:id/resolver", post(handlers::devoluciones_proveedor::resolver_devolucion))
        .route(
            "/devoluciones-proveedor/:id/nota-credito",
            axum::routing::put(handlers::devoluciones_proveedor::anotar_nota_credito),
        )
        .route("/reportes/ventas", get(handlers::reportes::ventas_por_rango))
        .route("/reportes/productos-vendidos", get(handlers::reportes::productos_mas_vendidos))
        .route("/reportes/mas-vendidos-por-categoria", get(handlers::reportes::mas_vendidos_por_categoria))
        .route("/reportes/estadisticas", get(handlers::reportes::estadisticas_completas))
        .route("/reportes/compras", get(handlers::reportes::compras_por_rango))
        .route("/reportes/comprobantes-sunat", get(handlers::reportes::comprobantes_sunat))
        .route("/reportes/ganancias", get(handlers::ganancias::reporte))
        .route("/reportes/ganancias/periodo", get(handlers::ganancias::periodo))
        .route("/ganancias/costos", get(handlers::ganancias::costos))
        .route("/ganancias/inventario", get(handlers::ganancias::inventario))
        // Restaurante: margen por plato (módulo COSTEO).
        .route("/costeo/config", get(handlers::costeo::obtener_config).put(handlers::costeo::guardar_config))
        .route("/costeo/carta", get(handlers::costeo::carta))
        .route("/costeo/insumos", get(handlers::costeo::insumos).post(handlers::costeo::crear_insumo))
        .route("/costeo/insumos/:id", axum::routing::put(handlers::costeo::actualizar_insumo).delete(handlers::costeo::borrar_insumo))
        .route("/costeo/platos/:producto_id", get(handlers::costeo::plato).put(handlers::costeo::guardar_plato))
        .route("/costeo/reporte", get(handlers::costeo::reporte))
        .route("/comprobantes", post(handlers::facturacion::emitir_comprobante_con_enlace))
        // Boleta o factura de una venta que se cobró como nota de venta.
        .route("/comprobantes/desde-nota", post(handlers::desde_nota::emitir))
        .route("/comprobantes", get(handlers::comprobantes::listar_comprobantes))
        .route("/comprobantes/:id/pdf", get(handlers::comprobantes::descargar_pdf))
        .route("/comprobantes/:id/xml", get(handlers::comprobantes::descargar_xml))
        .route("/comprobantes/:id/cdr", get(handlers::comprobantes::descargar_cdr))
        .route("/comprobantes/:id/documento", get(handlers::comprobantes::documento_enviado))
        // Emisión directa: reenviar un pendiente y avisos de plazos de SUNAT.
        .route("/comprobantes/:id/reenviar", post(handlers::envios_sunat::reenviar))
        .route("/sunat/avisos", get(handlers::envios_sunat::avisos))
        // Notas de crédito (emisión directa); ver handlers/notas_credito.rs.
        .route(
            "/comprobantes/:id/nota-credito",
            get(handlers::notas_credito::preparar).post(handlers::notas_credito::emitir),
        )
        .route("/notas-credito/:id/reenviar", post(handlers::notas_credito::reenviar))
        // Anulación (baja de facturas, resumen diario de boletas); ver handlers/anulaciones.rs.
        .route("/comprobantes/:id/anulacion", get(handlers::anulaciones::preparar))
        .route("/comprobantes/:id/anular", post(handlers::anulaciones::anular))
        .route("/comprobantes/:id/anulacion/consultar", post(handlers::anulaciones::consultar))
        .route("/notas-credito/:id/documento", get(handlers::notas_credito::documento))
        .route("/notas-credito/:id/xml", get(handlers::notas_credito::descargar_xml))
        .route("/notas-credito/:id/cdr", get(handlers::notas_credito::descargar_cdr))
        .route("/impresora/imprimir", post(handlers::impresora::imprimir_boleta))
        .route("/configuracion", get(handlers::configuracion::obtener_configuracion))
        .route("/configuracion", axum::routing::put(handlers::configuracion::actualizar_configuracion))
        .route("/configuracion/datos-negocio", axum::routing::put(handlers::configuracion::guardar_datos_negocio))
        .route("/configuracion/margen-ticket", axum::routing::put(handlers::configuracion::guardar_margen_ticket))
        .route(
            "/configuracion/pagos",
            get(handlers::configuracion::obtener_numero_pagos).put(handlers::configuracion::guardar_numero_pagos),
        )
        .route(
            "/configuracion/orden-productos",
            get(handlers::configuracion::obtener_orden_productos).put(handlers::configuracion::guardar_orden_productos),
        )
        .route(
            "/configuracion/logo",
            post(handlers::imagenes::subir_logo_tienda).layer(DefaultBodyLimit::max(6 * 1024 * 1024)),
        )
        .route("/usuarios", get(handlers::configuracion::listar_usuarios))
        .route("/usuarios", post(handlers::configuracion::crear_usuario))
        .route("/usuarios/:id/desactivar", post(handlers::configuracion::desactivar_usuario))
        .route("/usuarios/:id/reactivar", post(handlers::configuracion::reactivar_usuario))
        .route("/usuarios/:id/nombre", axum::routing::put(handlers::configuracion::cambiar_nombre_usuario))
        .route("/usuarios/:id/clave", post(handlers::cuenta::restablecer_clave_usuario))
        .route("/usuarios/:id/pantallas", axum::routing::put(handlers::configuracion::guardar_pantallas))
        .route("/mi-cuenta/clave", axum::routing::put(handlers::cuenta::cambiar_mi_clave))
        .route("/mi-cuenta/cerrar-sesiones", post(handlers::cuenta::cerrar_otras_sesiones))
        .route("/mi-cuenta/pantallas", get(handlers::configuracion::mis_pantallas))
        .route("/configuracion/modo-negocio", axum::routing::put(handlers::mesas::cambiar_modo_negocio))
        .route("/roles", get(handlers::mesas::listar_roles))
        // Módulo Cafetería / Restaurante (responde 403 si el negocio no lo activó)
        .route("/mesas", get(handlers::mesas::listar_mesas))
        .route("/mesas", post(handlers::mesas::crear_mesa))
        .route("/mesas/:id", axum::routing::put(handlers::mesas::actualizar_mesa))
        .route("/mesas/:id/desactivar", post(handlers::mesas::desactivar_mesa))
        .route("/pedidos", post(handlers::mesas::abrir_pedido))
        .route("/pedidos/abiertos", get(handlers::mesas::listar_pedidos_abiertos))
        .route("/pedidos/:id", get(handlers::mesas::obtener_pedido))
        .route("/pedidos/:id/items", post(handlers::mesas::agregar_items))
        .route("/pedidos/:id/items/:item_id", axum::routing::put(handlers::mesas::cambiar_cantidad_item))
        .route("/pedidos/:id/items/:item_id/quitar", post(handlers::mesas::quitar_item))
        .route("/pedidos/:id/enviar", post(handlers::mesas::enviar_a_preparar))
        .route("/pedidos/:id/mover", post(handlers::mesas::mover_pedido))
        .route("/pedidos/:id/anular", post(handlers::mesas::anular_pedido))
        .route("/pedidos/:id/descartar-vacio", post(handlers::mesas::descartar_vacio))
        // Dark kitchen: pedidos por WhatsApp / delivery (módulo DELIVERY, encima de los pedidos).
        .route("/delivery", get(handlers::delivery::tablero))
        .route("/delivery", post(handlers::delivery::crear))
        .route("/delivery/resumen", get(handlers::delivery::resumen))
        .route("/delivery/:id", axum::routing::put(handlers::delivery::actualizar))
        .route("/delivery/:id/listo", post(handlers::delivery::listo))
        .route("/delivery/:id/despachar", post(handlers::delivery::despachar))
        .route("/delivery/:id/volver", post(handlers::delivery::volver))
        .route("/delivery/:id/entregar", post(handlers::delivery::entregar))
        .route("/delivery/:id/asignar", post(handlers::delivery::asignar))
        .route("/delivery/rendir", post(handlers::delivery::rendir))
        .route("/reparto", get(handlers::delivery::mis_entregas))
        .route("/reparto/:id/salir", post(handlers::delivery::reparto_salir))
        .route("/reparto/:id/entregar", post(handlers::delivery::reparto_entregar))
        .route("/preparacion", get(handlers::mesas::listar_preparacion))
        .route("/preparacion/comandas", get(handlers::mesas::estado_comandas))
        .route("/preparacion/comandas/tomar", post(handlers::mesas::tomar_comandas))
        .route("/preparacion/listo", post(handlers::mesas::marcar_listo))
        .route("/preparacion/entregado", post(handlers::mesas::marcar_entregado))
        .route("/modificadores", get(handlers::mesas::listar_modificadores))
        .route("/modificadores", post(handlers::mesas::crear_grupo_modificador))
        .route("/modificadores/:id", axum::routing::put(handlers::mesas::actualizar_grupo_modificador))
        .route("/modificadores/:id/desactivar", post(handlers::mesas::desactivar_grupo_modificador))
        .route("/negocio", get(handlers::rubros::obtener_negocio))
        .route("/configuracion/negocio", axum::routing::put(handlers::rubros::guardar_negocio_segun_plan))
        .route("/detraccion", get(handlers::detraccion::obtener_detraccion))
        .route("/cotizaciones", get(handlers::cotizaciones::listar).post(handlers::cotizaciones::crear))
        .route("/cotizaciones/:id", get(handlers::cotizaciones::obtener))
        .route("/cotizaciones/:id/anular", post(handlers::cotizaciones::anular))
        .route("/creditos", get(handlers::creditos::listar))
        .route("/creditos/cliente/:id", get(handlers::creditos::deuda_cliente))
        .route("/creditos/cliente/:id/pagar", post(handlers::creditos::pagar_cliente))
        .route("/creditos/estado-cuenta/:id", get(handlers::creditos::estado_cuenta))
        .route("/creditos/:id", get(handlers::creditos::obtener))
        .route("/creditos/:id/abonos", post(handlers::creditos::abonar))
        .route("/guias", get(handlers::guias::listar).post(handlers::guias::crear))
        .route("/guias/config", get(handlers::guias::obtener_config))
        .route("/guias/venta/:folio", get(handlers::guias::venta_para_guia))
        .route("/guias/:id", get(handlers::guias::detalle))
        .route("/guias/:id/consultar", post(handlers::guias::consultar))
        .route("/guias/:id/xml", get(handlers::guias_directas::descargar_xml))
        .route("/guias/:id/cdr", get(handlers::guias_directas::descargar_cdr))
        .route("/configuracion/guias", axum::routing::put(handlers::guias::guardar_config))
        .route("/configuracion/detraccion", axum::routing::put(handlers::detraccion::guardar_detraccion))
        // Cargos rápidos (vaso, bolsa, servicio de madrugada): módulo CARGOS_RAPIDOS.
        .route("/cargos-rapidos", get(handlers::cargos_rapidos::listar))
        .route("/configuracion/cargos-rapidos", axum::routing::put(handlers::cargos_rapidos::guardar))
        // Dólares (módulo DOLARES): tipo de cambio oficial y opciones del negocio.
        .route("/dolares/tipo-cambio", get(handlers::dolares::obtener_tipo_cambio))
        .route("/dolares/configuracion", get(handlers::dolares::obtener_configuracion))
        .route("/configuracion/dolares", axum::routing::put(handlers::dolares::guardar_configuracion))
        .route("/dolares/precios", get(handlers::dolares::listar_precios))
        .route("/dolares/caja", get(handlers::dolares::obtener_caja).put(handlers::dolares::guardar_caja))
        .route("/productos/:id/precio-usd", axum::routing::put(handlers::dolares::guardar_precio))
        .route("/avisos-pago/hoy", get(handlers::avisos_pago::hoy))
        .route("/avisos-pago/dispositivos", get(handlers::avisos_pago::dispositivos).post(handlers::avisos_pago::vincular))
        .route("/avisos-pago/dispositivos/:id", axum::routing::delete(handlers::avisos_pago::quitar))
        // Ropa y calzado: tallas y colores, y cambio de prenda.
        .route("/modelos", post(handlers::variantes::crear_modelo))
        .route("/modelos/:id", axum::routing::put(handlers::variantes::actualizar_modelo))
        .route("/modelos/:id/imagen/:producto_id", post(handlers::variantes::compartir_imagen))
        .route("/modelos/desde-producto/:producto_id", post(handlers::variantes::modelo_desde_producto))
        .route("/cambios/config", get(handlers::cambios::obtener_config))
        .route("/cambios/venta/:identificador", get(handlers::cambios::venta_para_cambio))
        .route("/configuracion/cambios", axum::routing::put(handlers::cambios::guardar_config))
        .route("/unidades", get(handlers::unidades::listar_unidades))
        .route("/configuracion/unidades", axum::routing::put(handlers::unidades::guardar_unidades))
        .route("/carta-dia", get(handlers::carta::listar_carta))
        .route("/carta-dia", post(handlers::carta::agregar_plato))
        .route("/carta-dia/:id", axum::routing::put(handlers::carta::actualizar_plato))
        .route("/carta-dia/:id/quitar", post(handlers::carta::quitar_plato))
        .route("/suscripcion/canjear-codigo", post(handlers::suscripcion::canjear_codigo))
        .route("/suscripcion/estado", get(handlers::suscripcion::estado_suscripcion))
        .route("/suscripcion/uso", get(handlers::suscripcion::uso_plan))
        .route("/suscripcion/cargos", get(handlers::suscripcion::cargos_extra))
        .route_layer(axum::middleware::from_fn_with_state(state.clone(), middleware_auth::requiere_auth));

    // Panel de Monspeet (el dueño del sistema, no un negocio). Su propio
    // login y su propio middleware; apagado si faltan PANEL_USUARIO y
    // PANEL_CLAVE en el .env. Ver handlers/panel.rs.
    let rutas_panel = Router::new()
        .route(
            "/panel/negocios",
            get(handlers::panel::listar_negocios).post(handlers::registro::crear_negocio_panel),
        )
        .route("/panel/negocios/:id/renovar", post(handlers::panel::renovar))
        .route("/panel/negocios/:id/estado", post(handlers::panel::cambiar_estado))
        .route("/panel/negocios/:id/vencimiento", axum::routing::put(handlers::panel::fijar_vencimiento))
        .route("/panel/negocios/:id/direccion", axum::routing::put(handlers::panel::cambiar_direccion))
        .route("/panel/negocios/:id/tipo", axum::routing::put(handlers::panel::cambiar_tipo))
        .route("/panel/negocios/:id/plan", axum::routing::put(handlers::panel::cambiar_plan))
        .route("/panel/negocios/:id/cargos", get(handlers::panel::cargos_negocio))
        .route("/panel/negocios/:id/whatsapp", axum::routing::put(handlers::panel::cambiar_whatsapp))
        .route("/panel/negocios/:id/recordatorio", axum::routing::put(handlers::panel::marcar_recordatorio))
        .route("/panel/cargos/:id", axum::routing::put(handlers::panel::marcar_cargo))
        .route("/panel/negocios/:id/facturacion", get(handlers::panel::detalle_facturacion))
        .route("/panel/negocios/:id/facturacion/datos", axum::routing::put(handlers::panel::guardar_datos))
        .route("/panel/negocios/:id/facturacion/establecimiento", axum::routing::put(handlers::panel::guardar_establecimiento))
        .route(
            "/panel/negocios/:id/facturacion/alta",
            post(handlers::panel::dar_de_alta).layer(DefaultBodyLimit::max(2 * 1024 * 1024)),
        )
        .route("/panel/negocios/:id/facturacion/modo", axum::routing::put(handlers::panel::cambiar_modo))
        .route("/panel/negocios/:id/facturacion/probar", post(handlers::panel::probar_conexion))
        .route("/panel/codigos", get(handlers::panel::listar_codigos).post(handlers::panel::generar_codigo_panel))
        .route("/panel/negocios/:id/usuarios", get(handlers::panel::usuarios_negocio))
        .route("/panel/negocios/:id/usuarios/:usuario/clave", post(handlers::panel::restablecer_clave))
        .route_layer(axum::middleware::from_fn_with_state(state.clone(), handlers::panel::requiere_panel));

    let app = rutas_publicas
        .merge(rutas_protegidas)
        .merge(rutas_panel)
        .with_state(state)
        .layer(cors);

    let listener = tokio::net::TcpListener::bind("0.0.0.0:3000").await.unwrap();
    println!("Backend corriendo en http://0.0.0.0:3000");
    axum::serve(listener, app)
        .with_graceful_shutdown(senal_de_apagado())
        .await
        .unwrap();
}

/// Espera la señal de apagado. `docker stop` manda SIGTERM: antes el
/// proceso (PID 1 en el contenedor) la ignoraba, Docker esperaba 10 s y lo
/// mataba a la fuerza, cortando cualquier venta a medio procesar. Ahora deja
/// de aceptar conexiones nuevas y termina las peticiones en curso.
async fn senal_de_apagado() {
    let ctrl_c = async {
        tokio::signal::ctrl_c().await.ok();
    };
    #[cfg(unix)]
    let terminar = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("no se pudo escuchar SIGTERM")
            .recv()
            .await;
    };
    #[cfg(not(unix))]
    let terminar = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminar => {},
    }
    println!("🛑 Señal de apagado recibida: terminando las peticiones en curso...");
}
#[cfg(test)]
mod pruebas_cache_fotos {
    use super::cache_de_fotos;
    use axum::Router;
    use tower_http::services::ServeDir;

    /// Las fotos de productos salen con caché de 30 días; un 404 y los
    /// logos, sin ella.
    #[tokio::test]
    async fn fotos_de_productos_con_cache() {
        let carpeta = "uploads/productos/999991";
        std::fs::create_dir_all(carpeta).unwrap();
        std::fs::write(format!("{}/1.jpg", carpeta), b"jpg").unwrap();
        std::fs::create_dir_all("uploads/tienda/999991").unwrap();
        std::fs::write("uploads/tienda/999991/logo.png", b"png").unwrap();

        let app = Router::new()
            .merge(Router::new().nest_service("/uploads", ServeDir::new("uploads")).layer(axum::middleware::from_fn(cache_de_fotos)));
        let escucha = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dir = escucha.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(escucha, app).await.unwrap() });

        let pedir = |ruta: &str| reqwest::get(format!("http://{}{}", dir, ruta));
        let foto = pedir("/uploads/productos/999991/1.jpg?v=123").await.unwrap();
        assert_eq!(foto.status(), 200);
        assert_eq!(foto.headers().get("cache-control").unwrap(), "public, max-age=2592000");
        let falta = pedir("/uploads/productos/999991/1_m.jpg").await.unwrap();
        assert_eq!(falta.status(), 404);
        assert!(falta.headers().get("cache-control").is_none());
        let logo = pedir("/uploads/tienda/999991/logo.png").await.unwrap();
        assert_eq!(logo.status(), 200);
        assert!(logo.headers().get("cache-control").is_none());

        let _ = std::fs::remove_dir_all(carpeta);
        let _ = std::fs::remove_dir_all("uploads/tienda/999991");
    }
}
