use axum::{extract::{Extension, Path, State}, Json, http::StatusCode};
use std::sync::Arc;

use crate::AppState;
use crate::middleware_auth::{exigir_solo_admin, ROL_ADMIN};
use crate::models::auth::Claims;

use crate::tenants::TenantDb;
use crate::models::configuracion::*;

pub async fn obtener_configuracion(
    State(state): State<Arc<AppState>>,
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
) -> Result<Json<ConfiguracionTienda>, StatusCode> {
    let conn = tenant.0.connect().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    let mut rows = conn
        .query(
            "SELECT id, nombre_tienda, direccion, telefono, email, ruc, moneda, iva_porcentaje,
                    facturalibre_token, facturalibre_ruta, codigo_producto_sunat_generico,
                    serie_boleta, serie_factura, logo_path, color_acento
             FROM configuracion_tienda LIMIT 1",
            (),
        )
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    match rows.next().await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)? {
        Some(row) => {
            let negocio = crate::handlers::rubros::negocio(&conn).await;
            let mut config = ConfiguracionTienda {
            id: row.get(0).unwrap_or_default(),
            nombre_tienda: row.get(1).unwrap_or_default(),
            direccion: row.get(2).ok(),
            telefono: row.get(3).ok(),
            email: row.get(4).ok(),
            ruc: row.get(5).ok(),
            moneda: row.get(6).unwrap_or_else(|_| "PEN".to_string()),
            iva_porcentaje: row.get(7).unwrap_or(18.0),
            facturalibre_token: row.get(8).ok(),
            facturalibre_ruta: row.get(9).ok(),
            codigo_producto_sunat_generico: row.get(10).ok(),
            serie_boleta: row.get(11).ok(),
            serie_factura: row.get(12).ok(),
            logo_path: row.get(13).ok(),
            color_acento: row.get(14).ok(),
            modo_negocio: negocio.modo_negocio,
            rubro: negocio.rubro,
            modulos: negocio.modulos,
            razon_social: None,
            facturacion_proveedor: None,
            codigo_establecimiento: None,
            sucursal: None,
            direccion_completa: None,
            plan: state.tiendas.plan(claims.tienda_id).await,
            ticket_margen_izq: margen_ticket(&conn).await,
            pagos_numero: None,
            pagos_titular: None,
            };
            // Número para pagos por Yape o Plin (migración 0079), sin fallar.
            let pagos = numero_pagos(&conn).await;
            config.pagos_numero = pagos.numero;
            config.pagos_titular = pagos.titular;
            // Datos de la emisión directa (migración 0020). Aparte y sin
            // fallar: una base sin esas columnas devuelve lo de siempre.
            if let Ok(mut filas) = conn
                .query("SELECT razon_social, facturacion_proveedor FROM configuracion_tienda LIMIT 1", ())
                .await
            {
                if let Ok(Some(f)) = filas.next().await {
                    config.razon_social = f.get::<String>(0).ok().filter(|s| !s.trim().is_empty());
                    config.facturacion_proveedor = f.get::<String>(1).ok();
                }
            }
            // Domicilio fiscal completo (departamento, provincia y distrito de
            // la emisión directa) para los comprobantes impresos, sin fallar.
            if let Ok(mut filas) = conn
                .query("SELECT departamento, provincia, distrito FROM configuracion_tienda LIMIT 1", ())
                .await
            {
                if let Ok(Some(f)) = filas.next().await {
                    let t = |i: i32| f.get::<String>(i).unwrap_or_default();
                    config.direccion_completa = crate::models::configuracion::direccion_completa(
                        config.direccion.as_deref().unwrap_or(""),
                        &t(0),
                        &t(1),
                        &t(2),
                    );
                }
            }
            // Establecimiento anexo (migración 0062), también sin fallar.
            if let Some((codigo, direccion)) = crate::handlers::facturacion_directa::sucursal_del_negocio(&conn).await {
                config.codigo_establecimiento = Some(codigo);
                config.sucursal = Some(direccion);
            }
            // Todos los usuarios leen la configuración (nombre, RUC, series...),
            // pero el token de FacturaLibre es un secreto: solo lo ve el
            // administrador. Al cajero se le envía enmascarado para que el POS
            // siga sabiendo que la facturación está configurada.
            if claims.rol_id != ROL_ADMIN {
                if let Some(token) = &config.facturalibre_token {
                    if !token.trim().is_empty() {
                        config.facturalibre_token = Some("********".to_string());
                    }
                }
            }
            Ok(Json(config))
        }
        None => Err(StatusCode::NOT_FOUND),
    }
}

