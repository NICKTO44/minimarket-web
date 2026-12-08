// Módulo "Alto contraste y colores" (ALTO_CONTRASTE): para personas mayores
// o con baja visión. No cambia ningún tamaño (el sistema se sigue viendo
// igual en celular, tablet y PC); solo:
// - letra más gruesa y textos grises más oscuros,
// - cada categoría con su color (filtros y tarjetas del punto de venta),
// - botones de pago con su color (Efectivo verde, Yape morado...).
// App.jsx lo enciende según los módulos del negocio. Todo el CSS está en
// styles/altoContraste.css y solo se aplica con la clase `alto-contraste`
// en <html>: sin el módulo, nada cambia.

const CLASE = 'alto-contraste';

export function usarAltoContraste(valor) {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle(CLASE, !!valor);
}

// Colores fuertes y distintos entre sí, legibles con texto blanco encima.
const PALETA = [
  '#2563eb', '#16a34a', '#ea580c', '#9333ea', '#db2777', '#0891b2',
  '#ca8a04', '#dc2626', '#4f46e5', '#0d9488', '#c2410c', '#65a30d',
];

/** El color de una categoría: siempre el mismo para el mismo nombre. */
export function colorCategoria(nombre) {
  const texto = String(nombre || '').trim().toLowerCase();
  if (!texto) return null;
  let h = 0;
  for (const ch of texto) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return PALETA[h % PALETA.length];
}

/** Estilo con la variable --cat (solo la usa el CSS del módulo). */
export function estiloCategoria(nombre) {
  const color = colorCategoria(nombre);
  return color ? { '--cat': color } : undefined;
}
