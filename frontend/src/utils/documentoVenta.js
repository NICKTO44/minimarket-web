// Cómo se arma el documento de una venta (ticket propio o si tiene hoja A4).
// Lo comparten Comprobantes (donde además se anula, se emiten notas de
// crédito y se reenvía) y Reportes (solo lectura). Antes vivía dentro de
// Comprobantes.jsx: se movió sin cambios para que los dos lugares armen
// exactamente el mismo documento (y el mismo QR).
import { api } from '../api/api';
import { fechaHoraLima } from './formato';
import { pagoParaImprimir, textoPago } from './metodoPago';
import { lineasDeVenta, precioSinIgv } from './codigosVenta';
import { lineasFuera, ventaDelCliente } from './fueraInventario';
import { comprobanteClasico } from './comprobanteClasico';
import { etiquetaRol } from './menu';

// Comprobante con hoja A4 (además del ticket de 80 mm):
// - la factura de FacturaLibre (su PDF oficial);
// - la factura o la boleta emitida directo a SUNAT y aceptada (nuestro
//   diseño, utils/facturaA4.js, armado con el documento que se envió).
export const a4Propio = (comp) => comp.proveedor === 'SUNAT_DIRECTO' && comp.estado === 'ACEPTADO' && !comp.enlace_pdf;
export const facturaConA4 = (comp) =>
  !!comp.id && ((comp.tipo === 'FACTURA' && (!!comp.enlace_pdf || a4Propio(comp))) || (comp.tipo === 'BOLETA' && a4Propio(comp)));