pub async fn actualizar_configuracion(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
    Json(payload): Json<ActualizarConfiguracion>,
) -> Result<Json<AccionResponse>, (StatusCode, String)> {
    exigir_solo_admin(&claims)?;
    // La tasa de IGV se usa de verdad al cobrar y al emitir comprobantes:
    // no se acepta un valor fuera de rango.
    if !(payload.iva_porcentaje > 0.0 && payload.iva_porcentaje <= 30.0) {
        return Err((StatusCode::BAD_REQUEST, "La tasa de IGV debe estar entre 0 y 30 %.".to_string()));
    }
    let conn = tenant.0.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    // Nombre del negocio y RUC con las mismas reglas que el registro.
    validar_datos_negocio(&conn, &payload.nombre_tienda, payload.ruc.as_deref()).await?;

    conn.execute(
        "UPDATE configuracion_tienda SET nombre_tienda=?1, direccion=?2, telefono=?3, email=?4,
            ruc=?5, moneda=?6, iva_porcentaje=?7, facturalibre_token=?8, facturalibre_ruta=?9,
            codigo_producto_sunat_generico=?10, serie_boleta=?11, serie_factura=?12,
            color_acento=?13,
            fecha_actualizacion = datetime('now','localtime')",
        libsql::params![
            payload.nombre_tienda.clone(), payload.direccion.clone(), payload.telefono.clone(),
            payload.email.clone(), payload.ruc.clone(), payload.moneda.clone(), payload.iva_porcentaje,
            payload.facturalibre_token.clone(), payload.facturalibre_ruta.clone(),
            payload.codigo_producto_sunat_generico.clone(), payload.serie_boleta.clone(), payload.serie_factura.clone(),
            payload.color_acento.clone()
        ],
    ).await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Error al actualizar: {}", e)))?;

    Ok(Json(AccionResponse { success: true, message: "Configuración actualizada".into() }))
}

/// Revisa el nombre del negocio y el RUC antes de guardarlos, con las reglas
/// del registro (logica/validacion_registro.rs). El RUC se compara con el ya
/// guardado: si no cambió no se consulta a Factiliza; si es nuevo, solo
/// bloquea cuando Factiliza dice que no existe (si no responde, se guarda).
async fn validar_datos_negocio(
    conn: &libsql::Connection,
    nombre: &str,
    ruc: Option<&str>,
) -> Result<(), (StatusCode, String)> {
    use crate::logica::validacion_documento::{consultar_ruc_registro, ConsultaRucRegistro};
    use crate::logica::validacion_registro::{error_nombre, revisar_ruc_configuracion, RevisionRuc};

    if let Some(error) = error_nombre(nombre, "El nombre del negocio") {
        return Err((StatusCode::BAD_REQUEST, error));
    }

    let mut filas = conn
        .query("SELECT ruc FROM configuracion_tienda LIMIT 1", ())
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let actual: Option<String> = match filas.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
        Some(fila) => fila.get(0).ok(),
        None => None,
    };

    let revision = revisar_ruc_configuracion(actual.as_deref(), ruc).map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    if revision == RevisionRuc::Consultar {
        let ruc = ruc.unwrap_or_default().trim();
        if let ConsultaRucRegistro::NoExiste = consultar_ruc_registro(ruc).await {
            return Err((
                StatusCode::BAD_REQUEST,
                "Ese RUC no figura en SUNAT. Revisa que esté bien escrito.".to_string(),
            ));
        }
    }
    Ok(())
}

