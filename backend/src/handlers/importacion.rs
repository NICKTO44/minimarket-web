//! Importar productos desde un archivo (Excel o CSV) de otro sistema.
//!
//! El navegador lee el archivo, empareja sus columnas y manda aquí las
//! filas ya ordenadas. El servidor es quien decide qué fila está lista, cuál
//! ya existe y cuál tiene un error; y solo guarda cuando se le pide
//! (`solo_revisar: false`), todo en una sola operación: o entra todo lo
//! válido, o no entra nada.
//!
//! Solo el administrador. No toca ventas, caja ni comprobantes.

use axum::{extract::Extension, http::StatusCode, Json};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use chrono::{Datelike, NaiveDate};

use crate::handlers::ganancias;
use crate::handlers::medicamentos::{self, Ficha, FichaImportada};
use crate::handlers::rubros::MODULO_FICHA_MEDICAMENTO;
use crate::handlers::productos::unidad_valida;
use crate::handlers::variantes::{nombre_variante, MAXIMO_VARIANTES};
use crate::logica::tiempo;
use crate::middleware_auth::exigir_admin;
use crate::models::auth::Claims;
use crate::tenants::TenantDb;

/// Máximo de filas por archivo.
pub const MAXIMO_FILAS: usize = 5000;
const FILAS_POR_TANDA: usize = 100;

