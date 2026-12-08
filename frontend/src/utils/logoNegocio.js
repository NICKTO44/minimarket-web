// Dirección del logo del negocio para tickets, comprobantes y PDF.
// El logo siempre se guarda en la misma ruta (uploads/tienda/<id>/logo.png),
// así que el navegador podía seguir mostrando el anterior guardado en caché.
// Con "?v=" la dirección cambia en cada carga de la página y cada vez que se
// sube un logo nuevo (renovarLogo), y siempre se ve el actual.
import { API_URL } from '../api/api';

let version = Date.now();

/** "/uploads/tienda/3/logo.png" -> URL completa que no queda en caché; null sin logo. */
export function urlLogo(ruta) {
  if (!ruta) return null;
  return `${API_URL}${ruta}${ruta.includes('?') ? '&' : '?'}v=${version}`;
}

/** Se llama al subir un logo nuevo: lo siguiente que se imprima ya usa el nuevo. */
export function renovarLogo() {
  version = Date.now();
}