#[derive(serde::Deserialize)]
pub struct DatosNegocio {
    pub nombre_tienda: String,
    pub ruc: Option<String>,
    pub direccion: Option<String>,
}

/// Pantalla "Completa los datos de tu negocio" (negocios con un RUC
/// inválido guardado): cambia SOLO el nombre, el RUC y la dirección, para no
/// tener que reenviar (y arriesgar) el resto de la configuración.
pub async fn guardar_datos_negocio(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
    Json(payload): Json<DatosNegocio>,
) -> Result<Json<AccionResponse>, (StatusCode, String)> {
    exigir_solo_admin(&claims)?;
    let conn = tenant.0.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let ruc = payload.ruc.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if ruc.is_none() {
        return Err((StatusCode::BAD_REQUEST, "El RUC es obligatorio.".to_string()));
    }
    validar_datos_negocio(&conn, &payload.nombre_tienda, ruc).await?;

    let direccion = payload.direccion.as_deref().map(str::trim).filter(|s| !s.is_empty());
    conn.execute(
        "UPDATE configuracion_tienda SET nombre_tienda = ?1, ruc = ?2, direccion = ?3,
            fecha_actualizacion = datetime('now','localtime')",
        libsql::params![payload.nombre_tienda.trim().to_string(), ruc, direccion],
    )
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Error al actualizar: {}", e)))?;

    Ok(Json(AccionResponse { success: true, message: "Datos del negocio actualizados".into() }))
}

pub async fn listar_usuarios(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
) -> Result<Json<Vec<UsuarioResumen>>, StatusCode> {
    if claims.rol_id != ROL_ADMIN {
        return Err(StatusCode::FORBIDDEN);
    }
    let conn = tenant.0.connect().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    let mut rows = conn
        .query(
            "SELECT u.id, u.username, u.nombre_completo, u.rol_id, r.nombre, u.activo
             FROM usuarios u JOIN roles r ON r.id = u.rol_id
             ORDER BY u.nombre_completo ASC",
            (),
        )
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    let mut usuarios = Vec::new();
    while let Some(row) = rows.next().await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)? {
        usuarios.push(UsuarioResumen {
            id: row.get(0).unwrap_or_default(),
            username: row.get(1).unwrap_or_default(),
            nombre_completo: row.get(2).unwrap_or_default(),
            rol_id: row.get(3).unwrap_or_default(),
            rol_nombre: row.get(4).unwrap_or_default(),
            activo: row.get::<i64>(5).unwrap_or(1) == 1,
            pantallas_ocultas: Vec::new(),
        });
    }
    drop(rows);
    for u in usuarios.iter_mut() {
        if u.rol_id != ROL_ADMIN {
            u.pantallas_ocultas = pantallas_ocultas_de(&conn, u.id).await;
        }
    }

    Ok(Json(usuarios))
}

/// Pantallas ocultas de un usuario. Si la base aún no tiene la migración
/// 0067 (o el dato es raro), ninguna: ve lo de su rol.
pub async fn pantallas_ocultas_de(conn: &libsql::Connection, usuario_id: i64) -> Vec<String> {
    let texto: Option<String> = match conn
        .query("SELECT pantallas_ocultas FROM usuarios WHERE id = ?1", libsql::params![usuario_id])
        .await
    {
        Ok(mut filas) => match filas.next().await {
            Ok(Some(f)) => f.get::<Option<String>>(0).ok().flatten(),
            _ => None,
        },
        Err(_) => None,
    };
    crate::logica::pantallas::desde_texto(texto.as_deref())
}