#[derive(Debug, Deserialize, Clone)]
pub struct FilaImportada {
    /// Número de fila en el archivo, para decirle al usuario dónde mirar.
    pub fila: i64,
    #[serde(default)]
    pub codigo: String,
    #[serde(default)]
    pub nombre: String,
    pub precio: Option<f64>,
    /// None = el archivo no trae stock: un producto nuevo entra con 0 y a
    /// uno que ya existe no se le toca el stock.
    pub stock: Option<f64>,
    pub categoria: Option<String>,
    pub unidad: Option<String>,
    pub precio_compra: Option<f64>,
    pub stock_minimo: Option<f64>,
    pub descripcion: Option<String>,
    /// Datos del medicamento (solo con el módulo FICHA_MEDICAMENTO).
    #[serde(default)]
    pub ficha: Option<FichaImportada>,
    /// N.° de lote del empaque (opcional).
    #[serde(default)]
    pub lote: Option<String>,
    /// Fecha de vencimiento tal como vino ("31/12/2027", "2027-12-31",
    /// "12/2027", "dic-2027" o el número de fecha de Excel). Con ella el
    /// producto es perecible y el Stock de la fila es la cantidad de ese
    /// lote; el mismo código en varias filas = varios lotes.
    #[serde(default)]
    pub vencimiento: Option<String>,
    /// Ficha del repuesto (solo con el módulo FICHA_REPUESTO).
    #[serde(default)]
    pub repuesto: Option<crate::handlers::repuestos::RepuestoImportado>,
    /// Columna "Compatible con" (solo con el módulo COMPATIBILIDAD):
    /// "Toyota Hilux 2005-2015; Nissan Frontier 2010".
    #[serde(default)]
    pub compatible: Option<String>,
    /// Columnas "Precio 2" y "Precio 3" (solo con el módulo TRES_PRECIOS).
    #[serde(default)]
    pub precios: Option<crate::handlers::precios_venta::PreciosVenta>,
    /// Ficha del libro: autor, editorial, serie... (solo con el módulo FICHA_LIBRO).
    #[serde(default)]
    pub libro: Option<crate::handlers::libros::LibroImportado>,
    /// Tallas y colores (rubro ropa): el nombre del modelo, y la talla y el
    /// color de esta fila. Sin modelo, y sin talla ni color, es un producto normal.
    #[serde(default)]
    pub modelo: Option<String>,
    #[serde(default)]
    pub talla: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Importacion {
    pub filas: Vec<FilaImportada>,
    /// true = solo decir cómo quedaría (vista previa); no guarda nada.
    #[serde(default)]
    pub solo_revisar: bool,
    /// Qué hacer con los códigos que ya existen: "SALTAR" (por defecto),
    /// "ACTUALIZAR" (su precio y, si el archivo lo trae, su stock o sus lotes)
    /// o "ACTUALIZAR_TODO" (lo mismo, más nombre, descripción, categoría,
    /// unidad y stock mínimo: lo que traiga el archivo; una celda vacía o una
    /// columna que no se eligió no borra lo que el producto ya tenía).
    pub existentes: Option<String>,
    /// Categoría para las filas que no traen una.
    pub categoria_defecto: Option<String>,
    /// Unidad para las filas que no traen una.
    pub unidad_defecto: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct FilaRevisada {
    pub fila: i64,
    /// "LISTO" | "EXISTE" | "ERROR" | "LOTE" (otro lote del producto de una
    /// fila anterior: entra si entra ese producto).
    pub estado: &'static str,
    pub motivo: Option<String>,
    /// La categoría en la que quedaría.
    pub categoria: String,
    pub categoria_nueva: bool,
    /// Vencimiento ya leído ("2027-12-31"), para que se vea cómo se entendió.
    pub vencimiento: Option<String>,
    pub lote: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ResultadoImportacion {
    pub listos: usize,
    pub existentes: usize,
    pub errores: usize,
    /// Categorías que no existían y se crean con la importación.
    pub categorias_nuevas: Vec<String>,
    pub filas: Vec<FilaRevisada>,
    /// true si se guardó (solo_revisar = false y había algo que guardar).
    pub guardado: bool,
    pub creados: usize,
    pub actualizados: usize,
    /// Lotes de los productos nuevos.
    pub lotes_nuevos: usize,
    /// Lotes de los que ya existen (solo se cargan al elegir "Actualizar").
    pub lotes_existentes: usize,
    /// Lotes que se guardaron (nuevos o con su cantidad actualizada).
    pub lotes_guardados: usize,
}

type Resultado<T> = Result<Json<T>, (StatusCode, String)>;

fn e500<E: std::fmt::Display>(e: E) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}

fn malo<T: Into<String>>(mensaje: T) -> (StatusCode, String) {
    (StatusCode::BAD_REQUEST, mensaje.into())
}

/// Texto sin espacios de más.
fn limpio(texto: &str) -> String {
    texto.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Para comparar nombres sin que importen mayúsculas, tildes ni espacios:
/// "Polos", "polos" y " PÓLOS " son lo mismo.
pub fn clave(texto: &str) -> String {
    limpio(texto)
        .to_lowercase()
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'ä' | 'â' => 'a',
            'é' | 'è' | 'ë' | 'ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' => 'o',
            'ú' | 'ù' | 'ü' | 'û' => 'u',
            otro => otro,
        })
        .collect()
}

/// Un producto que ya está en la base.
#[derive(Clone, Copy)]
pub struct Existente {
    pub id: i64,
    /// Modelo al que pertenece (tallas y colores); None = producto normal.
    pub modelo_id: Option<i64>,
    pub activo: bool,
    /// Con vencimiento: su stock lo llevan los lotes, no se pisa.
    pub por_lotes: bool,
    pub stock: f64,
}

/// Nombre del modelo de una fila con tallas o colores (ropa). None = producto
/// normal: sin modelo, o con modelo pero sin talla ni color.
fn modelo_de_fila(f: &FilaImportada) -> Option<String> {
    let modelo = limpio(f.modelo.as_deref().unwrap_or(""));
    let talla = limpio(f.talla.as_deref().unwrap_or(""));
    let color = limpio(f.color.as_deref().unwrap_or(""));
    (!modelo.is_empty() && (!talla.is_empty() || !color.is_empty())).then_some(modelo)
}

/// Reglas de tallas y colores. Un modelo entra completo o no entra: si una de
/// sus filas tiene error, todas las de ese modelo quedan con error.
///
/// Cada talla y color lleva su propio código (es lo que identifica al producto),
/// así que el modelo se reconoce por su nombre y por los códigos que ya tiene:
/// - reimportar las tallas de un modelo que ya existe, con sus mismos códigos,
///   sirve para actualizar precio y stock (como cualquier otro producto);
/// - agregar tallas nuevas a un modelo existente NO se hace por importación
///   (se hace en Inventario, con "Editar modelo"), para no mezclar modelos.
fn errores_de_modelos(
    filas: &[FilaImportada],
    existentes: &HashMap<String, Existente>,
    modelos_existentes: &HashSet<String>,
    categoria_defecto: &str,
    unidad_defecto: &str,
) -> Vec<Option<String>> {
    let mut errores: Vec<Option<String>> = vec![None; filas.len()];
    let mut grupos: Vec<(String, Vec<usize>)> = Vec::new();
    let mut indice_de: HashMap<String, usize> = HashMap::new();
    for (i, f) in filas.iter().enumerate() {
        let talla = limpio(f.talla.as_deref().unwrap_or(""));
        let color = limpio(f.color.as_deref().unwrap_or(""));
        match modelo_de_fila(f) {
            Some(modelo) => {
                let g = *indice_de.entry(clave(&modelo)).or_insert_with(|| {
                    grupos.push((modelo.clone(), Vec::new()));
                    grupos.len() - 1
                });
                grupos[g].1.push(i);
            }
            None if !talla.is_empty() || !color.is_empty() => {
                errores[i] = Some("La talla o el color necesitan el Modelo (por ejemplo: Polo básico)".to_string());
            }
            None => {}
        }
    }

    for (nombre, idxs) in &grupos {
        let mut errs: Vec<(usize, String)> = Vec::new();
        let primera = &filas[idxs[0]];
        let categoria_de = |f: &FilaImportada| clave(&limpio(f.categoria.as_deref().filter(|c| !c.trim().is_empty()).unwrap_or(categoria_defecto)));
        let unidad_de = |f: &FilaImportada| {
            f.unidad.as_deref().map(|u| u.trim().to_uppercase()).filter(|u| !u.is_empty()).unwrap_or_else(|| unidad_defecto.to_uppercase())
        };
        let cat0 = categoria_de(primera);
        let uni0 = unidad_de(primera);

        if idxs.len() > MAXIMO_VARIANTES {
            errs.push((idxs[0], format!("El modelo \"{}\" tiene {} tallas y colores: el máximo es {}", nombre, idxs.len(), MAXIMO_VARIANTES)));
        }

        // ¿Los códigos del modelo ya existen? Todos del mismo modelo = actualizar.
        let ya: Vec<Option<Existente>> = idxs.iter().map(|&i| existentes.get(&clave(filas[i].codigo.trim())).copied()).collect();
        let algunos = ya.iter().filter(|e| e.is_some()).count();
        let mismo_modelo = match ya.first().copied().flatten().and_then(|e| e.modelo_id) {
            Some(id) => ya.iter().all(|e| e.and_then(|e| e.modelo_id) == Some(id)),
            None => false,
        };
        let actualiza = algunos == idxs.len() && mismo_modelo;

        if !actualiza {
            if algunos > 0 {
                errs.push((idxs[0], format!("Algunos códigos de \"{}\" ya existen en otro producto o modelo: cada talla y color lleva un código nuevo", nombre)));
            }
            if modelos_existentes.contains(&clave(nombre)) {
                errs.push((idxs[0], format!("Ya existe un modelo \"{}\". Para agregarle tallas, usa Inventario → Editar modelo; la importación no agrega tallas a un modelo existente", nombre)));
            }
        }

        let mut combinaciones: HashSet<(String, String)> = HashSet::new();
        let mut filas_de: HashMap<(String, String), i64> = HashMap::new();
        for &i in idxs {
            let f = &filas[i];
            let talla = limpio(f.talla.as_deref().unwrap_or(""));
            let color = limpio(f.color.as_deref().unwrap_or(""));
            if talla.chars().count() > 20 {
                errs.push((i, "La talla admite hasta 20 letras".to_string()));
            }
            if color.chars().count() > 30 {
                errs.push((i, "El color admite hasta 30 letras".to_string()));
            }
            let combinacion = (clave(&talla), clave(&color));
            if let Some(fila) = filas_de.get(&combinacion) {
                errs.push((i, format!("Esa talla y color ya están en la fila {} del mismo modelo", fila)));
            } else {
                filas_de.insert(combinacion.clone(), f.fila);
            }
            combinaciones.insert(combinacion);
            if categoria_de(f) != cat0 {
                errs.push((i, format!("Todas las tallas de \"{}\" deben tener la misma categoría", nombre)));
            }
            if unidad_de(f) != uni0 {
                errs.push((i, format!("Todas las tallas de \"{}\" deben tener la misma unidad", nombre)));
            }
            if f.vencimiento.as_deref().map(str::trim).is_some_and(|v| !v.is_empty()) {
                errs.push((i, "La ropa con tallas no lleva vencimiento: quita esa columna en esta fila".to_string()));
            }
            if f.lote.as_deref().map(str::trim).is_some_and(|l| !l.is_empty()) {
                errs.push((i, "La ropa con tallas no lleva lote: quita esa columna en esta fila".to_string()));
            }
        }

        let con_error = !errs.is_empty();
        for (i, e) in errs {
            if errores[i].is_none() {
                errores[i] = Some(e);
            }
        }
        if con_error {
            for &i in idxs {
                if errores[i].is_none() {
                    errores[i] = Some(format!("El modelo \"{}\" tiene un error en otra fila: se corrige todo el modelo", nombre));
                }
            }
        }
    }
    errores
}

/// Una fila ya revisada, con sus valores finales.
pub struct Revisada {
    pub fila: i64,
    pub estado: &'static str,
    pub motivo: Option<String>,
    pub codigo: String,
    pub nombre: String,
    pub descripcion: Option<String>,
    pub precio: f64,
    pub stock: Option<f64>,
    pub stock_minimo: f64,
    pub precio_compra: f64,
    pub unidad: String,
    /// Nombre de la categoría tal como quedará (la que ya existe, o la nueva).
    pub categoria: String,
    pub categoria_nueva: bool,
    pub existente: Option<Existente>,
    /// Ficha del medicamento (solo con el módulo y si la fila la trae).
    pub ficha: Option<Ficha>,
    /// El producto queda perecible (lleva lotes con vencimiento).
    pub perecible: bool,
    /// Lote de esta fila: (n.° de lote, vencimiento "AAAA-MM-DD"); la
    /// cantidad es `stock`.
    pub lote: Option<(Option<String>, String)>,
    /// Fila "LOTE": índice (en la lista revisada) de la fila de su producto.
    pub padre: Option<usize>,
    /// Tallas y colores: modelo al que pertenece (None = producto normal).
    pub modelo: Option<String>,
    pub talla: Option<String>,
    pub color: Option<String>,
}

const MESES: [(&str, u32); 14] = [
    ("ene", 1), ("jan", 1), ("feb", 2), ("mar", 3), ("abr", 4), ("apr", 4), ("may", 5),
    ("jun", 6), ("jul", 7), ("ago", 8), ("aug", 8), ("set", 9), ("sep", 9), ("oct", 10),
];
const MESES_FIN: [(&str, u32); 3] = [("nov", 11), ("dic", 12), ("dec", 12)];

fn ultimo_dia(anio: i32, mes: u32) -> Option<NaiveDate> {
    let (a, m) = if mes == 12 { (anio + 1, 1) } else { (anio, mes + 1) };
    NaiveDate::from_ymd_opt(a, m, 1).and_then(|d| d.pred_opt())
}

/// Fecha de vencimiento escrita como venga en un archivo:
/// "31/12/2027", "31-12-27", "2027-12-31", "2027-12-31 00:00:00",
/// "20271231", "12/2027" o "dic-2027" (sin día = último día del mes, como
/// se lee en los empaques) y el número de fecha de Excel (46752).
/// Día/mes/año como en Perú; solo si el segundo número pasa de 12 se
/// entiende mes/día. None si no es una fecha clara.
pub fn fecha_de_archivo(texto: &str) -> Option<NaiveDate> {
    let t = clave(texto);
    // "2027-12-31 00:00:00" / "2027-12-31T00:00:00"
    let t = match t.find(|c: char| c == ' ' || c == 't') {
        Some(i) if i >= 8 && t[..i].chars().all(|c| c.is_ascii_digit() || c == '-' || c == '/') => t[..i].to_string(),
        _ => t,
    };
    let anio_de = |a: &str| -> Option<i32> {
        let n: i32 = a.parse().ok()?;
        match a.len() {
            2 => Some(2000 + n),
            4 => Some(n),
            _ => None,
        }
    };
    let fecha = if !t.is_empty() && t.matches('.').count() <= 1 && t.chars().all(|c| c.is_ascii_digit() || c == '.') {
        // Número de Excel (días desde 1899-12-30) o "20271231".
        if t.len() == 8 && !t.contains('.') {
            NaiveDate::parse_from_str(&t, "%Y%m%d").ok()
        } else {
            let n: f64 = t.parse().ok()?;
            if !(20_000.0..=80_000.0).contains(&n) {
                return None;
            }
            NaiveDate::from_ymd_opt(1899, 12, 30)?.checked_add_signed(chrono::Duration::days(n.floor() as i64))
        }
    } else if t.chars().any(|c| c.is_alphabetic()) {
        // "dic-2027", "31 dic 2027", "diciembre 2027"
        let partes: Vec<&str> = t.split(|c: char| !c.is_alphanumeric()).filter(|p| !p.is_empty()).collect();
        let mes_de = |p: &str| MESES.iter().chain(MESES_FIN.iter()).find(|(m, _)| p.starts_with(m)).map(|(_, n)| *n);
        let (dia, mes, anio) = match partes.as_slice() {
            [m, a] => (None, mes_de(m)?, anio_de(a)?),
            [d, m, a] => (Some(d.parse::<u32>().ok()?), mes_de(m)?, anio_de(a)?),
            _ => return None,
        };
        match dia {
            Some(d) => NaiveDate::from_ymd_opt(anio, mes, d),
            None => ultimo_dia(anio, mes),
        }
    } else {
        let partes: Vec<&str> = t.split(|c| c == '/' || c == '-' || c == '.').collect();
        let numero = |p: &str| -> Option<u32> { if p.is_empty() || p.len() > 4 { None } else { p.parse().ok() } };
        match partes.as_slice() {
            [a, m, d] if a.len() == 4 => NaiveDate::from_ymd_opt(anio_de(a)?, numero(m)?, numero(d)?),
            [d, m, a] => {
                let (d, m) = (numero(d)?, numero(m)?);
                let (d, m) = if m > 12 && d <= 12 { (m, d) } else { (d, m) };
                NaiveDate::from_ymd_opt(anio_de(a)?, m, d)
            }
            [m, a] if a.len() == 4 => ultimo_dia(anio_de(a)?, numero(m)?),
            [a, m] if a.len() == 4 => ultimo_dia(anio_de(a)?, numero(m)?),
            _ => None,
        }
    }?;
    (2000..=2100).contains(&fecha.year()).then_some(fecha)
}

fn dia_mes_anio(fecha: &str) -> String {
    NaiveDate::parse_from_str(fecha, "%Y-%m-%d").map(|f| f.format("%d/%m/%Y").to_string()).unwrap_or_else(|_| fecha.to_string())
}

/// "Actualizar todo": lo que el archivo trae de un producto que ya existe,
/// además de precio y stock. `None` = no vino, se deja como estaba.
#[derive(Debug, Clone, PartialEq)]
pub struct CambiosTexto {
    pub id: i64,
    pub nombre: String,
    pub descripcion: Option<String>,
    pub categoria_id: Option<i64>,
    pub unidad: Option<String>,
    pub stock_minimo: Option<f64>,
}

/// Un solo UPDATE para una tanda: cada columna con `CASE id WHEN ? THEN ?
/// ... ELSE columna END`, así lo que no vino queda igual. Los ids son
/// números del propio sistema; los textos van como parámetros.
pub fn sql_actualizar_textos(tanda: &[CambiosTexto]) -> (String, Vec<libsql::Value>) {
    let mut valores: Vec<libsql::Value> = Vec::new();
    let mut columnas: Vec<String> = Vec::new();
    let mut columna = |nombre: &str, pares: Vec<(i64, libsql::Value)>, valores: &mut Vec<libsql::Value>| {
        if pares.is_empty() {
            return;
        }
        let mut casos = String::new();
        for (id, valor) in pares {
            valores.push(libsql::Value::Integer(id));
            valores.push(valor);
            casos.push_str(&format!(" WHEN ?{} THEN ?{}", valores.len() - 1, valores.len()));
        }
        columnas.push(format!("{0} = CASE id{1} ELSE {0} END", nombre, casos));
    };
    columna("nombre", tanda.iter().map(|c| (c.id, libsql::Value::Text(c.nombre.clone()))).collect(), &mut valores);
    columna(
        "descripcion",
        tanda.iter().filter_map(|c| c.descripcion.clone().map(|d| (c.id, libsql::Value::Text(d)))).collect(),
        &mut valores,
    );
    columna(
        "categoria_id",
        tanda.iter().filter_map(|c| c.categoria_id.map(|id| (c.id, libsql::Value::Integer(id)))).collect(),
        &mut valores,
    );
    columna(
        "unidad_medida",
        tanda.iter().filter_map(|c| c.unidad.clone().map(|u| (c.id, libsql::Value::Text(u)))).collect(),
        &mut valores,
    );
    columna(
        "stock_minimo",
        tanda.iter().filter_map(|c| c.stock_minimo.map(|m| (c.id, libsql::Value::Real(m)))).collect(),
        &mut valores,
    );
    let ids = tanda.iter().map(|c| c.id.to_string()).collect::<Vec<_>>().join(",");
    (
        format!(
            "UPDATE productos SET {}, fecha_actualizacion = datetime('now','localtime') WHERE id IN ({})",
            columnas.join(", "),
            ids
        ),
        valores,
    )
}

/// Revisa todas las filas sin tocar la base.
///
/// `categorias`: clave -> nombre de las que ya existen. `hoy`: "AAAA-MM-DD"
/// (Lima), para no cargar lotes ya vencidos.
#[allow(clippy::too_many_arguments)]
pub fn revisar(
    filas: &[FilaImportada],
    existentes: &HashMap<String, Existente>,
    categorias: &HashMap<String, String>,
    categoria_defecto: &str,
    unidad_defecto: &str,
    exige_precio_compra: bool,
    con_ficha: bool,
    hoy: &str,
    modelos_existentes: &HashSet<String>,
) -> Vec<Revisada> {
    let errores_modelo = errores_de_modelos(filas, existentes, modelos_existentes, categoria_defecto, unidad_defecto);
    // Primera fila en la que aparece cada código del archivo: (fila, índice, trae vencimiento).
    let mut vistos: HashMap<String, (i64, usize, bool)> = HashMap::new();
    // Lotes ya vistos de cada producto (índice de su fila): (n.° de lote, vencimiento, fila).
    let mut lotes_vistos: HashMap<usize, Vec<(Option<String>, String, i64)>> = HashMap::new();
    // Categorías nuevas: se usa el nombre tal como vino la primera vez.
    let mut nuevas: HashMap<String, String> = HashMap::new();
    let mut salida: Vec<Revisada> = Vec::with_capacity(filas.len());

    for (indice, f) in filas.iter().enumerate() {
        let codigo = limpio(&f.codigo);
        // Tallas y colores: el nombre de venta sale del modelo, la talla y el color.
        let modelo = modelo_de_fila(f);
        let talla = limpio(f.talla.as_deref().unwrap_or(""));
        let color = limpio(f.color.as_deref().unwrap_or(""));
        let (talla, color) = if modelo.is_some() { (talla, color) } else { (String::new(), String::new()) };
        let nombre = match &modelo {
            Some(m) => nombre_variante(m, &talla, &color),
            None => limpio(&f.nombre),
        };
        let descripcion = f.descripcion.as_deref().map(limpio).filter(|d| !d.is_empty());
        let precio = f.precio.unwrap_or(0.0);
        let stock_minimo = f.stock_minimo.unwrap_or(5.0);
        let precio_compra = f.precio_compra.unwrap_or(0.0);
        let unidad = f.unidad.as_deref().map(str::trim).filter(|u| !u.is_empty()).unwrap_or(unidad_defecto).to_uppercase();

        let numero_malo = |n: f64, tope: f64| !n.is_finite() || n < 0.0 || n >= tope;
        let clave_codigo = codigo.to_lowercase();
        let existente = existentes.get(&clave_codigo).copied();

        // Lote y vencimiento de la fila.
        let numero_lote = f.lote.as_deref().map(|l| limpio(l).to_uppercase()).filter(|l| !l.is_empty());
        let texto_vencimiento = f.vencimiento.as_deref().map(str::trim).filter(|v| !v.is_empty());
        let vencimiento: Result<Option<String>, String> = match texto_vencimiento {
            Some(t) => fecha_de_archivo(t)
                .map(|d| Some(d.format("%Y-%m-%d").to_string()))
                .ok_or_else(|| format!("Vencimiento no reconocido: \"{}\" (escríbelo como 31/12/2027)", t)),
            None => Ok(None),
        };
        let vence = vencimiento.clone().ok().flatten();
        let error_lote: Option<String> = if let Err(e) = &vencimiento {
            Some(e.clone())
        } else if numero_lote.as_ref().is_some_and(|l| l.chars().count() > 40) {
            Some("El n.° de lote es demasiado largo (máximo 40 letras)".to_string())
        } else if numero_lote.is_some() && vence.is_none() {
            Some(format!("Falta el vencimiento del lote {}", numero_lote.clone().unwrap_or_default()))
        } else if let Some(v) = &vence {
            if v.as_str() < hoy {
                Some(format!("Vencido el {}: un producto vencido no se carga al stock", dia_mes_anio(v)))
            } else if !f.stock.is_some_and(|s| s > 0.0) {
                Some("Falta la cantidad del lote (columna Stock)".to_string())
            } else {
                None
            }
        } else {
            None
        };

        // Un producto normal con código repetido puede ser otro lote; una talla
        // o color no: cada uno lleva su propio código.
        let repetido = if codigo.is_empty() || modelo.is_some() { None } else { vistos.get(&clave_codigo).copied() };
        let repetido_talla = if codigo.is_empty() || modelo.is_none() { None } else { vistos.get(&clave_codigo).copied() };

        // ---- Otra fila del mismo código: otro lote de ese producto.
        if let Some((fila_padre, padre, padre_con_vencimiento)) = repetido {
            let con_vencimiento = texto_vencimiento.is_some();
            let error = if !(padre_con_vencimiento && con_vencimiento) {
                Some(if padre_con_vencimiento {
                    format!("Código repetido en la fila {}: si es otro lote de ese producto, pon su vencimiento", fila_padre)
                } else {
                    format!("Código repetido en la fila {}", fila_padre)
                })
            } else if let Some(e) = error_lote {
                Some(e)
            } else if f.stock.map(|s| numero_malo(s, 1_000_000_000.0)).unwrap_or(false) {
                Some("La cantidad no puede ser negativa".to_string())
            } else {
                let v = vence.clone().unwrap_or_default();
                let previos = lotes_vistos.entry(padre).or_default();
                let choque = previos.iter().find(|(l, fecha, _)| (*l == numero_lote && *fecha == v) || (numero_lote.is_some() && *l == numero_lote));
                match choque {
                    Some((_, _, fila)) => Some(format!("Lote repetido: ya está en la fila {}", fila)),
                    None => {
                        previos.push((numero_lote.clone(), v, f.fila));
                        None
                    }
                }
            };
            let base = &salida[padre];
            salida.push(Revisada {
                fila: f.fila,
                estado: if error.is_some() { "ERROR" } else { "LOTE" },
                motivo: Some(error.unwrap_or_else(|| format!("Otro lote del producto de la fila {}", fila_padre))),
                codigo: base.codigo.clone(),
                nombre: base.nombre.clone(),
                descripcion: None,
                precio: base.precio,
                stock: f.stock,
                stock_minimo: base.stock_minimo,
                precio_compra: base.precio_compra,
                unidad: base.unidad.clone(),
                categoria: base.categoria.clone(),
                categoria_nueva: base.categoria_nueva,
                existente: base.existente,
                ficha: None,
                perecible: true,
                lote: vence.map(|v| (numero_lote, v)),
                padre: Some(padre),
                modelo: None,
                talla: None,
                color: None,
            });
            continue;
        }
        if !codigo.is_empty() {
            vistos.insert(clave_codigo.clone(), (f.fila, indice, texto_vencimiento.is_some()));
        }

        let pedida = f.categoria.as_deref().map(limpio).filter(|c| !c.is_empty()).unwrap_or_else(|| limpio(categoria_defecto));
        let clave_categoria = clave(&pedida);
        let (categoria, categoria_nueva) = match categorias.get(&clave_categoria) {
            Some(nombre) => (nombre.clone(), false),
            None => (nuevas.entry(clave_categoria).or_insert_with(|| pedida.clone()).clone(), true),
        };
        // Sin el módulo, lo que traiga el archivo de la ficha se ignora.
        let ficha = if con_ficha {
            f.ficha.as_ref().map(medicamentos::ficha_desde_importada).unwrap_or(Ok(None))
        } else {
            Ok(None)
        };
        let es_medicamento = matches!(ficha, Ok(Some(_)));
        // Un medicamento siempre va por lotes: su stock necesita vencimiento.
        let medicamento_sin_vencimiento = es_medicamento && vence.is_none() && f.stock.is_some_and(|s| s > 0.0);

        let error = if let Some(e) = errores_modelo[indice].clone() {
            Some(e)
        } else if let Some((fila_previa, _, _)) = repetido_talla {
            Some(format!("Código repetido en la fila {}: cada talla y color lleva su propio código", fila_previa))
        } else if codigo.is_empty() {
            Some("Falta el código".to_string())
        } else if codigo.chars().count() > 60 {
            Some("El código es demasiado largo (máximo 60 letras)".to_string())
        } else if nombre.is_empty() {
            Some("Falta el nombre".to_string())
        } else if nombre.chars().count() > 200 {
            Some("El nombre es demasiado largo (máximo 200 letras)".to_string())
        } else if f.precio.is_none() {
            Some("Falta el precio".to_string())
        } else if !precio.is_finite() || precio <= 0.0 || precio >= 10_000_000.0 {
            Some("El precio debe ser mayor a 0".to_string())
        } else if f.stock.map(|s| numero_malo(s, 1_000_000_000.0)).unwrap_or(false) {
            Some("El stock no puede ser negativo".to_string())
        } else if numero_malo(stock_minimo, 1_000_000_000.0) || numero_malo(precio_compra, 10_000_000.0) {
            Some("El stock mínimo y el precio de compra no pueden ser negativos".to_string())
        } else if !unidad_valida(&unidad) {
            Some(format!("Unidad no reconocida: {}", unidad))
        } else if categoria.chars().count() > 60 {
            Some("El nombre de la categoría es demasiado largo (máximo 60 letras)".to_string())
        } else if exige_precio_compra && existente.is_none() && !(precio_compra > 0.0) {
            Some("Falta el precio de compra (el reporte de ganancias está activo)".to_string())
        } else if let Err(e) = &ficha {
            Some(e.clone())
        } else if let Some(e) = error_lote {
            Some(e)
        } else if medicamento_sin_vencimiento {
            Some("Es medicamento: su stock necesita el vencimiento (y el n.° de lote)".to_string())
        } else {
            None
        };
        if error.is_none() {
            if let Some(v) = &vence {
                lotes_vistos.entry(indice).or_default().push((numero_lote.clone(), v.clone(), f.fila));
            }
        }

        let (estado, motivo) = match (error, existente) {
            (Some(e), _) => ("ERROR", Some(e)),
            (None, Some(e)) => {
                let mut texto = if e.activo { "Ya existe ese código".to_string() } else { "Ya existe ese código (producto desactivado)".to_string() };
                if e.por_lotes && vence.is_none() && f.stock.is_some_and(|s| s > 0.0) {
                    texto.push_str(" · su stock va por lotes: para cargarlo pon el vencimiento");
                }
                ("EXISTE", Some(texto))
            }
            (None, None) => ("LISTO", None),
        };

        salida.push(Revisada {
            fila: f.fila,
            estado,
            motivo,
            codigo,
            nombre,
            descripcion,
            precio,
            stock: f.stock,
            stock_minimo,
            precio_compra,
            unidad,
            categoria,
            categoria_nueva,
            existente,
            // Medicamento: perecible si es nuevo, o si ya existe y no le queda
            // stock sin lote (con stock suelto, pasa al cargar sus lotes).
            perecible: vence.is_some()
                || (es_medicamento
                    && match existente {
                        None => true,
                        Some(e) => e.por_lotes || f.stock.map(|s| s <= 0.0).unwrap_or(e.stock <= 0.0),
                    }),
            ficha: ficha.ok().flatten(),
            lote: vence.map(|v| (numero_lote, v)),
            padre: None,
            modelo: modelo.clone(),
            talla: if modelo.is_some() && !talla.is_empty() { Some(talla.clone()) } else { None },
            color: if modelo.is_some() && !color.is_empty() { Some(color.clone()) } else { None },
        });
    }

    // Un modelo entra completo: si una de sus tallas tiene error, ninguna entra.
    let con_error: HashSet<String> = salida.iter().filter(|r| r.estado == "ERROR").filter_map(|r| r.modelo.as_deref().map(clave)).collect();
    for r in salida.iter_mut() {
        if let Some(m) = r.modelo.as_deref() {
            if r.estado != "ERROR" && con_error.contains(&clave(m)) {
                r.estado = "ERROR";
                r.motivo = Some(format!("El modelo \"{}\" tiene un error en otra fila: se corrige todo el modelo", m));
            }
        }
    }

    // Un lote extra entra solo si entra su producto.
    for i in 0..salida.len() {
        if let Some(padre) = salida[i].padre {
            if salida[i].estado == "LOTE" && salida[padre].estado == "ERROR" {
                let fila = salida[padre].fila;
                salida[i].estado = "ERROR";
                salida[i].motivo = Some(format!("El producto de la fila {} tiene un error", fila));
            }
        }
    }
    salida
}

/// Un lote que entra con la importación.
pub struct LoteImportado {
    /// El producto que ya existía; None = uno nuevo (se busca por código).
    pub producto_id: Option<i64>,
    pub codigo: String,
    pub numero: Option<String>,
    /// "AAAA-MM-DD"
    pub vence: String,
    pub cantidad: f64,
}

/// Guarda los lotes: actualiza la cantidad del que ya existe (activo, mismo
/// n.° de lote y vencimiento) y crea los demás. Por tandas, dentro de la
/// transacción de la importación.
pub async fn guardar_lotes(conn: &libsql::Connection, lotes: &[LoteImportado]) -> Result<(), String> {
    const COLUMNAS: usize = 5;
    let ahora = tiempo::ahora_lima();
    for tanda in lotes.chunks(80) {
        let mut marcas = Vec::with_capacity(tanda.len());
        let mut valores: Vec<libsql::Value> = Vec::with_capacity(tanda.len() * COLUMNAS);
        for (i, l) in tanda.iter().enumerate() {
            let b = i * COLUMNAS;
            marcas.push(format!("({})", (1..=COLUMNAS).map(|n| format!("?{}", b + n)).collect::<Vec<_>>().join(", ")));
            valores.extend([
                l.producto_id.map(libsql::Value::Integer).unwrap_or(libsql::Value::Null),
                libsql::Value::Text(l.codigo.clone()),
                l.numero.clone().map(libsql::Value::Text).unwrap_or(libsql::Value::Null),
                libsql::Value::Text(l.vence.clone()),
                libsql::Value::Real(l.cantidad),
            ]);
        }
        let valores_cte = format!(
            "v(pid, codigo, numero, vence, cantidad) AS (VALUES {}),
             d AS (SELECT p.id AS producto_id, v.numero, v.vence, v.cantidad
                   FROM v JOIN productos p ON (v.pid IS NOT NULL AND p.id = v.pid) OR (v.pid IS NULL AND p.codigo = v.codigo))",
            marcas.join(", ")
        );
        // El mismo lote: activo, mismo vencimiento y mismo n.° (o ambos sin n.°).
        const MISMO: &str = "d.producto_id = l.producto_id AND d.vence = date(l.fecha_vencimiento)
                             AND COALESCE(d.numero, '') = COALESCE(l.numero_lote, '')";
        let actualizar = format!(
            "WITH {valores_cte}
             UPDATE lotes_producto AS l SET cantidad = (SELECT d.cantidad FROM d WHERE {MISMO})
             WHERE l.activo = 1
               AND EXISTS (SELECT 1 FROM d WHERE {MISMO})
               AND l.id = (SELECT MIN(x.id) FROM lotes_producto x
                           WHERE x.producto_id = l.producto_id AND x.activo = 1
                             AND date(x.fecha_vencimiento) = date(l.fecha_vencimiento)
                             AND COALESCE(x.numero_lote, '') = COALESCE(l.numero_lote, ''))"
        );
        conn.execute(&actualizar, libsql::params_from_iter(valores.clone()))
            .await
            .map_err(|e| format!("no se pudieron actualizar los lotes: {}", e))?;
        let crear = format!(
            "WITH {valores_cte}
             INSERT INTO lotes_producto (producto_id, cantidad, fecha_vencimiento, numero_lote, fecha_ingreso)
             SELECT d.producto_id, d.cantidad, d.vence, d.numero, '{ahora}' FROM d
             WHERE NOT EXISTS (SELECT 1 FROM lotes_producto l WHERE l.activo = 1 AND {MISMO})"
        );
        conn.execute(&crear, libsql::params_from_iter(valores))
            .await
            .map_err(|e| format!("no se pudieron guardar los lotes: {}", e))?;
    }
    Ok(())
}

/// POST /productos/importar
/// Lubricentro: lee la ficha del repuesto y la compatibilidad de cada fila
/// (una por fila, en el mismo orden que `revisadas`). Una fila con esos
/// datos mal escritos pasa a ERROR, como cualquier otro error del archivo.
/// Una fila vacía en esas columnas queda en None: no toca lo que ya había.
pub fn revisar_lubricentro(
    filas: &[FilaImportada],
    revisadas: &mut [Revisada],
    con_repuesto: bool,
    con_compatibilidad: bool,
) -> (
    Vec<Option<crate::handlers::repuestos::FichaRepuesto>>,
    Vec<Option<Vec<crate::handlers::compatibilidad::Compatibilidad>>>,
) {
    let mut fichas = vec![None; revisadas.len()];
    let mut listas = vec![None; revisadas.len()];
    if !con_repuesto && !con_compatibilidad {
        return (fichas, listas);
    }
    for (i, (f, r)) in filas.iter().zip(revisadas.iter_mut()).enumerate() {
        if r.padre.is_some() {
            continue;
        }
        let mut error: Option<String> = None;
        if con_repuesto {
            match f.repuesto.as_ref().map(crate::handlers::repuestos::ficha_desde_importada).unwrap_or(Ok(None)) {
                Ok(ficha) => fichas[i] = ficha,
                Err(e) => error = Some(e),
            }
        }
        if con_compatibilidad && error.is_none() {
            let texto = f.compatible.as_deref().unwrap_or("").trim();
            if !texto.is_empty() {
                match crate::handlers::compatibilidad::desde_texto(texto) {
                    Ok(lista) => listas[i] = Some(lista),
                    Err(e) => error = Some(e),
                }
            }
        }
        if let (Some(e), true) = (error, r.estado != "ERROR") {
            r.estado = "ERROR";
            r.motivo = Some(e);
        }
    }
    // Un lote extra entra solo si entra su producto.
    for i in 0..revisadas.len() {
        if let Some(padre) = revisadas[i].padre {
            if revisadas[i].estado == "LOTE" && revisadas[padre].estado == "ERROR" {
                let fila = revisadas[padre].fila;
                revisadas[i].estado = "ERROR";
                revisadas[i].motivo = Some(format!("El producto de la fila {} tiene un error", fila));
            }
        }
    }
    (fichas, listas)
}

/// código (en minúsculas) -> id, de los productos con esos códigos.
async fn ids_por_codigo(conn: &libsql::Connection, codigos: Vec<String>) -> Result<HashMap<String, i64>, String> {
    let mut ids = HashMap::new();
    for tanda in codigos.chunks(200) {
        let marcas: Vec<String> = (1..=tanda.len()).map(|n| format!("?{}", n)).collect();
        let mut filas = conn
            .query(
                &format!("SELECT id, codigo FROM productos WHERE codigo IN ({})", marcas.join(",")),
                libsql::params_from_iter(tanda.iter().cloned().map(libsql::Value::Text)),
            )
            .await
            .map_err(|e| format!("no se pudieron leer los productos nuevos: {}", e))?;
        while let Some(f) = filas.next().await.map_err(|e| e.to_string())? {
            ids.insert(f.get::<String>(1).unwrap_or_default().to_lowercase(), f.get::<i64>(0).unwrap_or_default());
        }
    }
    Ok(ids)
}

pub async fn importar_productos(
    Extension(tenant): Extension<Arc<TenantDb>>,
    Extension(claims): Extension<Claims>,
    Json(payload): Json<Importacion>,
) -> Resultado<ResultadoImportacion> {
    exigir_admin(&claims)?;
    if payload.filas.is_empty() {
        return Err(malo("El archivo no tiene productos."));
    }
    if payload.filas.len() > MAXIMO_FILAS {
        return Err(malo(format!(
            "El archivo trae {} filas y el máximo por importación es {}. Divídelo en partes.",
            payload.filas.len(),
            MAXIMO_FILAS
        )));
    }
    let (actualizar, actualizar_todo) = match payload.existentes.as_deref().unwrap_or("SALTAR") {
        "SALTAR" => (false, false),
        "ACTUALIZAR" => (true, false),
        "ACTUALIZAR_TODO" => (true, true),
        _ => return Err(malo("Opción no válida para los productos que ya existen.")),
    };
    let categoria_defecto = payload.categoria_defecto.as_deref().map(limpio).filter(|c| !c.is_empty()).unwrap_or_else(|| "General".to_string());
    let unidad_defecto = payload.unidad_defecto.as_deref().map(|u| u.trim().to_uppercase()).filter(|u| !u.is_empty()).unwrap_or_else(|| "UNIDAD".to_string());
    if !unidad_valida(&unidad_defecto) {
        return Err(malo(format!("Unidad no reconocida: {}", unidad_defecto)));
    }

    let conn = tenant.0.connect().map_err(e500)?;

    // Lo que ya hay: códigos de TODOS los productos (también los
    // desactivados: su código sigue ocupado) y las categorías.
    let mut existentes: HashMap<String, Existente> = HashMap::new();
    let mut maximo_id: i64 = 0;
    {
        let mut filas = conn
            .query("SELECT id, codigo, COALESCE(activo, 1), COALESCE(lleva_vencimiento, 0), CAST(COALESCE(stock, 0) AS REAL), COALESCE(modelo_id, 0) FROM productos", ())
            .await
            .map_err(e500)?;
        while let Some(f) = filas.next().await.map_err(e500)? {
            let id: i64 = f.get(0).unwrap_or_default();
            maximo_id = maximo_id.max(id);
            existentes.insert(
                f.get::<String>(1).unwrap_or_default().trim().to_lowercase(),
                Existente {
                    id,
                    modelo_id: Some(f.get::<i64>(5).unwrap_or(0)).filter(|m| *m > 0),
                    activo: f.get::<i64>(2).unwrap_or(1) == 1,
                    por_lotes: f.get::<i64>(3).unwrap_or(0) == 1,
                    stock: f.get::<f64>(4).unwrap_or(0.0),
                },
            );
        }
    }
    // clave -> (id, nombre, activa)
    let mut categorias_db: HashMap<String, (i64, String, bool)> = HashMap::new();
    {
        let mut filas = conn.query("SELECT id, nombre, COALESCE(activo, 1) FROM categorias", ()).await.map_err(e500)?;
        while let Some(f) = filas.next().await.map_err(e500)? {
            let nombre: String = f.get(1).unwrap_or_default();
            categorias_db.insert(clave(&nombre), (f.get(0).unwrap_or_default(), nombre, f.get::<i64>(2).unwrap_or(1) == 1));
        }
    }
    let nombres_categorias: HashMap<String, String> = categorias_db.iter().map(|(k, v)| (k.clone(), v.1.clone())).collect();
    let con_ganancias = ganancias::activo(&conn).await;
    // Ficha del medicamento: solo con el módulo encendido y la tabla lista
    // (migración 0034). Si el archivo la trae y la tabla no está, no se
    // importa nada en vez de perder esos datos.
    let con_ficha = crate::handlers::rubros::negocio(&conn).await.modulos.iter().any(|m| m == MODULO_FICHA_MEDICAMENTO);
    if con_ficha
        && payload.filas.iter().any(|f| f.ficha.is_some())
        && conn.query("SELECT 1 FROM producto_medicamento LIMIT 1", ()).await.is_err()
    {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            "La ficha del medicamento aún no está lista en este negocio. Intenta en unos minutos.".to_string(),
        ));
    }

    let hoy = tiempo::hoy_lima();
    // Nombres de modelos que ya existen (tallas y colores), para no mezclarlos.
    let mut modelos_existentes: HashSet<String> = HashSet::new();
    {
        let mut filas = conn
            .query("SELECT DISTINCT modelo_nombre FROM productos WHERE modelo_id IS NOT NULL AND modelo_nombre IS NOT NULL", ())
            .await
            .map_err(e500)?;
        while let Some(f) = filas.next().await.map_err(e500)? {
            modelos_existentes.insert(clave(&f.get::<String>(0).unwrap_or_default()));
        }
    }
    let mut revisadas = revisar(
        &payload.filas,
        &existentes,
        &nombres_categorias,
        &categoria_defecto,
        &unidad_defecto,
        con_ganancias,
        con_ficha,
        &hoy,
        &modelos_existentes,
    );

    // Lubricentro / Repuestos: ficha del repuesto y compatibilidades. Solo
    // con el módulo encendido y si el archivo trae esas columnas; si no, la
    // importación es exactamente la de siempre.
    let modulos = crate::handlers::rubros::negocio(&conn).await.modulos;
    let con_repuesto = modulos.iter().any(|m| m == crate::handlers::rubros::MODULO_FICHA_REPUESTO)
        && payload.filas.iter().any(|f| f.repuesto.is_some());
    let con_compatibilidad = modulos.iter().any(|m| m == crate::handlers::rubros::MODULO_COMPATIBILIDAD)
        && payload.filas.iter().any(|f| f.compatible.is_some());
    for (tabla, usar) in [("producto_repuesto", con_repuesto), ("producto_compatibilidad", con_compatibilidad)] {
        if usar && conn.query(&format!("SELECT 1 FROM {} LIMIT 1", tabla), ()).await.is_err() {
            return Err((
                StatusCode::SERVICE_UNAVAILABLE,
                "Los datos de repuestos aún no están listos en este negocio. Intenta en unos minutos.".to_string(),
            ));
        }
    }
    let (fichas_repuesto, compatibilidades) = revisar_lubricentro(&payload.filas, &mut revisadas, con_repuesto, con_compatibilidad);
    // Módulo "3 precios de venta": Precio 2 y 3 de cada fila (si el archivo los trae).
    let con_tres_precios = modulos.iter().any(|m| m == crate::handlers::rubros::MODULO_TRES_PRECIOS)
        && payload.filas.iter().any(|f| f.precios.is_some());
    let precios_extra = crate::handlers::precios_venta::revisar_importados(&payload.filas, &mut revisadas, con_tres_precios);
    // Librería: ficha del libro de cada fila (si el archivo trae autor, editorial...).
    let con_libro = modulos.iter().any(|m| m == crate::handlers::rubros::MODULO_FICHA_LIBRO)
        && payload.filas.iter().any(|f| f.libro.is_some());
    if con_libro && conn.query("SELECT 1 FROM producto_libro LIMIT 1", ()).await.is_err() {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            "La ficha del libro aún no está lista en este negocio. Intenta en unos minutos.".to_string(),
        ));
    }
    let fichas_libro = crate::handlers::libros::revisar_importados(&payload.filas, &mut revisadas, con_libro);

    let nuevos: Vec<&Revisada> = revisadas.iter().filter(|r| r.estado == "LISTO").collect();
    let a_actualizar: Vec<&Revisada> = if actualizar { revisadas.iter().filter(|r| r.estado == "EXISTE").collect() } else { Vec::new() };
    // Lotes: los de cada fila de producto y los de sus filas "LOTE".
    let estado_producto = |r: &Revisada| match r.padre {
        Some(p) => revisadas[p].estado,
        None => r.estado,
    };
    let con_lote = |estado: &str| revisadas.iter().filter(|r| r.lote.is_some() && r.estado != "ERROR" && estado_producto(r) == estado).count();
    let lotes_nuevos = con_lote("LISTO");
    let lotes_existentes = con_lote("EXISTE");
    let lotes_a_guardar: Vec<&Revisada> = revisadas
        .iter()
        .filter(|r| r.lote.is_some() && r.estado != "ERROR")
        .filter(|r| match estado_producto(r) {
            "LISTO" => true,
            "EXISTE" => actualizar,
            _ => false,
        })
        .collect();
    // "Actualizar todo": cada fila existente con su fila del archivo (revisar
    // devuelve una revisada por fila, en el mismo orden).
    let a_actualizar_todo: Vec<(&Revisada, &FilaImportada)> = if actualizar_todo {
        revisadas.iter().zip(payload.filas.iter()).filter(|(r, _)| r.estado == "EXISTE" && r.padre.is_none()).collect()
    } else {
        Vec::new()
    };
    // Categorías que el archivo pide de verdad (no la de por defecto).
    let pide_categoria = |f: &FilaImportada| f.categoria.as_deref().is_some_and(|c| !c.trim().is_empty());
    let mut categorias_nuevas: Vec<String> = Vec::new();
    let categorias_de_actualizar = a_actualizar_todo.iter().filter(|(r, f)| r.categoria_nueva && pide_categoria(f)).map(|(r, _)| *r);
    for r in nuevos.iter().copied().filter(|r| r.categoria_nueva).chain(categorias_de_actualizar) {
        if !categorias_nuevas.iter().any(|c| clave(c) == clave(&r.categoria)) {
            categorias_nuevas.push(r.categoria.clone());
        }
    }

    let mut resultado = ResultadoImportacion {
        listos: nuevos.len(),
        existentes: revisadas.iter().filter(|r| r.estado == "EXISTE").count(),
        errores: revisadas.iter().filter(|r| r.estado == "ERROR").count(),
        categorias_nuevas: categorias_nuevas.clone(),
        filas: revisadas
            .iter()
            .map(|r| FilaRevisada {
                fila: r.fila,
                estado: r.estado,
                motivo: r.motivo.clone(),
                categoria: r.categoria.clone(),
                categoria_nueva: r.categoria_nueva,
                vencimiento: r.lote.as_ref().map(|l| l.1.clone()),
                lote: r.lote.as_ref().and_then(|l| l.0.clone()),
            })
            .collect(),
        guardado: false,
        creados: 0,
        actualizados: 0,
        lotes_nuevos,
        lotes_existentes,
        lotes_guardados: 0,
    };

    if payload.solo_revisar || (nuevos.is_empty() && a_actualizar.is_empty()) {
        return Ok(Json(resultado));
    }

    // Reporte de ganancias encendido: se anota cómo estaban los productos
    // que se van a actualizar, para recalcular su costo promedio.
    let donde_actualizados = ganancias::Donde::Lista(a_actualizar.iter().filter_map(|r| r.existente.map(|e| e.id)).collect());
    let antes_ganancias = if con_ganancias && !a_actualizar.is_empty() {
        Some(ganancias::foto(&conn, &donde_actualizados).await)
    } else {
        None
    };

    // ---- Guardar: todo en una transacción ----
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await.map_err(e500)?;
    let guardar: Result<(), String> = async {
        // 1. Categorías que faltan (o que estaban desactivadas).
        let mut id_categoria: HashMap<String, i64> = categorias_db.iter().map(|(k, v)| (k.clone(), v.0)).collect();
        for nombre in &categorias_nuevas {
            tx.execute("INSERT INTO categorias (nombre) VALUES (?1)", libsql::params![nombre.clone()])
                .await
                .map_err(|e| format!("no se pudo crear la categoría \"{}\": {}", nombre, e))?;
            id_categoria.insert(clave(nombre), tx.last_insert_rowid());
        }
        let a_reactivar: Vec<i64> = nuevos
            .iter()
            .copied()
            .chain(a_actualizar_todo.iter().filter(|(_, f)| pide_categoria(f)).map(|(r, _)| *r))
            .filter_map(|r| categorias_db.get(&clave(&r.categoria)))
            .filter(|c| !c.2)
            .map(|c| c.0)
            .collect();
        if !a_reactivar.is_empty() {
            let lista = a_reactivar.iter().map(|id| id.to_string()).collect::<Vec<_>>().join(",");
            tx.execute(&format!("UPDATE categorias SET activo = 1 WHERE id IN ({})", lista), ())
                .await
                .map_err(|e| format!("no se pudo reactivar una categoría: {}", e))?;
        }

        // 2. Productos nuevos, por tandas. Las tallas y colores de un mismo
        //    modelo comparten modelo_id (el siguiente número libre).
        let maximo_modelo: i64 = {
            let mut filas = tx.query("SELECT COALESCE(MAX(modelo_id), 0) FROM productos", ()).await.map_err(|e| format!("no se pudo leer los modelos: {}", e))?;
            match filas.next().await.map_err(|e| format!("no se pudo leer los modelos: {}", e))? {
                Some(f) => f.get::<i64>(0).unwrap_or(0),
                None => 0,
            }
        };
        let mut modelo_ids: HashMap<String, i64> = HashMap::new();
        for r in nuevos.iter() {
            if let Some(m) = &r.modelo {
                let n = modelo_ids.len() as i64;
                modelo_ids.entry(clave(m)).or_insert(maximo_modelo + n + 1);
            }
        }
        const COLUMNAS: usize = 14;
        for tanda in nuevos.chunks(FILAS_POR_TANDA) {
            let mut marcas = Vec::with_capacity(tanda.len());
            let mut valores: Vec<libsql::Value> = Vec::with_capacity(tanda.len() * COLUMNAS);
            for (i, r) in tanda.iter().enumerate() {
                let b = i * COLUMNAS;
                marcas.push(format!("({})", (1..=COLUMNAS).map(|n| format!("?{}", b + n)).collect::<Vec<_>>().join(", ")));
                let categoria = *id_categoria.get(&clave(&r.categoria)).ok_or_else(|| format!("no se encontró la categoría \"{}\"", r.categoria))?;
                let modelo_id = r.modelo.as_deref().and_then(|m| modelo_ids.get(&clave(m)).copied());
                valores.extend([
                    libsql::Value::Text(r.codigo.clone()),
                    libsql::Value::Text(r.nombre.clone()),
                    r.descripcion.clone().map(libsql::Value::Text).unwrap_or(libsql::Value::Null),
                    libsql::Value::Real(r.precio),
                    // Perecible: su stock lo ponen los lotes (más abajo).
                    libsql::Value::Real(if r.perecible { 0.0 } else { r.stock.unwrap_or(0.0) }),
                    libsql::Value::Real(r.stock_minimo),
                    libsql::Value::Text(r.unidad.clone()),
                    libsql::Value::Integer(categoria),
                    libsql::Value::Real(r.precio_compra),
                    libsql::Value::Integer(if r.perecible { 1 } else { 0 }),
                    modelo_id.map(libsql::Value::Integer).unwrap_or(libsql::Value::Null),
                    r.modelo.clone().map(libsql::Value::Text).unwrap_or(libsql::Value::Null),
                    r.talla.clone().map(libsql::Value::Text).unwrap_or(libsql::Value::Null),
                    r.color.clone().map(libsql::Value::Text).unwrap_or(libsql::Value::Null),
                ]);
            }
            tx.execute(
                &format!(
                    "INSERT INTO productos (codigo, nombre, descripcion, precio, stock, stock_minimo, unidad_medida, categoria_id, precio_compra, lleva_vencimiento, modelo_id, modelo_nombre, talla, color)
                     VALUES {}",
                    marcas.join(", ")
                ),
                libsql::params_from_iter(valores),
            )
            .await
            .map_err(|e| format!("no se pudieron guardar los productos: {}", e))?;
        }

        // 3. Los que ya existían: precio y, si el archivo lo trae, stock y
        //    precio de compra. Si la fila trae vencimiento, el producto pasa a
        //    perecible y su stock lo ponen sus lotes. Solo números e ids: van
        //    directo en la sentencia.
        for tanda in a_actualizar.chunks(FILAS_POR_TANDA) {
            let mut sentencias = String::new();
            for r in tanda {
                let Some(e) = r.existente else { continue };
                let mut cambios = vec![format!("precio = {}", r.precio)];
                if r.perecible && !e.por_lotes {
                    cambios.push("lleva_vencimiento = 1".to_string());
                }
                if let (Some(stock), false, false) = (r.stock, e.por_lotes || r.perecible, r.lote.is_some()) {
                    cambios.push(format!("stock = {}", stock));
                } else if r.perecible && !e.por_lotes && r.lote.is_none() {
                    // Medicamento sin stock que pasa a perecible: queda en 0 hasta su primer lote.
                    cambios.push("stock = 0".to_string());
                }
                if r.precio_compra > 0.0 {
                    cambios.push(format!("precio_compra = {}", r.precio_compra));
                }
                sentencias.push_str(&format!(
                    "UPDATE productos SET {}, fecha_actualizacion = datetime('now','localtime') WHERE id = {};\n",
                    cambios.join(", "),
                    e.id
                ));
            }
            if !sentencias.is_empty() {
                tx.execute_batch(&sentencias).await.map_err(|e| format!("no se pudieron actualizar los productos: {}", e))?;
            }
        }

        // 3b. "Actualizar todo": nombre, descripción, categoría, unidad y stock
        //     mínimo de los que ya existían, solo lo que trae el archivo. Con
        //     parámetros (los nombres pueden traer comillas) y por tandas.
        if !a_actualizar_todo.is_empty() {
            let mut cambios: Vec<CambiosTexto> = Vec::with_capacity(a_actualizar_todo.len());
            for (r, f) in &a_actualizar_todo {
                let Some(e) = r.existente else { continue };
                let categoria_id = if pide_categoria(f) {
                    Some(*id_categoria.get(&clave(&r.categoria)).ok_or_else(|| format!("no se encontró la categoría \"{}\"", r.categoria))?)
                } else {
                    None
                };
                cambios.push(CambiosTexto {
                    id: e.id,
                    nombre: r.nombre.clone(),
                    descripcion: r.descripcion.clone(),
                    categoria_id,
                    unidad: f.unidad.as_ref().map(|_| r.unidad.clone()),
                    stock_minimo: f.stock_minimo.map(|_| r.stock_minimo),
                });
            }
            for tanda in cambios.chunks(FILAS_POR_TANDA) {
                let (sql, valores) = sql_actualizar_textos(tanda);
                tx.execute(&sql, libsql::params_from_iter(valores))
                    .await
                    .map_err(|e| format!("no se pudieron actualizar los nombres y datos de los productos: {}", e))?;
            }
        }

        // 4. Fichas de medicamento: las de los nuevos (por su código) y, al
        //    actualizar, las de los que ya existían (por su id).
        let fichas: Vec<(Option<i64>, String, Ficha)> = nuevos
            .iter()
            .chain(a_actualizar.iter())
            .filter_map(|r| r.ficha.clone().map(|f| (r.existente.map(|e| e.id), r.codigo.clone(), f)))
            .collect();
        if !fichas.is_empty() {
            medicamentos::guardar_varias(&tx, &fichas).await?;
        }

        // 4b. Lubricentro: ficha del repuesto y compatibilidades de los
        //     nuevos y, al actualizar, de los que ya existían. Una fila que no
        //     trae esos datos no toca lo que el producto ya tenía.
        if con_repuesto || con_compatibilidad {
            let guardar_fila = |r: &Revisada| r.padre.is_none() && (r.estado == "LISTO" || (actualizar && r.estado == "EXISTE"));
            let ids = ids_por_codigo(&tx, revisadas.iter().filter(|r| guardar_fila(r) && r.existente.is_none()).map(|r| r.codigo.clone()).collect()).await?;
            let id_de = |r: &Revisada| r.existente.map(|e| e.id).or_else(|| ids.get(&r.codigo.to_lowercase()).copied());
            let mut fichas: Vec<(i64, crate::handlers::repuestos::FichaRepuesto)> = revisadas
                .iter()
                .zip(fichas_repuesto.iter())
                .filter(|(r, _)| guardar_fila(r))
                .filter_map(|(r, f)| Some((id_de(r)?, f.clone()?)))
                .collect();
            // Al actualizar, lo que el archivo no trae no borra lo que el producto ya tenía.
            if actualizar && !fichas.is_empty() {
                let previas: std::collections::HashMap<i64, crate::handlers::repuestos::FichaRepuesto> =
                    crate::handlers::repuestos::leer_todas(&tx)
                        .await
                        .map_err(|(_, e)| e)?
                        .into_iter()
                        .filter_map(|f| Some((f.producto_id?, f)))
                        .collect();
                for (id, f) in fichas.iter_mut() {
                    if let Some(previa) = previas.get(id) {
                        *f = crate::handlers::repuestos::completar_con(f.clone(), previa);
                    }
                }
            }
            if !fichas.is_empty() {
                crate::handlers::repuestos::guardar_en(&tx, &fichas).await?;
            }
            let listas: Vec<(i64, Vec<crate::handlers::compatibilidad::Compatibilidad>)> = revisadas
                .iter()
                .zip(compatibilidades.iter())
                .filter(|(r, _)| guardar_fila(r))
                .filter_map(|(r, l)| Some((id_de(r)?, l.clone()?)))
                .collect();
            if !listas.is_empty() {
                crate::handlers::compatibilidad::guardar_en(&tx, &listas).await?;
            }
        }

        // 4c. Precio 2 y 3 (módulo "3 precios de venta"), igual que 4b.
        if con_tres_precios {
            let guardar_fila = |r: &Revisada| r.padre.is_none() && (r.estado == "LISTO" || (actualizar && r.estado == "EXISTE"));
            let ids = ids_por_codigo(&tx, revisadas.iter().filter(|r| guardar_fila(r) && r.existente.is_none()).map(|r| r.codigo.clone()).collect()).await?;
            let precios: Vec<(i64, crate::handlers::precios_venta::PreciosVenta)> = revisadas
                .iter()
                .zip(precios_extra.iter())
                .filter(|(r, _)| guardar_fila(r))
                .filter_map(|(r, p)| Some((r.existente.map(|e| e.id).or_else(|| ids.get(&r.codigo.to_lowercase()).copied())?, p.clone()?)))
                .collect();
            if !precios.is_empty() {
                crate::handlers::precios_venta::guardar_en(&tx, &precios).await?;
            }
        }

        // 4d. Ficha del libro (módulo "Ficha del libro"), igual que 4b.
        if con_libro {
            let guardar_fila = |r: &Revisada| r.padre.is_none() && (r.estado == "LISTO" || (actualizar && r.estado == "EXISTE"));
            let ids = ids_por_codigo(&tx, revisadas.iter().filter(|r| guardar_fila(r) && r.existente.is_none()).map(|r| r.codigo.clone()).collect()).await?;
            let fichas: Vec<(i64, crate::handlers::libros::FichaLibro)> = revisadas
                .iter()
                .zip(fichas_libro.iter())
                .filter(|(r, _)| guardar_fila(r))
                .filter_map(|(r, f)| Some((r.existente.map(|e| e.id).or_else(|| ids.get(&r.codigo.to_lowercase()).copied())?, f.clone()?)))
                .collect();
            if !fichas.is_empty() {
                crate::handlers::libros::guardar_en(&tx, &fichas).await?;
            }
        }

        // 5. Lotes con su vencimiento (el stock lo recalculan los triggers).
        //    Un lote que el producto ya tiene (mismo n.° y vencimiento) toma
        //    la cantidad del archivo en vez de duplicarse: importar dos veces
        //    el mismo archivo deja lo mismo.
        let lotes: Vec<LoteImportado> = lotes_a_guardar
            .iter()
            .filter_map(|r| {
                let (numero, vence) = r.lote.clone()?;
                Some(LoteImportado {
                    producto_id: r.existente.map(|e| e.id),
                    codigo: r.codigo.clone(),
                    numero,
                    vence,
                    cantidad: r.stock.unwrap_or(0.0),
                })
            })
            .collect();
        guardar_lotes(&tx, &lotes).await?;
        Ok(())
    }
    .await;

    match guardar {
        Ok(()) => tx.commit().await.map_err(|e| {
            (StatusCode::INTERNAL_SERVER_ERROR, format!("No se pudo confirmar la importación: {}. Revisa en Productos si entraron antes de repetirla.", e))
        })?,
        Err(e) => {
            let _ = tx.rollback().await;
            return Err((StatusCode::INTERNAL_SERVER_ERROR, format!("No se importó nada: {}.", e)));
        }
    }

    // Reporte de ganancias: el costo de lo nuevo arranca en su precio de
    // compra; lo actualizado se promedia. El stock que se carga ya estaba en
    // la tienda, así que no se anota como compra del mes.
    if con_ganancias {
        let _ = conn
            .execute(
                &format!("UPDATE productos SET costo_promedio = precio_compra WHERE id > {} AND precio_compra > 0 AND costo_promedio IS NULL", maximo_id),
                (),
            )
            .await;
        if let Some(antes) = &antes_ganancias {
            ganancias::conciliar_con(&conn, antes, &donde_actualizados, "IMPORTACION", None, true, false).await;
        }
    }

    resultado.guardado = true;
    resultado.creados = nuevos.len();
    resultado.actualizados = a_actualizar.len();
    resultado.lotes_guardados = lotes_a_guardar.len();
    Ok(Json(resultado))
}

