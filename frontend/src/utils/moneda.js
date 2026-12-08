// Módulo "Dólares": montos en US$ de una venta o comprobante. El sistema
// sigue en soles; esto solo convierte para mostrar e imprimir, con las mismas
// reglas que el servidor (backend/src/logica/tipo_cambio.rs y handlers/dolares.rs).

const r = (n, d) => {
  const f = 10 ** d;
  return Math.round(Number(n) * f) / f;
};
const r2 = (n) => r(n, 2);

/** Precio en US$ desde el precio en soles: 2 decimales (4 si es menos de US$ 1). */
export function precioEnDolares(precioSoles, tc) {
  if (!(Number(tc) > 0)) return 0;
  const v = Number(precioSoles) / Number(tc);
  return Math.abs(v) < 1 ? r(v, 4) : r2(v);
}

/** Precio en soles de un producto con precio fijo en US$ (con el T.C. de cobro). */
export function solesDeFijo(usd, tcCobro) {
  return r2(Number(usd) * Number(tcCobro));
}

/**
 * Total en US$ de un carrito (en soles) para mostrarlo antes de cobrar.
 * dolar: { tc, tcCobro, fijos: { [producto_id]: usd } }.
 * lineas: [{ id, precio, cantidad, descuentoMonto, fuera }] (fuera = no está en inventario).
 */
export function totalEnDolares(lineas, dolar) {
  if (!dolar?.tc) return 0;
  let total = 0;
  for (const l of lineas) {
    const bruto = r2(Number(l.precio) * Number(l.cantidad));
    const neto = r2(bruto - Math.min(Number(l.descuentoMonto) || 0, bruto));
    if (l.fuera) {
      total += r2(neto / dolar.tc);
      continue;
    }
    const fijo = dolar.fijos?.[l.id];
    const pu =
      fijo != null && Math.abs(Number(l.precio) - solesDeFijo(fijo, dolar.tcCobro)) < 0.006 ? Number(fijo) : precioEnDolares(l.precio, dolar.tc);
    total += Math.abs(neto - bruto) < 0.005 ? r2(pu * Number(l.cantidad)) : r2(neto * (Number(l.precio) > 0 ? pu / Number(l.precio) : 0));
  }
  return r2(total);
}

/** ¿El comprobante (o desglose de reimpresión) está en dólares? */
export function enDolares(comprobante) {
  return comprobante?.moneda === 'USD';
}

/** "US$" o "S/" (con punto en el ticket: "S/."). */
export function simbolo(comprobante, conPunto = false) {
  return enDolares(comprobante) ? 'US$' : conPunto ? 'S/.' : 'S/';
}

/**
 * Las líneas del ticket con sus montos en US$ (las que manda el servidor en
 * `lineas_moneda`, en el orden de la venta: primero lo del inventario y al
 * final lo de afuera). Con descuento, el precio queda ya descontado.
 */
export function itemsEnMoneda(items, comprobante) {
  const lineas = comprobante?.lineas_moneda;
  if (!enDolares(comprobante) || !Array.isArray(lineas) || lineas.length !== items.length) return items;
  const delInventario = items.filter((i) => !i.fuera);
  const deAfuera = items.filter((i) => i.fuera);
  const orden = [...delInventario, ...deAfuera];
  const porItem = new Map(orden.map((it, idx) => [it, lineas[idx]]));
  return items.map((it) => {
    const l = porItem.get(it);
    if (!l) return it;
    const { descuento: _d, motivoDescuento: _m, sinIgv: _s, ...resto } = it;
    return { ...resto, precio: l.precio_unitario, totalMoneda: l.total };
  });
}