// Datos del ticket propio de una venta (nota simple, boleta, o comprobante
// sin PDF oficial), con los datos reales que ya trae la fila (hash, RUC
// emisor, fecha) para que el QR salga correcto. Lo usan Imprimir y PDF.
// conCodigos (módulo "Venta en tabla"): cada línea lleva su código interno
// y su precio sin IGV, como la hoja A4.
export const datosDelTicket = async (comp, { conCodigos = false } = {}) => {
  // Con lo de afuera (módulo "Vender algo que no está en inventario"), el
  // comprobante lleva el total completo y esas líneas al final. Sin nada de
  // afuera, la venta queda igual.
  const leida = await api.ventaParaDevolucion(comp.folio_venta);
  const detalle = ventaDelCliente(leida);
  const productos = [...leida.productos, ...lineasFuera(leida)];
  const lineas = conCodigos ? await lineasDeVenta(comp.folio_venta) : null;
  // Desglose de IGV como se cobró (tasa, gravado, exonerado). Si el
  // servidor aún no lo ofrece, se imprime como siempre (todo al 18 %).
  const igvVenta = await api.igvVenta(comp.venta_id).catch(() => null);

  // Sin documento: la emisión directa envía "-" a SUNAT (catálogo 06,
  // ventas menores); el QR debe llevar lo mismo que el XML.
  const tipoDocCliente =
    comp.tipo === 'FACTURA'
      ? '6'
      : comp.cliente_documento
        ? comp.cliente_documento.length === 11
          ? '6'
          : '1'
        : comp.proveedor === 'SUNAT_DIRECTO'
          ? '-'
          : '0';

  // El cliente sale de la fila (la venta no lo detalla). En una factura
  // se busca además su dirección fiscal entre los clientes guardados; si
  // no aparece, el ticket sale sin dirección.
  let cliente = detalle.cliente || null;
  if (!cliente && comp.cliente_nombre) {
    cliente = { nombre_razon_social: comp.cliente_nombre, numero_documento: comp.cliente_documento || null };
    // Formato clásico: el teléfono del cliente (si lo tiene registrado).
    if (comprobanteClasico() && leida.cliente_telefono) cliente.telefono = leida.cliente_telefono;
    if (comp.tipo === 'FACTURA' && comp.cliente_documento) {
      const guardados = await api.clientesBuscar(comp.cliente_documento).catch(() => []);
      const guardado = Array.isArray(guardados)
        ? guardados.find((c) => c.numero_documento === comp.cliente_documento)
        : null;
      if (guardado?.direccion) cliente.direccion = guardado.direccion;
    }
  }

  return {
    // Fecha y hora de emisión (no la del momento en que se reimprime).
    fecha: fechaHoraLima(comp.fecha_emision),
    // Formato clásico: quién hizo la venta (no quien reimprime).
    ...(comprobanteClasico() && leida.vendedor ? { vendedor: leida.vendedor } : {}),
    // El cajero del ticket es quien hizo la venta, no quien reimprime (con
    // varias cajas, dice de qué caja salió). Si el servidor aún no lo manda,
    // Comprobantes usa al usuario actual, como antes.
    ...(leida.vendedor
      ? {
          cajeroVenta: leida.vendedor,
          etiquetaCajeroVenta: leida.vendedor_rol_id ? etiquetaRol({ rol_id: leida.vendedor_rol_id, rol_nombre: leida.vendedor_rol }) : null,
        }
      : {}),
    // metodoPago: para la "Forma de pago" de la factura (contado o crédito).
    venta: {
      folio: detalle.folio,
      total: detalle.total,
      montoRecibido: null,
      cambio: null,
      metodoPago: detalle.metodo_pago,
      // Con qué pagó el cliente (un medio o las dos partes de un mixto).
      pagoOtro: detalle.pago_otro,
      pagoOtroMetodo: detalle.pago_otro_metodo,
      pagoSegundo: detalle.pago_efectivo,
      pagoSegundoMetodo: detalle.pago_efectivo_metodo,
    },
    items: productos.map((p, i) => {
      // Descuento de la línea (un paquete): lo cobrado es `subtotal`. Sin
      // descuento la diferencia es 0 y el ticket sale como siempre.
      // Venta gratuita: lo cobrado es 0 pero no es descuento (el precio es el valor referencial).
      const descuento = igvVenta?.gratuita
        ? 0
        : Math.round((p.cantidad * p.precio_unitario - (p.subtotal ?? p.cantidad * p.precio_unitario)) * 100) / 100;
      const linea = lineas?.length === productos.length ? lineas[i] : null;
      const cobrado = p.cantidad > 0 ? (p.subtotal ?? p.cantidad * p.precio_unitario) / p.cantidad : p.precio_unitario;
      return {
        nombre: p.nombre,
        cantidad: p.cantidad,
        precio: p.precio_unitario,
        ...(descuento > 0.004 ? { descuento } : {}),
        ...(linea ? { codigo: linea.codigo, sinIgv: precioSinIgv(cobrado, linea.afectacion) } : {}),
      };
    }),
    comprobante: comp.id
      ? {
          tipo: comp.tipo,
          serie: comp.serie,
          numero: comp.numero,
          estado: comp.estado,
          hash: comp.hash,
          ruc_emisor: comp.ruc_emisor,
          fecha_emision: comp.fecha_emision_corta,
          igv: igvVenta?.igv ?? comp.monto - comp.monto / 1.18,
          // Módulo "Dólares": un comprobante en US$ se reimprime en dólares.
          total_venta: igvVenta?.moneda === 'USD' ? igvVenta.total : comp.monto,
          ...(igvVenta?.moneda === 'USD'
            ? { moneda: 'USD', tipo_cambio: igvVenta.tipo_cambio, lineas_moneda: igvVenta.lineas_moneda }
            : {}),
          igv_tasa: igvVenta?.igv_tasa,
          op_gravadas: igvVenta?.op_gravadas,
          op_exoneradas: igvVenta?.op_exoneradas,
          op_inafectas: igvVenta?.op_inafectas,
          // Módulo "Venta gratuita": motivo (13, 16...) y valor referencial sin IGV.
          ...(igvVenta?.gratuita ? { gratuita: igvVenta.gratuita, op_gratuitas: igvVenta.op_gratuitas } : {}),
          detraccion_porcentaje: igvVenta?.detraccion_porcentaje,
          detraccion_monto: igvVenta?.detraccion_monto,
          detraccion_cuenta: igvVenta?.detraccion_cuenta,
          cliente_tipo_documento_codigo: tipoDocCliente,
          cliente_numero_documento: comp.cliente_documento || '-',
        }
      : null,
    cliente,
  };
};

// Con qué pagó el cliente, en texto para la hoja A4 ("Yape", "Pago mixto:
// Yape S/ 50.00 + Plin S/ 85.00"). Si no se puede leer la venta, la hoja
// sale igual, sin esa línea.
/**
 * Módulo "Comprobante formato clásico": quién hizo la venta y el teléfono
 * del cliente, para la hoja A4 / A5 ({ vendedor, clienteTelefono }). Sin
 * el módulo devuelve {} sin consultar nada.
 */
export const datosClasicos = async (folio) => {
  if (!comprobanteClasico() || !folio) return {};
  const leida = await api.ventaParaDevolucion(folio).catch(() => null);
  return { vendedor: leida?.vendedor || null, clienteTelefono: leida?.cliente_telefono || null };
};

export const pagoDeVenta = async (folio) => {
  if (!folio) return null;
  const detalle = await api.ventaParaDevolucion(folio).catch(() => null);
  return textoPago(pagoParaImprimir(ventaDelCliente(detalle))) || null;
};