#[cfg(test)]
mod pruebas {
    use super::*;

    fn f(fecha: &str) -> Option<String> {
        fecha_de_archivo(fecha).map(|d| d.format("%Y-%m-%d").to_string())
    }

    #[test]
    fn lee_las_fechas_de_vencimiento() {
        assert_eq!(f("31/12/2027").as_deref(), Some("2027-12-31"));
        assert_eq!(f("31-12-27").as_deref(), Some("2027-12-31"));
        assert_eq!(f("5.3.2028").as_deref(), Some("2028-03-05"));
        assert_eq!(f("2027-12-31").as_deref(), Some("2027-12-31"));
        assert_eq!(f("2027/02/01").as_deref(), Some("2027-02-01"));
        assert_eq!(f("2027-12-31 00:00:00").as_deref(), Some("2027-12-31"));
        assert_eq!(f("2027-12-31T00:00:00").as_deref(), Some("2027-12-31"));
        assert_eq!(f("20271231").as_deref(), Some("2027-12-31"));
        // Mes y año: último día del mes (así se lee en los empaques).
        assert_eq!(f("12/2027").as_deref(), Some("2027-12-31"));
        assert_eq!(f("02-2028").as_deref(), Some("2028-02-29"));
        assert_eq!(f("2027-11").as_deref(), Some("2027-11-30"));
        assert_eq!(f("DIC-2027").as_deref(), Some("2027-12-31"));
        assert_eq!(f("Set 2027").as_deref(), Some("2027-09-30"));
        assert_eq!(f("diciembre 2027").as_deref(), Some("2027-12-31"));
        assert_eq!(f("15 feb 2028").as_deref(), Some("2028-02-15"));
        // Número de fecha de Excel.
        assert_eq!(f("46752").as_deref(), Some("2027-12-31"));
        // Mes/día solo si no hay otra lectura posible.
        assert_eq!(f("12/31/2027").as_deref(), Some("2027-12-31"));
        assert_eq!(f("03/04/2027").as_deref(), Some("2027-04-03"));
        // Lo que no es una fecha clara.
        for malo in ["", "hola", "31/02/2027", "13/13/2027", "12/27", "1500", "2027", "31/12/1999", "32-01-2027"] {
            assert_eq!(f(malo), None, "{malo}");
        }
    }

