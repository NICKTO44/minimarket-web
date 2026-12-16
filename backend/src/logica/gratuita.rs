//! Transferencia gratuita (módulo VENTA_GRATUITA): obsequios a clientes y
//! entregas a trabajadores (retiro de bienes).
//!
//! Para SUNAT es un comprobante como cualquier otro, pero:
//! - cada línea lleva el código de afectación del catálogo 07 que eligió el
//!   negocio (13 = Gravado – Retiro, 16 = Gravado – Retiro por entrega a
//!   trabajadores, etc.);
//! - el cliente paga S/ 0: el precio de la línea es 0 y se declara su valor
//!   referencial (el precio normal del producto, sin IGV);
//! - el IGV del retiro lo asume el negocio: va en el total de operaciones
//!   gratuitas, no en el importe a pagar;
//! - lleva la leyenda 1002 "TRANSFERENCIA GRATUITA ...".
//!
//! En la venta (detalles_venta) se guarda como precio unitario el valor
//! referencial con IGV y el total de cada línea en 0. Aquí no hay base de
//! datos: solo los códigos y el cálculo, para poder probarlos.

use crate::logica::igv::round2;

/// Código de la leyenda (catálogo 52).
pub const CODIGO_LEYENDA: &str = "1002";
/// Texto de la leyenda en el XML y en el comprobante impreso.
pub const LEYENDA: &str = "TRANSFERENCIA GRATUITA DE UN BIEN Y/O SERVICIO PRESTADO GRATUITAMENTE";

/// Motivos que se pueden elegir al vender: (código del catálogo 07, nombre
/// corto para la pantalla). Solo los gravados: el módulo es para retirar
/// mercadería gravada (licorería, bodega...).
pub const MOTIVOS: &[(&str, &str)] = &[
    ("13", "Obsequio a clientes (Retiro)"),
    ("16", "Entrega a trabajadores"),
    ("11", "Retiro por premio"),
    ("12", "Retiro por donación"),
    ("14", "Retiro por publicidad"),
    ("15", "Bonificación"),
];

/// El código guardado si es uno de los permitidos (con espacios quitados).
pub fn motivo_valido(codigo: &str) -> Option<&'static str> {
    let c = codigo.trim();
    MOTIVOS.iter().find(|(m, _)| *m == c).map(|(m, _)| *m)
}

/// Nombre del motivo para mostrarlo ("Obsequio a clientes (Retiro)").
pub fn nombre_motivo(codigo: &str) -> &'static str {
    MOTIVOS.iter().find(|(m, _)| *m == codigo.trim()).map(|(_, n)| *n).unwrap_or("Transferencia gratuita")
}

/// Una línea gratuita: lo que va al XML.
#[derive(Debug, Clone, PartialEq)]
pub struct LineaGratuita {
    /// Valor unitario referencial sin IGV.
    pub valor_unitario: f64,
    /// Cantidad × valor unitario (base del IGV), al céntimo.
    pub valor_venta: f64,
    /// IGV de la línea (lo asume el negocio).
    pub igv: f64,
}

/// Línea gratuita a partir del valor referencial CON IGV (el precio normal
/// del producto) y la cantidad.
pub fn linea(cantidad: f64, precio_referencial: f64, tasa: f64) -> LineaGratuita {
    let valor_unitario = precio_referencial / (1.0 + tasa / 100.0);
    let valor_venta = round2(cantidad * valor_unitario);
    let igv = round2(cantidad * precio_referencial - valor_venta);
    LineaGratuita { valor_unitario, valor_venta, igv }
}

// ---------------------------------------------------------------------------
// Regalo dentro de una venta normal (vaso o bolsa gratis con la compra)
// ---------------------------------------------------------------------------
//
// Es una bonificación que se da con la compra, como costumbre del comercio:
// no es venta ni retiro gravado, así que va como "Inafecto – Retiro por
// bonificación" (31), sin IGV. Un producto exonerado va como "Exonerado –
// Transferencia gratuita" (21). La línea cobra 0 y declara su valor
// referencial; el total va en operaciones gratuitas. SUNAT rechaza (3105)
// una línea gravada en 0, que es como salía antes.

/// Código del catálogo 07 para un regalo de un producto gravado o inafecto.
pub const CODIGO_REGALO: &str = "31";
/// Código del catálogo 07 para un regalo de un producto exonerado.
pub const CODIGO_REGALO_EXONERADO: &str = "21";

/// Código de afectación del regalo según cómo está el producto.
pub fn codigo_regalo(afectacion: crate::logica::igv::Afectacion) -> &'static str {
    if afectacion == crate::logica::igv::Afectacion::Exonerado { CODIGO_REGALO_EXONERADO } else { CODIGO_REGALO }
}

/// Línea de regalo: valor referencial sin IGV (el precio de lista, quitándole
/// el IGV si el producto es gravado) y sin IGV que declarar.
pub fn linea_regalo(cantidad: f64, precio_referencial: f64, afectacion: crate::logica::igv::Afectacion, tasa: f64) -> LineaGratuita {
    let valor_unitario = if afectacion == crate::logica::igv::Afectacion::Gravado {
        precio_referencial / (1.0 + tasa / 100.0)
    } else {
        precio_referencial
    };
    // Al menos 1 céntimo: SUNAT pide una base mayor que 0 en la línea.
    let valor_venta = round2(cantidad * valor_unitario).max(0.01);
    LineaGratuita { valor_unitario, valor_venta, igv: 0.0 }
}

/// Totales de las líneas: (operaciones gratuitas, IGV de las gratuitas).
pub fn totales(lineas: &[LineaGratuita]) -> (f64, f64) {
    let op = round2(lineas.iter().map(|l| l.valor_venta).sum());
    let igv = round2(lineas.iter().map(|l| l.igv).sum());
    (op, igv)
}

#[cfg(test)]
mod pruebas {
    use super::*;

    #[test]
    fn panetones_al_18() {
        // 2 panetones de S/ 29.50: valor 25.00 c/u, IGV 4.50 c/u.
        let l = linea(2.0, 29.50, 18.0);
        assert_eq!((l.valor_venta, l.igv), (50.0, 9.0));
        assert!((l.valor_unitario - 25.0).abs() < 1e-9);
        // La suma valor + IGV es el valor referencial con IGV, sin céntimos sueltos.
        let l = linea(3.0, 17.90, 18.0);
        assert_eq!(round2(l.valor_venta + l.igv), 53.70);
    }

    #[test]
    fn totales_de_varias_lineas() {
        let lineas = [linea(1.0, 29.50, 18.0), linea(2.0, 11.80, 18.0)];
        assert_eq!(totales(&lineas), (45.0, 8.10));
    }

    #[test]
    fn motivos() {
        assert_eq!(motivo_valido(" 13 "), Some("13"));
        assert_eq!(motivo_valido("16"), Some("16"));
        // Onerosos, exonerados e inafectos no son motivos de retiro gravado.
        assert_eq!(motivo_valido("10"), None);
        assert_eq!(motivo_valido("21"), None);
        assert_eq!(motivo_valido(""), None);
        assert_eq!(nombre_motivo("16"), "Entrega a trabajadores");
    }
}
