use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
pub struct ProductoVenta {
    pub id: i64,
    pub nombre: String,
    pub precio: f64,
    pub cantidad: f64,
    #[serde(rename = "descuentoMonto")]
    pub descuento_monto: Option<f64>,
    /// Opciones y nota de un pedido de mesa ("Grande, Leche de almendras").
    /// Se agrega al nombre guardado en la venta y en el comprobante.
    #[serde(default)]
    pub detalle: Option<String>,
    /// Vendido en una presentación del producto ("Rollo x 100 m", migración
    /// 0030). La línea ya llega en la unidad del producto (100 m a precio /
    /// factor); el servidor la revisa y le pone el nombre de la presentación.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub presentacion_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct NuevaVenta {
    pub productos: Vec<ProductoVenta>,
    pub total: f64,
    pub metodo_pago: String,
    pub monto_recibido: Option<f64>,
    pub cambio: Option<f64>,
    pub usuario_id: i64,
    pub cliente_id: Option<i64>,
    // Solo para metodo_pago = "MIXTO" (efectivo + un medio digital).
    // Opcionales para que el frontend anterior siga funcionando igual.
    #[serde(default)]
    pub pago_efectivo: Option<f64>,
    #[serde(default)]
    pub pago_otro: Option<f64>,
    #[serde(default)]
    pub pago_otro_metodo: Option<String>,
    /// Con qué se pagó la parte de `pago_efectivo` (migración 0028): None o
    /// "EFECTIVO" = efectivo, como siempre; si no, "YAPE", "PLIN", "TARJETA"
    /// o "TRANSFERENCIA" (p. ej. mitad Yape y mitad Plin).
    #[serde(default)]
    pub pago_efectivo_metodo: Option<String>,
    /// Pedido de mesa que se está cobrando (módulo Cafetería/Restaurante).
    /// None en una venta normal del POS.
    #[serde(default)]
    pub pedido_id: Option<i64>,
    /// Cuenta separada de un pedido de mesa: solo estas líneas (y cuántas de
    /// cada una) paga esta persona; la mesa sigue abierta con el resto.
    /// None = se cobra el pedido entero, como siempre.
    #[serde(default)]
    pub pedido_items: Option<Vec<crate::handlers::mesas::ItemCobro>>,
    /// Venta al crédito (módulo CREDITO): el pago queda pendiente y se
    /// cobra con abonos. Con esto se ignoran metodo_pago y el pago mixto.
    #[serde(default)]
    pub credito: Option<crate::handlers::creditos::CreditoVenta>,
    /// Cotización de la que salió esta venta: al cobrarla queda VENDIDA.
    #[serde(default)]
    pub cotizacion_id: Option<i64>,
    /// Cambio de prenda (módulo CAMBIOS): lo que el cliente devuelve de una
    /// venta anterior. Los productos de esta venta son lo que se lleva.
    #[serde(default)]
    pub cambio_prenda: Option<crate::handlers::cambios::CambioVenta>,
    /// Receta de los medicamentos que la piden (módulo RECETAS).
    #[serde(default)]
    pub receta: Option<crate::handlers::recetas::RecetaVenta>,
    /// Placa, kilometraje y próximo servicio (módulo VEHICULOS, lubricentro).
    /// None en una venta de siempre.
    #[serde(default)]
    pub vehiculo: Option<crate::handlers::vehiculos::VehiculoVenta>,
    /// Orden de servicio que se está cobrando (módulo ORDENES_SERVICIO): al
    /// cobrarla queda COBRADA con esta venta.
    #[serde(default)]
    pub orden_servicio_id: Option<i64>,
    /// Pedido por encargo que se entrega (módulo ENCARGOS): la venta es por
    /// el total; lo ya adelantado no se vuelve a cobrar y el pedido queda
    /// ENTREGADO con esta venta.
    #[serde(default)]
    pub encargo_id: Option<i64>,
    /// Módulo VENTA_FUERA_INVENTARIO: lo que se vende de afuera (no está en
    /// el inventario). Solo va al comprobante; `total` y el pago llegan por
    /// el total completo y el servidor deja en la venta solo lo del
    /// inventario. None en una venta de siempre.
    #[serde(default)]
    pub fuera_inventario: Option<Vec<crate::handlers::fuera_inventario::LineaFuera>>,
    /// Módulo VENTA_SIN_CONEXION: código único que puso el equipo a esta
    /// venta. Queda en `operaciones_sin_conexion` dentro de la misma
    /// transacción, así la misma venta nunca entra dos veces. None en una
    /// venta de siempre (no se guarda nada más).
    #[serde(default)]
    pub uuid_local: Option<String>,
    /// Solo lo pone handlers/sin_conexion.rs al subir una venta hecha sin
    /// internet (nunca llega desde el navegador): la hora real de la venta
    /// y que se respete el precio que pagó el cliente.
    #[serde(skip)]
    pub sin_conexion: Option<VentaSinConexion>,
    /// Módulo DOLARES: "USD" = venta (y comprobante) en dólares. Los precios
    /// llegan en soles como siempre; el servidor guarda además el precio en
    /// US$ de cada línea. None o "PEN" = venta de siempre.
    #[serde(default)]
    pub moneda: Option<String>,
    /// Módulo DOLARES con caja en dólares: venta en US$ pagada en efectivo en
    /// dólares. `metodo_pago` llega como EFECTIVO (por el total en soles).
    #[serde(default)]
    pub pago_dolares: Option<crate::handlers::dolares::PagoDolares>,
    /// Módulo VENTA_GRATUITA: código del catálogo 07 de SUNAT ("13" = Retiro,
    /// "16" = Entrega a trabajadores...). Los productos llegan con su precio
    /// normal (es el valor referencial); el cliente no paga nada. None = venta
    /// de siempre.
    #[serde(default)]
    pub gratuita: Option<String>,
}

/// Lo que cambia al subir una venta hecha sin internet.
#[derive(Debug, Clone, Default)]
pub struct VentaSinConexion {
    /// "AAAA-MM-DD HH:MM:SS" (hora de Perú) en que se hizo la venta.
    pub fecha_hora: String,
}

#[derive(Debug, Serialize)]
pub struct VentaResult {
    pub venta_id: i64,
    pub folio: String,
    /// Solo cuando la venta fue un cambio de prenda.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cambio_prenda: Option<crate::handlers::cambios::CambioHecho>,
    /// Solo en una venta en dólares: tipos de cambio y total en US$.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub moneda: Option<crate::handlers::dolares::MonedaVenta>,
}