    fn fila(n: i64, codigo: &str, stock: Option<f64>, lote: Option<&str>, vence: Option<&str>) -> FilaImportada {
        FilaImportada {
            fila: n,
            codigo: codigo.into(),
            nombre: format!("Producto {codigo}"),
            precio: Some(2.0),
            stock,
            categoria: None,
            unidad: None,
            precio_compra: None,
            stock_minimo: None,
            descripcion: None,
            ficha: None,
            lote: lote.map(Into::into),
            modelo: None,
            talla: None,
            color: None,
            vencimiento: vence.map(Into::into),
            repuesto: None,
            compatible: None,
            precios: None,
            libro: None,
        }
    }

    #[test]
    fn repuesto_y_compatibilidad_del_archivo() {
        use crate::handlers::repuestos::RepuestoImportado;
        let mut a = fila(2, "FIL-1", Some(4.0), None, None);
        a.repuesto = Some(RepuestoImportado { marca: Some("Wix".into()), codigos_alternos: Some("PH3614".into()), ..Default::default() });
        a.compatible = Some("Toyota Hilux 2005-2015".into());
        let mut b = fila(3, "FIL-2", None, None, None);
        b.repuesto = Some(RepuestoImportado { garantia: Some("para siempre".into()), ..Default::default() });
        let mut c = fila(4, "FIL-3", None, None, None);
        c.compatible = Some("Toyota Corolla 1800".into());
        let d = fila(5, "ACE-1", None, None, None);
        let filas = vec![a, b, c, d];
        let mut r = revisar_simple(&filas, &HashMap::new(), false);
        let (fichas, listas) = revisar_lubricentro(&filas, &mut r, true, true);
        assert_eq!(r[0].estado, "LISTO");
        assert_eq!(fichas[0].as_ref().unwrap().codigos.len(), 1);
        assert_eq!(listas[0].as_ref().unwrap()[0].modelo.as_deref(), Some("Hilux"));
        assert_eq!(r[1].estado, "ERROR");
        assert!(r[1].motivo.as_deref().unwrap().starts_with("Garantía"));
        assert_eq!(r[2].estado, "ERROR");
        // Sin datos de repuesto: producto común, nada que tocar.
        assert_eq!((r[3].estado, fichas[3].is_none(), listas[3].is_none()), ("LISTO", true, true));
        // Sin los módulos, el archivo se revisa como siempre.
        let mut r2 = revisar_simple(&filas, &HashMap::new(), false);
        let (f2, l2) = revisar_lubricentro(&filas, &mut r2, false, false);
        assert!(r2.iter().all(|x| x.estado == "LISTO") && f2.iter().all(Option::is_none) && l2.iter().all(Option::is_none));
    }