/// PUT /usuarios/:id/pantallas — el administrador elige qué pantallas no ve
/// ese usuario. Lista vacía = vuelve a ver todo lo de su rol.
pub async fn guardar_pantallas(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
    Path(id): Path<i64>,
    Json(payload): Json<PantallasUsuario>,
) -> Result<Json<Vec<String>>, (StatusCode, String)> {
    exigir_solo_admin(&claims)?;
    let conn = tenant.0.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let rol_id: i64 = match conn
        .query("SELECT rol_id FROM usuarios WHERE id = ?1", libsql::params![id])
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .next()
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    {
        Some(f) => f.get(0).unwrap_or_default(),
        None => return Err((StatusCode::NOT_FOUND, "Ese usuario no existe.".into())),
    };
    if rol_id == ROL_ADMIN {
        return Err((StatusCode::BAD_REQUEST, "El administrador siempre ve todas las pantallas.".into()));
    }
    let ocultas = crate::logica::pantallas::normalizar(&payload.ocultas);
    let valor: Option<String> = if ocultas.is_empty() { None } else { serde_json::to_string(&ocultas).ok() };
    conn.execute("UPDATE usuarios SET pantallas_ocultas = ?1 WHERE id = ?2", libsql::params![valor, id])
        .await
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                if e.to_string().contains("pantallas_ocultas") {
                    "Falta actualizar la base de este negocio (migración 0067).".to_string()
                } else {
                    format!("No se pudieron guardar las pantallas: {}", e)
                },
            )
        })?;
    crate::middleware_auth::olvidar_pantallas(claims.tienda_id, id);
    Ok(Json(ocultas))
}

/// GET /mi-cuenta/pantallas — las pantallas que el propio usuario no ve
/// (la app arma el menú con esto al cargar).
pub async fn mis_pantallas(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
) -> Result<Json<Vec<String>>, StatusCode> {
    if claims.rol_id == ROL_ADMIN {
        return Ok(Json(Vec::new()));
    }
    let conn = tenant.0.connect().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(pantallas_ocultas_de(&conn, claims.sub).await))
}

pub async fn crear_usuario(
    State(state): State<Arc<AppState>>,
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
    Json(payload): Json<NuevoUsuario>,
) -> Result<Json<AccionResponse>, (StatusCode, String)> {
    exigir_solo_admin(&claims)?;

    let username = payload.username.trim().to_string();
    if username.chars().count() < 3 || username.chars().any(|c| c.is_whitespace()) {
        return Err((StatusCode::BAD_REQUEST, "El usuario debe tener al menos 3 caracteres y no llevar espacios.".into()));
    }
    if payload.nombre_completo.trim().is_empty() || payload.password.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "Completa usuario, contraseña y nombre completo.".into()));
    }
    crate::handlers::cuenta::validar_clave_nueva(&payload.password)?;

    let conn = tenant.0.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    // 1. Los nombres de usuario son únicos en TODO Monspeet: el login busca
    //    el usuario en el índice central para saber a qué negocio entrar.
    let ya_existe = "Ya existe un usuario con ese nombre en tu negocio.".to_string();
    match state.tiendas.tienda_de_usuario(&username).await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
    {
        Some(tienda_id) if tienda_id == claims.tienda_id => return Err((StatusCode::CONFLICT, ya_existe)),
        Some(_) => {
            return Err((StatusCode::CONFLICT, format!(
                "El usuario \"{}\" ya está en uso en Monspeet (los usuarios son únicos en todo el sistema). Prueba con otro, por ejemplo agregando el nombre de tu negocio.",
                username
            )));
        }
        None => {}
    }
    let mut r_local = conn
        .query("SELECT COUNT(*) FROM usuarios WHERE username = ?1", libsql::params![username.clone()])
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let existe_local: i64 = match r_local.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
        Some(fila) => fila.get(0).unwrap_or(0),
        None => 0,
    };
    if existe_local > 0 {
        return Err((StatusCode::CONFLICT, ya_existe));
    }

    // 2. Crear el usuario en la base del negocio.
    let hash = bcrypt::hash(&payload.password, bcrypt::DEFAULT_COST)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Error al encriptar contraseña: {}", e)))?;

    conn.execute(
        "INSERT INTO usuarios (username, password_hash, nombre_completo, rol_id) VALUES (?1, ?2, ?3, ?4)",
        libsql::params![username.clone(), hash, payload.nombre_completo.trim().to_string(), payload.rol_id],
    ).await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Error al crear usuario: {}", e)))?;
    let nuevo_id = conn.last_insert_rowid();

    // 3. Registrarlo en el índice central. Si falla, se deshace el paso 2
    //    para no dejar un usuario que no podría iniciar sesión.
    if let Err(e) = state.tiendas.registrar_usuario_en_indice(&username, claims.tienda_id).await {
        let _ = conn.execute("DELETE FROM usuarios WHERE id = ?1", libsql::params![nuevo_id]).await;
        eprintln!("❌ No se pudo registrar '{}' en usuarios_indice: {}", username, e);
        return Err((StatusCode::INTERNAL_SERVER_ERROR, "No se pudo registrar el usuario. Intenta de nuevo.".into()));
    }

    Ok(Json(AccionResponse { success: true, message: "Usuario creado exitosamente".into() }))
}

