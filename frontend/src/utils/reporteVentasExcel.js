// Excel del reporte de ventas (pantalla Reportes → botón "Descargar Excel").
// Se arma en el navegador con lo que la pantalla ya tiene cargado: no pide
// nada nuevo al servidor. Respeta los filtros de método y cajero.
import { escribirLibro } from './hojas';
import { nombreMetodo, partesDelPago } from './metodoPago';
import { fechaHoraLima } from './formato';

const TIPO = { BOLETA: 'Boleta', FACTURA: 'Factura' };
const ESTADO = { ACEPTADO: 'Aceptado', PENDIENTE: 'Pendiente', RECHAZADO: 'Rechazado', ERROR: 'Con error' };
const NOMBRE_EN_REPORTE = {
  YAPE_PLIN: 'Yape/Plin (ventas de antes, sin separar)',
  CREDITO: 'Al crédito (por cobrar)',
};

const num = (n) => Math.round((Number(n) || 0) * 100) / 100;
const fechaDe = (iso) => (iso || '').split('-').reverse().join('/');

function comprobante(c) {
  if (!c) return ['Nota de venta', 'Solo ticket'];
  const numero = c.serie && c.numero != null ? ` ${c.serie}-${c.numero}` : '';
  return [`${TIPO[c.tipo] || c.tipo}${numero}`, ESTADO[c.estado] || c.estado || ''];
}

function comoPago(v) {
  const partes = partesDelPago(v);
  if (partes.length < 2) return partes.map((p) => nombreMetodo(p.metodo)).join('');
  return 'Mixto: ' + partes.map((p) => `S/ ${num(p.monto).toFixed(2)} ${nombreMetodo(p.metodo)}`).join(' + ');
}

/**
 * Devuelve el .xlsx (Uint8Array) con cuatro hojas: Resumen, Ventas,
 * Detalle por producto y Más vendidos.
 *   ventas     : las ventas visibles (ya filtradas por método y cajero).
 *   cobradoDe  : lo que entró por el medio elegido en cada venta.
 *   filtroTexto: "Yape · Ana" o "" si no hay filtro.
 */