    fn revisar_simple(filas: &[FilaImportada], existentes: &HashMap<String, Existente>, con_ficha: bool) -> Vec<Revisada> {
        revisar(filas, existentes, &HashMap::new(), "General", "UNIDAD", false, con_ficha, "2026-10-17", &HashSet::new())
    }

    #[test]
    fn varias_filas_del_mismo_codigo_son_varios_lotes() {
        let filas = vec![
            fila(2, "A", Some(10.0), Some("l1"), Some("30/06/2027")),
            fila(3, "A", Some(4.0), Some("L2"), Some("12/2027")),
            fila(4, "A", Some(1.0), None, Some("2028-01-31")),
            fila(5, "A", Some(1.0), Some("L1"), Some("31/07/2027")), // mismo n.° con otra fecha
            fila(6, "A", Some(2.0), None, None),                     // sin vencimiento: repetido
            fila(7, "A", None, Some("L9"), Some("31/12/2027")),      // sin cantidad
            fila(8, "A", Some(2.0), Some("L8"), Some("01/01/2026")), // vencido
        ];
        let r = revisar_simple(&filas, &HashMap::new(), false);
        assert_eq!(r[0].estado, "LISTO");
        assert!(r[0].perecible);
        assert_eq!(r[0].lote, Some((Some("L1".into()), "2027-06-30".into())));
        assert_eq!((r[1].estado, r[1].padre), ("LOTE", Some(0)));
        assert_eq!(r[1].lote, Some((Some("L2".into()), "2027-12-31".into())));
        assert_eq!(r[2].estado, "LOTE");
        assert_eq!(r[3].estado, "ERROR");
        assert!(r[3].motivo.as_deref().unwrap().contains("fila 2"));
        assert_eq!(r[4].estado, "ERROR");
        assert!(r[4].motivo.as_deref().unwrap().contains("pon su vencimiento"));
        assert!(r[5].motivo.as_deref().unwrap().contains("cantidad"));
        assert!(r[6].motivo.as_deref().unwrap().contains("Vencido el 01/01/2026"));
    }