/// Largo máximo del nombre completo de un usuario.
pub const NOMBRE_USUARIO_MAX: usize = 100;

#[derive(Debug, serde::Deserialize)]
pub struct NuevoNombreUsuario {
    pub nombre_completo: String,
}

/// PUT /usuarios/:id/nombre — el administrador corrige el nombre completo
/// de un usuario (también el suyo). Es el que sale como cajero o vendedor en
/// los tickets; el usuario para iniciar sesión no cambia.
pub async fn cambiar_nombre_usuario(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
    Path(id): Path<i64>,
    Json(payload): Json<NuevoNombreUsuario>,
) -> Result<Json<AccionResponse>, (StatusCode, String)> {
    exigir_solo_admin(&claims)?;
    let nombre = payload.nombre_completo.split_whitespace().collect::<Vec<_>>().join(" ");
    if nombre.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "Escribe el nombre completo.".into()));
    }
    if nombre.chars().count() > NOMBRE_USUARIO_MAX {
        return Err((StatusCode::BAD_REQUEST, format!("El nombre puede tener hasta {} caracteres.", NOMBRE_USUARIO_MAX)));
    }
    let conn = tenant.0.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let cambiados = conn
        .execute("UPDATE usuarios SET nombre_completo = ?1 WHERE id = ?2", libsql::params![nombre, id])
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Error al cambiar el nombre: {}", e)))?;
    if cambiados == 0 {
        return Err((StatusCode::NOT_FOUND, "Usuario no encontrado".into()));
    }
    Ok(Json(AccionResponse { success: true, message: "Nombre actualizado".into() }))
}

pub async fn desactivar_usuario(
    State(state): State<Arc<AppState>>,
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
    Path(id): Path<i64>,
) -> Result<Json<AccionResponse>, (StatusCode, String)> {
    exigir_solo_admin(&claims)?;
    if id == claims.sub {
        return Err((StatusCode::BAD_REQUEST, "No puedes desactivar tu propio usuario.".into()));
    }

    let conn = tenant.0.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut r = conn
        .query("SELECT rol_id FROM usuarios WHERE id = ?1", libsql::params![id])
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let rol_id: i64 = match r.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
        Some(fila) => fila.get(0).unwrap_or(0),
        None => return Err((StatusCode::NOT_FOUND, "Usuario no encontrado".into())),
    };

    // Nunca dejar al negocio sin ningún administrador activo.
    if rol_id == ROL_ADMIN {
        let mut r2 = conn
            .query(
                "SELECT COUNT(*) FROM usuarios WHERE rol_id = ?1 AND activo = 1 AND id != ?2",
                libsql::params![ROL_ADMIN, id],
            )
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        let otros_admins: i64 = match r2.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
            Some(fila) => fila.get(0).unwrap_or(0),
            None => 0,
        };
        if otros_admins == 0 {
            return Err((StatusCode::BAD_REQUEST, "Debe quedar al menos un administrador activo en el negocio.".into()));
        }
    }

    conn.execute(
        "UPDATE usuarios SET activo = 0 WHERE id = ?1",
        libsql::params![id],
    ).await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Error al desactivar: {}", e)))?;

    // Pierde el acceso de inmediato, aunque tenga una sesión abierta.
    state.tiendas.invalidar_usuario(claims.tienda_id, id).await;

    Ok(Json(AccionResponse { success: true, message: "Usuario desactivado".into() }))
}

