// Formatos y etiquetas que comparten las pantallas del panel.

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic'];

/** "2026-10-11" (o "2026-10-11 09:30:00") → "11 oct 2026". */
export function fechaCorta(texto) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(texto || '');
  if (!m) return '—';
  return `${Number(m[3])} ${MESES[Number(m[2]) - 1]} ${m[1]}`;
}

/**
 * Igual que fechaCorta, para fechas que la base guarda en UTC
 * ("2026-10-11 02:30:00" → "10 oct 2026": en Perú aún era el día 10).
 */
export function fechaCortaUtc(texto) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(texto || '');
  if (!m) return fechaCorta(texto);
  const lima = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - 5 * 3600 * 1000);
  return fechaCorta(lima.toISOString());
}

/** Texto de los días que quedan de suscripción. */
export function textoDias(dias) {
  if (dias === null || dias === undefined) return 'Sin vencimiento';
  if (dias < 0) return dias === -1 ? 'Venció ayer' : `Venció hace ${-dias} días`;
  if (dias === 0) return 'Vence hoy';
  if (dias === 1) return 'Vence mañana';
  return `Quedan ${dias} días`;
}

/** Situación de la suscripción para pintarla: { texto, tono }. */
export function situacion(negocio) {
  if (negocio.estado === 'SUSPENDIDO') return { texto: 'Suspendido', tono: 'rojo' };
  if (negocio.estado === 'RESTRINGIDO') return { texto: 'Modo lectura', tono: 'ambar' };
  const d = negocio.dias_restantes;
  if (d !== null && d !== undefined && d < 0) return { texto: 'Vencido', tono: 'rojo' };
  if (d !== null && d !== undefined && d <= 7) return { texto: 'Por vencer', tono: 'ambar' };
  return { texto: 'Activo', tono: 'verde' };
}

/** Modo de facturación para pintarlo: { texto, tono }. */
export function modoFacturacion(f) {
  if (!f) return { texto: '—', tono: 'gris' };
  if (f.modo === 'DIRECTO') {
    const beta = f.ambiente === 'BETA';
    return { texto: beta ? 'Directo · beta' : 'Directo a SUNAT', tono: beta ? 'azul' : 'verde' };
  }
  if (f.modo === 'FACTURALIBRE') return { texto: 'FacturaLibre', tono: 'violeta' };
  return { texto: 'Sin facturación', tono: 'gris' };
}

export const UNIDADES = [
  { valor: 'dias', singular: 'día', plural: 'días' },
  { valor: 'meses', singular: 'mes', plural: 'meses' },
  { valor: 'anios', singular: 'año', plural: 'años' },
];

/** "MES", 3 → "3 meses". */
export function duracion(cantidad, unidad) {
  const clave = { DIA: 'dias', MES: 'meses', ANIO: 'anios' }[unidad] || unidad;
  const u = UNIDADES.find((x) => x.valor === clave);
  if (!u) return `${cantidad} ${unidad}`;
  return `${cantidad} ${cantidad === 1 ? u.singular : u.plural}`;
}

/** "3.6" → "S/ 3.60". */
export function soles(n) {
  return `S/ ${Number(n || 0).toFixed(2)}`;
}

/**
 * Uso del plan para pintarlo: verde hasta 80 %, ámbar hasta el límite y
 * rojo cuando ya pasó (sigue emitiendo; lo extra se cobra al renovar).
 */
export function tonoUso(uso) {
  if (!uso) return 'gris';
  if (uso.extra > 0) return 'rojo';
  if (uso.porcentaje >= 80) return 'ambar';
  return 'verde';
}

// ---------------------------------------------------------------------
// Recordatorio de vencimiento por WhatsApp
// ---------------------------------------------------------------------

/** Días antes del vencimiento en que el negocio entra a "Recordar vencimiento". */
export const DIAS_RECORDATORIO = 3;

/** Número para WhatsApp: el guardado en el panel o, si no hay, el teléfono del negocio. */
export function numeroWhatsapp(negocio) {
  if (negocio.whatsapp) return negocio.whatsapp;
  const d = String(negocio.facturacion?.telefono || '').replace(/\D/g, '');
  if (d.length === 9 && d.startsWith('9')) return `51${d}`;
  if (d.length >= 11 && d.length <= 15) return d;
  return null;
}

/** true si ya se le escribió por su vencimiento actual. */
export function recordatorioEnviado(negocio) {
  return !!negocio.recordatorio_vencimiento && negocio.recordatorio_vencimiento === negocio.fecha_vencimiento;
}

const DIAS_SEMANA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES_LARGOS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'];

function cuandoVence(negocio) {
  const d = negocio.dias_restantes;
  if (d === 0) return 'vence *hoy*';
  if (d === 1) return 'vence *mañana*';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(negocio.fecha_vencimiento || '');
  if (!m) return `vence en ${d} días`;
  const f = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return `vence el *${DIAS_SEMANA[f.getDay()]} ${f.getDate()} de ${MESES_LARGOS[f.getMonth()]}*`;
}

/** Texto del recordatorio, listo para enviarlo (en WhatsApp aún se puede editar). */
export function mensajeRecordatorio(negocio) {
  const uso = negocio.uso;
  const plan = uso?.plan ? String(uso.plan).replace(/^Plan/i, 'plan') : 'plan';
  const lineas = [`Hola, buen día 👋`, ``, `Le escribe Monspeet. El ${plan} de *${negocio.nombre}* ${cuandoVence(negocio)}.`];
  if (uso) {
    const extra = Number(uso.monto_extra || 0) + Number(negocio.pendiente_extra || 0);
    lineas.push(``, `Mensualidad: ${soles(uso.precio)}${extra > 0 ? ` + ${soles(extra)} de comprobantes extra = *${soles(uso.precio + extra)}*` : ''}`);
  }
  lineas.push(
    `Puede pagar por Yape al *927 391 918* y enviarme la captura por aquí para renovarlo.`,
    ``,
    `Así su sistema sigue funcionando sin pausas. ¡Gracias por confiar en Monspeet!`
  );
  return lineas.join('\n');
}

/** Enlace que abre WhatsApp con el mensaje ya escrito. */
export function enlaceWhatsapp(numero, texto) {
  return `https://wa.me/${numero}?text=${encodeURIComponent(texto)}`;
}