    #[test]
    fn sin_vencimiento_el_codigo_repetido_sigue_siendo_error() {
        let filas = vec![fila(2, "B", Some(3.0), None, None), fila(3, "B", Some(3.0), None, Some("31/12/2027"))];
        let r = revisar_simple(&filas, &HashMap::new(), false);
        assert_eq!(r[0].estado, "LISTO");
        assert!(!r[0].perecible);
        assert_eq!(r[1].estado, "ERROR");
        assert_eq!(r[1].motivo.as_deref(), Some("Código repetido en la fila 2"));
    }

    #[test]
    fn el_lote_extra_sigue_a_su_producto() {
        let mut malo = fila(2, "C", Some(3.0), Some("L1"), Some("31/12/2027"));
        malo.precio = None;
        let filas = vec![malo, fila(3, "C", Some(3.0), Some("L2"), Some("31/12/2028"))];
        let r = revisar_simple(&filas, &HashMap::new(), false);
        assert_eq!(r[0].estado, "ERROR");
        assert_eq!(r[1].estado, "ERROR");
        assert_eq!(r[1].motivo.as_deref(), Some("El producto de la fila 2 tiene un error"));
        // Lote sin vencimiento y vencimiento ilegible.
        let r = revisar_simple(&[fila(2, "D", Some(1.0), Some("L1"), None), fila(3, "E", Some(1.0), None, Some("pronto"))], &HashMap::new(), false);
        assert_eq!(r[0].motivo.as_deref(), Some("Falta el vencimiento del lote L1"));
        assert!(r[1].motivo.as_deref().unwrap().starts_with("Vencimiento no reconocido"));
    }