pub async fn reactivar_usuario(
    State(state): State<Arc<AppState>>,
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
    Path(id): Path<i64>,
) -> Result<Json<AccionResponse>, (StatusCode, String)> {
    exigir_solo_admin(&claims)?;
    let conn = tenant.0.connect().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut r = conn
        .query("SELECT username, activo FROM usuarios WHERE id = ?1", libsql::params![id])
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let (username, activo): (String, i64) = match r.next().await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))? {
        Some(fila) => (fila.get(0).unwrap_or_default(), fila.get(1).unwrap_or(1)),
        None => return Err((StatusCode::NOT_FOUND, "Usuario no encontrado".into())),
    };
    if activo == 1 {
        return Err((StatusCode::BAD_REQUEST, "Ese usuario ya está activo.".into()));
    }

    // Asegurar que pueda iniciar sesión: debe estar en el índice central
    // y a nombre de ESTE negocio.
    match state.tiendas.tienda_de_usuario(&username).await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
    {
        Some(tienda_id) if tienda_id == claims.tienda_id => {}
        Some(_) => {
            return Err((StatusCode::CONFLICT, format!(
                "No se puede reactivar: el usuario \"{}\" ahora lo usa otro negocio en Monspeet. Crea un usuario nuevo para esta persona.",
                username
            )));
        }
        None => {
            state.tiendas.registrar_usuario_en_indice(&username, claims.tienda_id).await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("No se pudo reactivar: {}", e)))?;
        }
    }

    conn.execute("UPDATE usuarios SET activo = 1 WHERE id = ?1", libsql::params![id])
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Error al reactivar: {}", e)))?;

    state.tiendas.invalidar_usuario(claims.tienda_id, id).await;

    Ok(Json(AccionResponse { success: true, message: "Usuario reactivado".into() }))
}

// ---------------------------------------------------------------------------
// Orden de la lista de productos (migración 0072)
// ---------------------------------------------------------------------------

/// Por código interno: primero los que empiezan con número, por su valor
/// (9001 antes que 19001; 25012 antes que 25012-S), y después los demás.
pub const ORDEN_POR_CODIGO: &str =
    " ORDER BY (p.codigo GLOB '[0-9]*') DESC, CAST(p.codigo AS INTEGER), p.codigo, p.nombre";
/// El de siempre.
pub const ORDEN_POR_NOMBRE: &str = " ORDER BY p.nombre";

/// ¿El negocio marcó "Ordenar productos por código interno"? Una base sin la
/// columna (antes de la 0072) sigue por nombre.
pub async fn ordena_por_codigo(conn: &libsql::Connection) -> bool {
    match conn.query("SELECT orden_productos FROM configuracion_tienda LIMIT 1", ()).await {
        Ok(mut filas) => matches!(filas.next().await, Ok(Some(f)) if f.get::<String>(0).map(|v| v == "CODIGO").unwrap_or(false)),
        Err(_) => false,
    }
}

/// El ORDER BY de la lista de productos para este negocio.
pub async fn sql_orden_productos(conn: &libsql::Connection) -> &'static str {
    if ordena_por_codigo(conn).await { ORDEN_POR_CODIGO } else { ORDEN_POR_NOMBRE }
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct OrdenProductos {
    pub por_codigo: bool,
}

/// GET /configuracion/orden-productos
pub async fn obtener_orden_productos(Extension(tenant): Extension<Arc<TenantDb>>) -> Result<Json<OrdenProductos>, StatusCode> {
    let conn = tenant.0.connect().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(OrdenProductos { por_codigo: ordena_por_codigo(&conn).await }))
}

