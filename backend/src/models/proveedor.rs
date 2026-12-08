use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Clone)]
pub struct Proveedor {
    pub id: i64,
    pub nombre: String,
    pub contacto: Option<String>,
    pub telefono: Option<String>,
    pub email: Option<String>,
    pub direccion: Option<String>,
    pub tipo_documento: String,
    pub numero_documento: Option<String>,
    pub credito_disponible: f64,
    pub activo: bool,
}

#[derive(Debug, Deserialize)]
pub struct NuevoProveedor {
    pub nombre: String,
    pub contacto: Option<String>,
    pub telefono: Option<String>,
    pub email: Option<String>,
    pub direccion: Option<String>,
    pub tipo_documento: Option<String>,
    pub numero_documento: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ItemCompra {
    pub producto_id: i64,
    pub cantidad: f64,
    pub precio_compra: f64,
    pub precio_venta_sugerido: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct NuevaCompraRequest {
    pub proveedor_id: i64,
    pub fecha_compra: String,
    pub items: Vec<ItemCompra>,
    pub descuento: Option<f64>,
    pub credito_aplicado: Option<f64>,
    pub tipo_pago: String, // EFECTIVO | TRANSFERENCIA | CREDITO | MIXTO
    pub fecha_vencimiento_pago: Option<String>,
    pub factura_numero: Option<String>,
    /// FACTURA | BOLETA | NOTA_VENTA; vacío = sin comprobante.
    #[serde(default)]
    pub tipo_comprobante: Option<String>,
    pub notas: Option<String>,
    pub usuario_id: i64,
    /// Módulo DOLARES: "PEN" (de siempre) o "USD". En US$, los precios y el
    /// descuento vienen en dólares y se guardan convertidos a soles.
    #[serde(default)]
    pub moneda: Option<String>,
    /// Solo en US$: el escrito en el comprobante; vacío = el oficial de su fecha.
    #[serde(default)]
    pub tipo_cambio: Option<f64>,
    /// Solo en US$: fecha de emisión de la factura del proveedor ("AAAA-MM-DD").
    #[serde(default)]
    pub fecha_comprobante: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct CompraResponse {
    pub success: bool,
    pub message: String,
    pub compra_id: Option<i64>,
    pub folio: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ItemRecepcion {
    pub detalle_id: i64,
    pub cantidad_recibida: f64,
    pub cantidad_conforme: f64,
    // Si el producto lleva vencimiento, se necesita esta fecha para crear el lote
    pub fecha_vencimiento: Option<String>,
    /// Número de lote que trae el empaque (opcional; en farmacia, el que
    /// sale en las alertas de retiro).
    pub numero_lote: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RecibirMercaderiaRequest {
    pub compra_id: i64,
    pub items: Vec<ItemRecepcion>,
    pub notas_recepcion: Option<String>,
}
#[derive(Debug, Serialize)]
pub struct CompraResumen {
    pub id: i64,
    pub folio: String,
    pub proveedor_nombre: String,
    pub fecha_compra: String,
    pub total: f64,
    pub estado: String,
    pub estado_pago: String,
    pub tipo_comprobante: Option<String>,
    pub factura_numero: Option<String>,
    pub unidades_danadas: f64,
    pub unidades_ya_devueltas: f64,
    pub unidades_faltantes: f64,
    /// "PEN" o "USD" (módulo DOLARES). En US$: total_moneda y tipo_cambio.
    pub moneda: String,
    pub tipo_cambio: Option<f64>,
    pub total_moneda: Option<f64>,
    pub fecha_comprobante: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct DetalleCompraItem {
    pub id: i64,
    pub producto_id: i64,
    /// Código del producto, para ver qué se compró (y encontrarlo al recibir).
    pub codigo: Option<String>,
    pub producto_nombre: String,
    pub lleva_vencimiento: bool,
    pub cantidad: f64,
    pub cantidad_recibida: f64,
    pub cantidad_conforme: f64,
    pub precio_compra: f64,
    /// En una compra en US$: el precio unitario en dólares.
    pub precio_moneda: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct CompraDetalle {
    pub id: i64,
    pub folio: String,
    pub proveedor_nombre: String,
    pub estado: String,
    pub items: Vec<DetalleCompraItem>,
    pub moneda: String,
    pub tipo_cambio: Option<f64>,
    pub total_moneda: Option<f64>,
    pub fecha_comprobante: Option<String>,
}
#[derive(Debug, Deserialize)]
pub struct ItemDevolucionProveedor {
    pub detalle_compra_id: i64,
    pub producto_id: i64,
    pub cantidad_devuelta: f64,
    pub precio_compra: f64,
    pub motivo_item: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RegistrarDevolucionProveedorRequest {
    pub compra_id: i64,
    pub motivo: String, // DAÑADO | DEFECTUOSO | PRODUCTO_INCORRECTO | VENCIDO | OTRO
    pub detalle_motivo: Option<String>,
    pub items: Vec<ItemDevolucionProveedor>,
    pub notas: Option<String>,
    pub usuario_id: i64,
}

#[derive(Debug, Deserialize)]
pub struct ResolverDevolucionProveedorRequest {
    pub estado: String, // ACEPTADA | RECHAZADA
    pub tipo_resolucion: Option<String>, // CREDITO | REEMBOLSO | CAMBIO
    pub notas: Option<String>,
    /// N.° de la nota de crédito que emitió el proveedor (opcional).
    pub nota_credito_proveedor: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct NotaCreditoProveedorRequest {
    pub nota_credito_proveedor: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct DevolucionProveedorResumen {
    pub id: i64,
    pub compra_id: i64,
    pub proveedor_nombre: String,
    pub folio: String,
    pub fecha: String,
    pub motivo: String,
    pub monto_devolucion: f64,
    pub estado: String,
    pub tipo_resolucion: Option<String>,
    pub nota_credito_proveedor: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct DevolucionProveedorResponse {
    pub success: bool,
    pub message: String,
    pub devolucion_id: Option<i64>,
    pub folio: Option<String>,
    pub credito_disponible: Option<f64>,
}