    #[test]
    fn los_lotes_de_un_producto_que_ya_existe() {
        let mut existentes = HashMap::new();
        existentes.insert("x".to_string(), Existente { id: 7, modelo_id: None, activo: true, por_lotes: true, stock: 3.0 });
        let filas = vec![
            fila(2, "X", Some(5.0), Some("L1"), Some("31/12/2027")),
            fila(3, "X", Some(2.0), Some("L2"), Some("31/12/2028")),
        ];
        let r = revisar_simple(&filas, &existentes, false);
        assert_eq!(r[0].estado, "EXISTE");
        assert_eq!(r[1].estado, "LOTE");
        assert_eq!(r[1].existente.map(|e| e.id), Some(7));
        // Perecible sin vencimiento en el archivo: se avisa que su stock no se carga así.
        let r = revisar_simple(&[fila(2, "X", Some(5.0), None, None)], &existentes, false);
        assert!(r[0].motivo.as_deref().unwrap().contains("va por lotes"));
        // Con stock 0 no hay nada que cargar: no se avisa.
        let r = revisar_simple(&[fila(2, "X", Some(0.0), None, None)], &existentes, false);
        assert_eq!(r[0].motivo.as_deref(), Some("Ya existe ese código"));
    }

    #[test]
    fn un_medicamento_con_stock_necesita_vencimiento() {
        let ficha = FichaImportada { principio_activo: Some("Paracetamol".into()), ..Default::default() };
        let mut con_stock = fila(2, "M1", Some(10.0), None, None);
        con_stock.ficha = Some(ficha.clone());
        let mut sin_stock = fila(3, "M2", None, None, None);
        sin_stock.ficha = Some(ficha.clone());
        let mut con_lote = fila(4, "M3", Some(10.0), Some("A1"), Some("31/12/2027"));
        con_lote.ficha = Some(ficha);
        let r = revisar_simple(&[con_stock.clone(), sin_stock, con_lote], &HashMap::new(), true);
        assert_eq!(r[0].estado, "ERROR");
        assert!(r[0].motivo.as_deref().unwrap().starts_with("Es medicamento"));
        // Sin stock entra igual, ya como perecible (sus compras pedirán vencimiento).
        assert_eq!((r[1].estado, r[1].perecible), ("LISTO", true));
        assert_eq!((r[2].estado, r[2].perecible), ("LISTO", true));
        // Uno que ya existe: pasa a perecible solo si no le queda stock suelto.
        let mut existentes = HashMap::new();
        existentes.insert("m1".to_string(), Existente { id: 1, modelo_id: None, activo: true, por_lotes: false, stock: 0.0 });
        existentes.insert("m2".to_string(), Existente { id: 2, modelo_id: None, activo: true, por_lotes: false, stock: 8.0 });
        let mut cero = con_stock.clone();
        cero.stock = Some(0.0);
        let mut m2 = cero.clone();
        m2.codigo = "M2".into();
        m2.stock = None;
        let r = revisar_simple(&[cero, m2], &existentes, true);
        assert_eq!((r[0].estado, r[0].perecible), ("EXISTE", true));
        assert_eq!((r[1].estado, r[1].perecible), ("EXISTE", false));
        // Sin el módulo la ficha no cuenta y no se exige nada.
        let r = revisar_simple(&[con_stock], &HashMap::new(), false);
        assert_eq!((r[0].estado, r[0].perecible), ("LISTO", false));
    }
}