/// PUT /configuracion/orden-productos — solo el administrador.
pub async fn guardar_orden_productos(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
    Json(datos): Json<OrdenProductos>,
) -> Result<Json<OrdenProductos>, (StatusCode, String)> {
    exigir_solo_admin(&claims)?;
    let conn = tenant
        .0
        .connect()
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "No se pudo conectar a la base.".to_string()))?;
    let valor = if datos.por_codigo { "CODIGO" } else { "NOMBRE" };
    conn.execute("UPDATE configuracion_tienda SET orden_productos = ?1", libsql::params![valor])
        .await
        .map_err(|_| {
            (
                StatusCode::CONFLICT,
                "Aún no se puede guardar: el sistema se está actualizando. Intenta en un minuto.".to_string(),
            )
        })?;
    Ok(Json(OrdenProductos { por_codigo: datos.por_codigo }))
}

/// Máximo que se puede mover el ticket (mm). Más que eso ya no es un
/// problema de margen sino de la impresora.
pub const MARGEN_TICKET_MAX: f64 = 6.0;

/// Deja el margen entre 0 y el máximo, en pasos de medio milímetro.
pub fn margen_ticket_valido(mm: f64) -> f64 {
    if !mm.is_finite() {
        return 0.0;
    }
    ((mm.clamp(0.0, MARGEN_TICKET_MAX)) * 2.0).round() / 2.0
}

/// Margen extra a la izquierda del ticket (migración 0076). Una base sin la
/// columna, o sin valor, devuelve 0: el ticket de siempre.
pub async fn margen_ticket(conn: &libsql::Connection) -> f64 {
    match conn.query("SELECT ticket_margen_izq FROM configuracion_tienda LIMIT 1", ()).await {
        Ok(mut filas) => match filas.next().await {
            Ok(Some(f)) => margen_ticket_valido(f.get::<f64>(0).unwrap_or(0.0)),
            _ => 0.0,
        },
        Err(_) => 0.0,
    }
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct MargenTicket {
    pub mm: f64,
}

/// PUT /configuracion/margen-ticket — solo el administrador.
pub async fn guardar_margen_ticket(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
    Json(datos): Json<MargenTicket>,
) -> Result<Json<MargenTicket>, (StatusCode, String)> {
    exigir_solo_admin(&claims)?;
    let mm = margen_ticket_valido(datos.mm);
    let conn = tenant
        .0
        .connect()
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "No se pudo conectar a la base.".to_string()))?;
    conn.execute("UPDATE configuracion_tienda SET ticket_margen_izq = ?1", libsql::params![mm])
        .await
        .map_err(|_| {
            (
                StatusCode::CONFLICT,
                "Aún no se puede guardar: el sistema se está actualizando. Intenta en un minuto.".to_string(),
            )
        })?;
    Ok(Json(MargenTicket { mm }))
}

// ---------------------------------------------------------------------------
// Número para pagos por Yape o Plin (migración 0079)
// ---------------------------------------------------------------------------

/// Largo máximo del nombre del titular del Yape o Plin.
pub const TITULAR_PAGOS_MAX: usize = 60;

#[derive(Debug, Default, serde::Serialize, serde::Deserialize, PartialEq)]
pub struct NumeroPagos {
    pub numero: Option<String>,
    pub titular: Option<String>,
}

/// Deja el número como lo pega el cliente en Yape o Plin: 9 dígitos, sin
/// espacios ni +51. Vacío = sin número. Otro largo = error.
pub fn normalizar_numero_pagos(texto: &str) -> Result<Option<String>, String> {
    let mut digitos: String = texto.chars().filter(|c| c.is_ascii_digit()).collect();
    if digitos.is_empty() {
        return Ok(None);
    }
    if digitos.len() == 11 && digitos.starts_with("51") {
        digitos = digitos[2..].to_string();
    }
    if digitos.len() != 9 || !digitos.starts_with('9') {
        return Err("El número para Yape o Plin debe ser un celular de 9 dígitos que empiece con 9.".into());
    }
    Ok(Some(digitos))
}

