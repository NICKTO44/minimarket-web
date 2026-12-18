// Número para pagos por Yape o Plin (Configuración → Datos del negocio,
// migración 0079). Llega con la configuración del negocio (App.jsx) y se
// agrega a los WhatsApp que llevan saldo por pagar: órdenes de lavado,
// encargos, reparaciones y estado de cuenta. Va sin espacios, solo en su
// línea, para que el cliente lo copie y lo pegue en Yape o Plin.

let numero = null;
let titular = null;

/** Lo deja listo para los mensajes (lo llama App.jsx con la configuración). */
export function aplicarNumeroPagos(n, t) {
  const digitos = String(n || '').replace(/\D/g, '');
  numero = digitos.length === 9 ? digitos : null;
  titular = numero && t && String(t).trim() ? String(t).trim() : null;
}

/** "919 059 247" para mostrarlo en pantalla (en el mensaje va sin espacios). */
export function numeroPagosLegible(n) {
  const d = String(n || '').replace(/\D/g, '');
  return d.length === 9 ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : d;
}

/**
 * Líneas para el WhatsApp cuando hay algo por pagar. Sin número guardado o
 * sin saldo: ninguna (el mensaje queda como siempre).
 */
export function lineasPago(hayPorPagar = true) {
  if (!numero || !hayPorPagar) return [];
  return ['', '💳 Paga por Yape o Plin al:', numero, ...(titular ? [`A nombre de: ${titular}`] : [])];
}

/** Lo mismo como texto, para pegar al final de un mensaje de una sola línea. */
export function textoPago(hayPorPagar = true) {
  const lineas = lineasPago(hayPorPagar);
  return lineas.length ? `\n${lineas.join('\n')}` : '';
}