export function libroReporteVentas({ negocio, fechaInicio, fechaFin, estadisticas, ventas, productosVendidos, metodoFiltro, filtroTexto, cobradoDe }) {
  const conFiltro = metodoFiltro && metodoFiltro !== 'TODOS';
  const periodo = fechaInicio === fechaFin ? fechaDe(fechaInicio) : `${fechaDe(fechaInicio)} al ${fechaDe(fechaFin)}`;

  // --- Resumen ---
  const resumen = [['Reporte de ventas', negocio || ''], ['Período', periodo]];
  if (filtroTexto) resumen.push(['Filtro', filtroTexto]);
  resumen.push(['Descargado', fechaHoraLima(new Date().toISOString())], []);
  const negritasResumen = [];
  if (estadisticas) {
    // Las cantidades van como texto: la columna tiene formato de soles.
    resumen.push(['Ventas (cantidad)', String(estadisticas.ventas_cantidad)]);
    resumen.push(['Total vendido', num(estadisticas.ventas_total)]);
    resumen.push(['Ticket promedio', num(estadisticas.ticket_promedio)]);
    resumen.push([`Devoluciones (${estadisticas.devoluciones_cantidad})`, -num(estadisticas.devoluciones_total)]);
    if (estadisticas.gastos_total != null) resumen.push([`Gastos (${estadisticas.gastos_cantidad})`, -num(estadisticas.gastos_total)]);
    negritasResumen.push(resumen.length);
    resumen.push(['Total neto', num(estadisticas.total_neto)]);
    if (estadisticas.por_metodo?.length) {
      resumen.push([]);
      negritasResumen.push(resumen.length);
      resumen.push(['Método de pago', 'Pagos', 'Monto']);
      for (const m of estadisticas.por_metodo) {
        resumen.push([NOMBRE_EN_REPORTE[m.metodo] || nombreMetodo(m.metodo), String(m.cantidad), num(m.monto)]);
      }
    }
  }
  resumen.push([], ['Los totales cuentan solo ventas completadas. Montos en soles con IGV incluido.']);

  // --- Ventas ---
  const titulosVentas = ['Folio', 'Fecha y hora', 'Cajero', 'Cómo pagó', 'Comprobante', 'Estado SUNAT', 'Estado de la venta'];
  if (conFiltro) titulosVentas.push(`Por ${nombreMetodo(metodoFiltro)}`);
  titulosVentas.push('Total');
  const filasVentas = [titulosVentas];
  let sumaCobrado = 0;
  let sumaTotal = 0;
  let completadas = 0;
  for (const v of ventas) {
    const [comp, estadoComp] = comprobante(v.comprobante);
    const fila = [v.folio, fechaHoraLima(v.fecha_hora), v.cajero || '', comoPago(v), comp, estadoComp, v.estado];
    if (conFiltro) fila.push(num(cobradoDe(v)));
    fila.push(num(v.total));
    filasVentas.push(fila);
    if (v.estado === 'COMPLETADA') {
      completadas += 1;
      sumaCobrado += cobradoDe(v);
      sumaTotal += Number(v.total) || 0;
    }
  }
  const pie = [`Total de ${completadas} ventas completadas`, '', '', '', '', '', ''];
  if (conFiltro) pie.push(num(sumaCobrado));
  pie.push(conFiltro ? '' : num(sumaTotal));
  filasVentas.push([], pie);
  const colsDinero = conFiltro ? [7, 8] : [7];

  // --- Detalle por producto ---
  const detalle = [['Folio', 'Fecha y hora', 'Comprobante', 'Cajero', 'Estado de la venta', 'Producto', 'Cantidad', 'Precio unitario', 'Subtotal']];
  for (const v of ventas) {
    const [comp] = comprobante(v.comprobante);
    for (const p of v.productos || []) {
      detalle.push([v.folio, fechaHoraLima(v.fecha_hora), comp, v.cajero || '', v.estado, p.nombre, Number(p.cantidad) || 0, num(p.precio_unitario), num(p.subtotal)]);
    }
  }

  // --- Más vendidos ---
  const masVendidos = [['Producto', 'Cantidad', 'Total vendido']];
  for (const p of productosVendidos || []) masVendidos.push([p.producto_nombre, Number(p.cantidad_vendida) || 0, num(p.total_vendido)]);

  return escribirLibro([
    { nombre: 'Resumen', filas: resumen, anchos: [40, 16, 16], soles: [1, 2], negritas: negritasResumen },
    { nombre: 'Ventas', filas: filasVentas, anchos: [20, 22, 18, 34, 18, 14, 18, 14, 14], soles: colsDinero, negritas: [filasVentas.length - 1] },
    { nombre: 'Detalle por producto', filas: detalle, anchos: [20, 22, 18, 18, 18, 42, 11, 15, 14], soles: [7, 8] },
    { nombre: 'Más vendidos', filas: masVendidos, anchos: [42, 12, 16], soles: [2] },
  ]);
}

// ---------------------------------------------------------------------------
// Excel para el contador: solo boletas, facturas y notas de crédito
// informadas a SUNAT (GET /reportes/comprobantes-sunat). Una fila por
// comprobante, como un registro de ventas.
// ---------------------------------------------------------------------------

const NOMBRE_CPE = { '01': 'Factura', '03': 'Boleta', '07': 'Nota de crédito' };
const NOMBRE_DOC = { 6: 'RUC', 1: 'DNI', 4: 'C. Ext.', 7: 'Pasaporte', 0: 'Otro', '-': '—' };

/**
 * Devuelve el .xlsx (Uint8Array) con dos hojas: Comprobantes y Resumen.
 *   filas: lo que devuelve el servidor (montos en la moneda del comprobante;
 *          la nota de crédito ya en negativo y lo anulado en 0).
 */