/// El número y el titular guardados. Una base sin las columnas (antes de la
/// 0079) o sin datos: ninguno.
pub async fn numero_pagos(conn: &libsql::Connection) -> NumeroPagos {
    match conn.query("SELECT pagos_numero, pagos_titular FROM configuracion_tienda LIMIT 1", ()).await {
        Ok(mut filas) => match filas.next().await {
            Ok(Some(f)) => NumeroPagos {
                numero: f.get::<String>(0).ok().filter(|s| !s.trim().is_empty()),
                titular: f.get::<String>(1).ok().filter(|s| !s.trim().is_empty()),
            },
            _ => NumeroPagos::default(),
        },
        Err(_) => NumeroPagos::default(),
    }
}

/// GET /configuracion/pagos
pub async fn obtener_numero_pagos(Extension(tenant): Extension<Arc<TenantDb>>) -> Result<Json<NumeroPagos>, StatusCode> {
    let conn = tenant.0.connect().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(numero_pagos(&conn).await))
}

/// PUT /configuracion/pagos — solo el administrador. Número vacío = se
/// quita de los mensajes (y el titular con él).
pub async fn guardar_numero_pagos(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
    Json(datos): Json<NumeroPagos>,
) -> Result<Json<NumeroPagos>, (StatusCode, String)> {
    exigir_solo_admin(&claims)?;
    let numero = normalizar_numero_pagos(datos.numero.as_deref().unwrap_or("")).map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    let titular = datos
        .titular
        .as_deref()
        .map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|t| !t.is_empty() && numero.is_some());
    if titular.as_ref().is_some_and(|t| t.chars().count() > TITULAR_PAGOS_MAX) {
        return Err((StatusCode::BAD_REQUEST, format!("El nombre puede tener hasta {} caracteres.", TITULAR_PAGOS_MAX)));
    }
    let conn = tenant
        .0
        .connect()
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "No se pudo conectar a la base.".to_string()))?;
    conn.execute(
        "UPDATE configuracion_tienda SET pagos_numero = ?1, pagos_titular = ?2",
        libsql::params![numero.clone(), titular.clone()],
    )
    .await
    .map_err(|_| {
        (
            StatusCode::CONFLICT,
            "Aún no se puede guardar: el sistema se está actualizando. Intenta en un minuto.".to_string(),
        )
    })?;
    Ok(Json(NumeroPagos { numero, titular }))
}

#[cfg(test)]
mod pruebas_numero_pagos {
    use super::normalizar_numero_pagos;

    #[test]
    fn numero_de_nueve_digitos_sin_espacios() {
        assert_eq!(normalizar_numero_pagos("919 059 247"), Ok(Some("919059247".into())));
        assert_eq!(normalizar_numero_pagos("+51 919-059-247"), Ok(Some("919059247".into())));
        assert_eq!(normalizar_numero_pagos("51919059247"), Ok(Some("919059247".into())));
        assert_eq!(normalizar_numero_pagos("  "), Ok(None));
        assert!(normalizar_numero_pagos("84 123456").is_err());
        assert!(normalizar_numero_pagos("819059247").is_err());
        assert!(normalizar_numero_pagos("9190592471").is_err());
    }
}

#[cfg(test)]
mod pruebas_margen_ticket {
    use super::margen_ticket_valido;

    #[test]
    fn margen_entre_cero_y_seis_en_medios_mm() {
        assert_eq!(margen_ticket_valido(0.0), 0.0);
        assert_eq!(margen_ticket_valido(4.0), 4.0);
        assert_eq!(margen_ticket_valido(3.3), 3.5);
        assert_eq!(margen_ticket_valido(-2.0), 0.0);
        assert_eq!(margen_ticket_valido(20.0), 6.0);
        assert_eq!(margen_ticket_valido(f64::NAN), 0.0);
    }
}