#[cfg(test)]
mod pruebas_tallas {
    use super::*;

    fn base(n: i64, codigo: &str, modelo: Option<&str>, talla: Option<&str>, color: Option<&str>) -> FilaImportada {
        FilaImportada {
            fila: n,
            codigo: codigo.into(),
            nombre: format!("Producto {codigo}"),
            precio: Some(20.0),
            stock: Some(3.0),
            categoria: Some("Ropa".into()),
            unidad: None,
            precio_compra: None,
            stock_minimo: None,
            descripcion: None,
            ficha: None,
            lote: None,
            modelo: modelo.map(Into::into),
            talla: talla.map(Into::into),
            color: color.map(Into::into),
            vencimiento: None,
            repuesto: None,
            compatible: None,
            precios: None,
            libro: None,
        }
    }

    fn correr(filas: &[FilaImportada], existentes: &HashMap<String, Existente>, modelos: &[&str]) -> Vec<Revisada> {
        let modelos: HashSet<String> = modelos.iter().map(|m| clave(m)).collect();
        revisar(filas, existentes, &HashMap::new(), "General", "UNIDAD", false, false, "2026-12-07", &modelos)
    }

    fn motivo(r: &Revisada) -> &str {
        r.motivo.as_deref().unwrap_or("")
    }

    #[test]
    fn producto_sin_tallas_se_carga_como_normal() {
        // Modelo vacío, o modelo sin talla ni color: es un producto cualquiera.
        let filas = vec![base(2, "A1", None, None, None), base(3, "A2", Some("Gorra"), None, None)];
        let r = correr(&filas, &HashMap::new(), &[]);
        assert!(r.iter().all(|x| x.estado == "LISTO"), "{:?}", r.iter().map(|x| (x.estado, motivo(x))).collect::<Vec<_>>());
        assert_eq!(r[0].nombre, "Producto A1");
    }

    #[test]
    fn tallas_crean_el_modelo_con_su_nombre_de_variante() {
        let filas = vec![
            base(2, "P-S-N", Some("Polo básico"), Some("S"), Some("Negro")),
            base(3, "P-M-N", Some("Polo básico"), Some("M"), Some("Negro")),
        ];
        let r = correr(&filas, &HashMap::new(), &[]);
        assert!(r.iter().all(|x| x.estado == "LISTO"), "{:?}", r.iter().map(|x| motivo(x)).collect::<Vec<_>>());
        assert_eq!(r[0].nombre, nombre_variante("Polo básico", "S", "Negro"));
        assert_eq!(r[1].modelo.as_deref(), Some("Polo básico"));
    }

    #[test]
    fn talla_sin_modelo_es_error() {
        let filas = vec![base(2, "X1", None, Some("M"), None)];
        let r = correr(&filas, &HashMap::new(), &[]);
        assert_eq!(r[0].estado, "ERROR");
        assert!(motivo(&r[0]).starts_with("La talla o el color necesitan el Modelo"));
    }

    #[test]
    fn modelo_que_ya_existe_se_rechaza_con_indicacion() {
        let filas = vec![base(2, "P-S", Some("Polo básico"), Some("S"), None)];
        let r = correr(&filas, &HashMap::new(), &["polo básico"]);
        assert_eq!(r[0].estado, "ERROR");
        assert!(motivo(&r[0]).contains("Editar modelo"), "{}", motivo(&r[0]));
    }

    #[test]
    fn talla_y_color_repetidos_en_el_mismo_modelo() {
        let filas = vec![
            base(2, "P-1", Some("Polo"), Some("M"), Some("Rojo")),
            base(3, "P-2", Some("Polo"), Some("m"), Some("ROJO")),
        ];
        let r = correr(&filas, &HashMap::new(), &[]);
        assert!(r.iter().all(|x| x.estado == "ERROR"));
        assert!(motivo(&r[1]).contains("ya están en la fila 2"), "{}", motivo(&r[1]));
    }

    #[test]
    fn categoria_distinta_dentro_del_modelo_es_error() {
        let mut otra = base(3, "P-M", Some("Polo"), Some("M"), None);
        otra.categoria = Some("Calzado".into());
        let filas = vec![base(2, "P-S", Some("Polo"), Some("S"), None), otra];
        let r = correr(&filas, &HashMap::new(), &[]);
        assert!(r.iter().all(|x| x.estado == "ERROR"));
    }

    #[test]
    fn vencimiento_o_lote_en_ropa_con_tallas_es_error() {
        let mut con_venc = base(2, "P-S", Some("Polo"), Some("S"), None);
        con_venc.vencimiento = Some("31/12/2027".into());
        let r = correr(&[con_venc, base(3, "P-M", Some("Polo"), Some("M"), None)], &HashMap::new(), &[]);
        assert!(r.iter().all(|x| x.estado == "ERROR"));
        assert!(motivo(&r[0]).contains("no lleva vencimiento"), "{}", motivo(&r[0]));

        let mut con_lote = base(2, "P-S", Some("Polo"), Some("S"), None);
        con_lote.lote = Some("L1".into());
        let r = correr(&[con_lote], &HashMap::new(), &[]);
        assert!(motivo(&r[0]).contains("no lleva lote"), "{}", motivo(&r[0]));
    }

    #[test]
    fn una_fila_mala_invalida_todo_el_modelo_y_no_los_demas() {
        let mut mala = base(3, "P-M", Some("Polo"), Some("M"), None);
        mala.vencimiento = Some("31/12/2027".into());
        let filas = vec![
            base(2, "P-S", Some("Polo"), Some("S"), None),
            mala,
            base(4, "P-L", Some("Polo"), Some("L"), None),
            base(5, "GORRA", Some("Gorra"), Some("Única"), None),
        ];
        let r = correr(&filas, &HashMap::new(), &[]);
        assert_eq!(r.iter().filter(|x| x.estado == "ERROR").count(), 3);
        assert_eq!(r[3].estado, "LISTO");
    }

    #[test]
    fn reimportar_tallas_existentes_del_mismo_modelo_actualiza() {
        let mut existentes = HashMap::new();
        existentes.insert("p-s".to_string(), Existente { id: 1, modelo_id: Some(9), activo: true, por_lotes: false, stock: 2.0 });
        existentes.insert("p-m".to_string(), Existente { id: 2, modelo_id: Some(9), activo: true, por_lotes: false, stock: 4.0 });
        let filas = vec![base(2, "P-S", Some("Polo"), Some("S"), None), base(3, "P-M", Some("Polo"), Some("M"), None)];
        let r = correr(&filas, &existentes, &["Polo"]);
        assert!(r.iter().all(|x| x.estado != "ERROR"), "{:?}", r.iter().map(|x| motivo(x)).collect::<Vec<_>>());
    }

    #[test]
    fn codigos_mezclados_entre_existentes_y_nuevos_es_error() {
        let mut existentes = HashMap::new();
        existentes.insert("p-s".to_string(), Existente { id: 1, modelo_id: Some(9), activo: true, por_lotes: false, stock: 2.0 });
        let filas = vec![base(2, "P-S", Some("Polo"), Some("S"), None), base(3, "P-XL", Some("Polo"), Some("XL"), None)];
        let r = correr(&filas, &existentes, &[]);
        assert!(r.iter().all(|x| x.estado == "ERROR"));
        assert!(motivo(&r[0]).contains("cada talla y color lleva un código nuevo"), "{}", motivo(&r[0]));
    }

    #[test]
    fn mas_tallas_del_maximo_es_error() {
        let filas: Vec<FilaImportada> = (0..=MAXIMO_VARIANTES as i64)
            .map(|i| base(i + 2, &format!("B-{i}"), Some("Bufanda"), Some(&format!("T{i}")), None))
            .collect();
        let r = correr(&filas, &HashMap::new(), &[]);
        assert!(r.iter().all(|x| x.estado == "ERROR"));
        assert!(motivo(&r[0]).contains("el máximo es"), "{}", motivo(&r[0]));
    }
}