export function libroComprobantesSunat({ negocio, ruc, fechaInicio, fechaFin, filas }) {
  const periodo = fechaInicio === fechaFin ? fechaDe(fechaInicio) : `${fechaDe(fechaInicio)} al ${fechaDe(fechaFin)}`;
  const hayDolares = filas.some((r) => r.moneda && r.moneda !== 'PEN');
  const hayGratuitas = filas.some((r) => Math.abs(r.gratuitas) > 0.004);
  const titulos = [
    'Fecha de emisión',
    'Tipo',
    'Cód. tipo',
    'Serie',
    'Número',
    'Doc. cliente',
    'N.° doc. cliente',
    'Cliente',
    'Base imponible (Op. gravadas)',
    'Exoneradas',
    'Inafectas',
    'IGV',
    'Total',
  ];
  if (hayGratuitas) titulos.push('Op. gratuitas (regalos)');
  if (hayDolares) titulos.push('Moneda', 'Tipo de cambio');
  titulos.push('Estado', 'Doc. que modifica', 'Venta');
  const hoja = [titulos];
  for (const r of filas) {
    const fila = [
      fechaDe(r.fecha),
      NOMBRE_CPE[r.tipo_cpe] || r.tipo_cpe,
      r.tipo_cpe,
      r.serie,
      r.numero,
      NOMBRE_DOC[r.cliente_tipo_doc] || r.cliente_tipo_doc,
      r.cliente_numero || '',
      r.cliente_nombre || '',
      num(r.gravadas),
      num(r.exoneradas),
      num(r.inafectas),
      num(r.igv),
      num(r.total),
    ];
    if (hayGratuitas) fila.push(num(r.gratuitas));
    if (hayDolares) fila.push(r.moneda, r.tipo_cambio || '');
    fila.push(r.estado === 'PENDIENTE' ? 'Pendiente en SUNAT' : r.estado === 'ANULADO' ? 'Anulado (baja)' : 'Aceptado', r.referencia || '', r.folio_venta || '');
    hoja.push(fila);
  }
  // Totales (solo soles: los de US$ se suman aparte en el resumen).
  const enSoles = filas.filter((r) => !r.moneda || r.moneda === 'PEN');
  const suma = (k, lista = enSoles) => num(lista.reduce((s, r) => s + (Number(r[k]) || 0), 0));
  const pie = ['TOTAL (S/)', '', '', '', '', '', '', '', suma('gravadas'), suma('exoneradas'), suma('inafectas'), suma('igv'), suma('total')];
  if (hayGratuitas) pie.push(suma('gratuitas'));
  hoja.push([], pie);
  const dinero = hayGratuitas ? [8, 9, 10, 11, 12, 13] : [8, 9, 10, 11, 12];

  // Resumen por tipo de comprobante.
  const resumen = [['Registro de ventas (comprobantes SUNAT)', negocio || ''], ['RUC', ruc || ''], ['Período', periodo], ['Descargado', fechaHoraLima(new Date().toISOString())], []];
  const negritas = [resumen.length];
  resumen.push(['Tipo', 'Cantidad', 'Base imponible', 'IGV', 'Total']);
  for (const cod of ['01', '03', '07']) {
    const de = enSoles.filter((r) => r.tipo_cpe === cod);
    if (de.length) resumen.push([NOMBRE_CPE[cod], String(de.length), suma('gravadas', de), suma('igv', de), suma('total', de)]);
  }
  negritas.push(resumen.length);
  resumen.push(['Total del período', String(enSoles.length), suma('gravadas'), suma('igv'), suma('total')]);
  resumen.push([]);
  resumen.push(['No incluye notas de venta (no van a SUNAT) ni comprobantes rechazados. Los anulados (comunicación de baja) van en 0 y las notas de crédito restan.']);
  if (hayDolares) resumen.push(['Hay comprobantes en dólares: sus montos están en US$ y no entran en los totales en soles.']);
  if (filas.some((r) => r.estado === 'PENDIENTE')) resumen.push(['Hay comprobantes pendientes de respuesta de SUNAT: revísalos en Comprobantes.']);

  return escribirLibro([
    { nombre: 'Comprobantes', filas: hoja, anchos: [14, 15, 9, 8, 9, 10, 14, 36, 16, 12, 12, 12, 12, 14, 16, 14, 18], soles: dinero, negritas: [hoja.length - 1] },
    { nombre: 'Resumen', filas: resumen, anchos: [34, 12, 16, 14, 14], soles: [2, 3, 4], negritas },
  ]);
}
