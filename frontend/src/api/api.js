export const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000';
import {
  modoSinConexionActivo,
  marcarSinConexion,
  marcarConConexion,
  copiaSinConexion,
  guardarCopia,
  registrarSubida,
} from '../utils/sinConexion';
import {
  CLAVE_SESION as STORAGE_KEY,
  cerrarSesionVencida,
  guardarEnPestana,
  leerGuardado,
  recordarEnLlavero,
} from '../utils/sesionPestana';

// Siempre el token de ESTA pestaña (utils/sesionPestana.js): con dos
// negocios abiertos en dos pestañas, cada una graba en el suyo.
function obtenerToken() {
  try {
    const sesion = JSON.parse(leerGuardado(STORAGE_KEY) || 'null');
    return sesion?.token || null;
  } catch {
    return null;
  }
}

// Identifica la sesión de esta pestaña (negocio y usuario), para guardar en
// memoria lo ya leído solo mientras siga la misma sesión (Catálogo).
export const claveDeSesion = () => obtenerToken();

// Al cambiar la contraseña o cerrar las otras sesiones, el servidor entrega
// un token nuevo para este dispositivo (el anterior deja de servir).
export function guardarTokenSesion(token) {
  try {
    const sesion = JSON.parse(leerGuardado(STORAGE_KEY) || 'null');
    if (sesion && token) {
      guardarEnPestana(STORAGE_KEY, JSON.stringify({ ...sesion, token }));
      recordarEnLlavero();
    }
  } catch {
    // Sin almacenamiento: la sesión sigue en memoria hasta recargar.
  }
}

async function leerRespuesta(res) {
  const isJson = res.headers.get('content-type')?.includes('application/json');
  return isJson ? res.json().catch(() => null) : res.text();
}

async function request(path, options = {}) {
  // Módulo "Venta sin conexión" encendido: otra ruta (utils/sinConexion.js).
  // Sin el módulo, todo sigue exactamente igual.
  if (modoSinConexionActivo()) return requestConCopia(path, options);

  const token = obtenerToken();
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${API_URL}${path}`, { ...options, headers });

  if (res.status === 401) {
    cerrarSesionVencida();
    window.location.reload();
    throw new Error('Tu sesión expiró. Vuelve a iniciar sesión.');
  }

  const data = await leerRespuesta(res);

  if (!res.ok) {
    // Si el servidor responde sin texto (ruta que aún no existe, 405...), igual se avisa.
    const mensaje = (typeof data === 'string' ? data : data?.message) || `Error en la solicitud (${res.status})`;
    throw new Error(mensaje);
  }
  return data;
}

// Cuánto se espera al servidor con el módulo "Venta sin conexión": con un
// internet que va y viene, una petición puede quedarse colgada minutos. Solo
// las lecturas y la venta tienen límite (la venta lleva su código: si se
// cortó pero sí entró, al subirla después no se duplica). Las demás
// escrituras esperan lo que haga falta, como siempre.
const ESPERA_LECTURA_MS = 12000;
const ESPERA_VENTA_MS = 25000;

function errorSinConexion() {
  const e = new Error('Sin conexión a internet.');
  e.sinConexion = true;
  return e;
}

/**
 * Lo mismo que request(), para un negocio con el módulo "Venta sin conexión":
 * - Guarda en el equipo lo que el punto de venta lee (utils/sinConexion.js).
 * - Sin internet, una lectura responde con esa copia; una escritura lanza un
 *   error con `sinConexion = true` (el punto de venta la guarda en la cola).
 * - Si el servidor no contesta a tiempo, cuenta como sin internet.
 */
async function requestConCopia(path, options = {}) {
  const token = obtenerToken();
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const metodo = (options.method || 'GET').toUpperCase();
  const lectura = metodo === 'GET';

  const control = new AbortController();
  // La venta solo tiene límite si lleva su código (una venta que se puede
  // guardar sin internet); al crédito, una mesa, etc. esperan como siempre.
  const ventaConCodigo = path === '/ventas' && typeof options.body === 'string' && options.body.includes('"uuid_local"');
  const limite = lectura ? ESPERA_LECTURA_MS : ventaConCodigo ? ESPERA_VENTA_MS : 0;
  const espera = limite ? setTimeout(() => control.abort(), limite) : null;
  let res;
  try {
    res = await fetch(`${API_URL}${path}`, { ...options, headers, signal: control.signal });
  } catch {
    marcarSinConexion();
    if (lectura) {
      const copia = await copiaSinConexion(path);
      if (copia !== undefined) return copia;
    }
    throw errorSinConexion();
  } finally {
    if (espera) clearTimeout(espera);
  }
  // El servidor detrás de Nginx no responde (caído o reiniciando): igual que sin internet.
  if (res.status === 502 || res.status === 504) {
    marcarSinConexion();
    if (lectura) {
      const copia = await copiaSinConexion(path);
      if (copia !== undefined) return copia;
    }
    throw errorSinConexion();
  }
  marcarConConexion();

  if (res.status === 401) {
    cerrarSesionVencida();
    window.location.reload();
    const e = new Error('Tu sesión expiró. Vuelve a iniciar sesión.');
    e.status = 401;
    throw e;
  }

  const data = await leerRespuesta(res);

  if (!res.ok) {
    const mensaje = (typeof data === 'string' ? data : data?.message) || `Error en la solicitud (${res.status})`;
    const e = new Error(mensaje);
    e.status = res.status;
    throw e;
  }
  if (lectura) guardarCopia(path, data);
  return data;
}

/** Para precargar la copia de una lectura (utils/sinConexion.js). */
export const leerYGuardar = (path) => request(path);

/** ¿Este error es por falta de internet (módulo "Venta sin conexión")? */
export const esSinConexion = (e) => !!e?.sinConexion;

// Cómo se sube una operación hecha sin internet.
registrarSubida((op) => request('/sin-conexion/operaciones', { method: 'POST', body: JSON.stringify(op) }));

// Sin conexión con el servidor, fetch falla con "Failed to fetch" (en
// inglés, sin explicación): en el login y el registro se dice en claro.
const fetchSinSesion = (url, opciones) =>
  fetch(url, opciones).catch(() => {
    throw new Error('No hay conexión con el servidor. Revisa tu internet e inténtalo de nuevo.');
  });

export const api = {
  login: async (usuario, password, tienda) => {
    const res = await fetchSinSesion(`${API_URL}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario, password, tienda: tienda || null }),
    });
    const data = await leerRespuesta(res);
    if (!res.ok) {
      const mensaje = typeof data === 'string' ? data : data?.message;
      throw new Error(mensaje || 'Usuario o contraseña incorrectos');
    }
    return data;
  },
  // Login con la dirección del negocio (monspeet.pages.dev/verane): nombre,
  // logo y color. Acepta la dirección o el identificador. null si no existe.
  negocioPublico: async (direccion) => {
    const res = await fetchSinSesion(`${API_URL}/publico/negocio/${encodeURIComponent(direccion)}`);
    if (res.status === 404) return null;
    const data = await leerRespuesta(res);
    if (!res.ok) throw new Error(typeof data === 'string' ? data : 'No se pudo consultar el negocio');
    return data;
  },
  identificarUsuario: async (usuario) => {
    const res = await fetchSinSesion(`${API_URL}/login/identificar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario }),
    });
    const data = await leerRespuesta(res);
    if (!res.ok) {
      const mensaje = typeof data === 'string' ? data : data?.message;
      throw new Error(mensaje || 'Usuario o contraseña incorrectos');
    }
    return data;
  },
  registro: async ({ nombre_negocio, nombre_completo, usuario, password, ruc, modo_negocio, rubro }) => {
    const res = await fetchSinSesion(`${API_URL}/registro`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nombre_negocio,
        nombre_completo,
        usuario,
        password,
        ruc: ruc || null,
        modo_negocio: modo_negocio || 'TIENDA',
        rubro: rubro || null,
      }),
    });
    const data = await leerRespuesta(res);
    if (!res.ok) {
      const mensaje = typeof data === 'string' ? data : data?.message;
      throw new Error(mensaje || 'No se pudo registrar el negocio');
    }
    return data;
  },
  verificarUsuario: async (usuario) => {
    const res = await fetch(`${API_URL}/registro/verificar-usuario?usuario=${encodeURIComponent(usuario)}`);
    const data = await leerRespuesta(res);
    if (!res.ok || typeof data !== 'object' || data === null) {
      return { disponible: null };
    }
    return data;
  },
  // Tarjeta del RUC en el registro. Nunca lanza: si el servidor no responde
  // o pone el límite de consultas, devuelve NO_DISPONIBLE con el mensaje.
  consultarRucRegistro: async (ruc) => {
    try {
      const res = await fetch(`${API_URL}/registro/consultar-ruc?ruc=${encodeURIComponent(ruc)}`);
      const data = await leerRespuesta(res);
      if (res.ok && data && typeof data === 'object') return data;
      return {
        resultado: 'NO_DISPONIBLE',
        mensaje: typeof data === 'string' && data ? data : 'No pudimos consultar SUNAT en este momento. Puedes continuar.',
      };
    } catch {
      return { resultado: 'NO_DISPONIBLE', mensaje: 'No pudimos consultar SUNAT en este momento. Puedes continuar.' };
    }
  },
  productos: () => request('/productos'),
  // Solo esos productos, con los mismos datos que la lista (tras una venta).
  productosActualizados: (ids) => request(`/productos/actualizados?ids=${ids.join(',')}`),
  clientesBuscar: (q) => request(`/clientes?q=${encodeURIComponent(q)}`),
  clienteCrear: (cliente) => request('/clientes', { method: 'POST', body: JSON.stringify(cliente) }),
  clientesTodos: () => request('/clientes/todos'),
  clienteActualizar: (id, data) => request(`/clientes/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  clienteDesactivar: (id) => request(`/clientes/${id}/desactivar`, { method: 'POST' }),
  clientesDesactivados: () => request('/clientes/desactivados'),
  clienteReactivar: (id) => request(`/clientes/${id}/reactivar`, { method: 'POST' }),
  documentoConsultar: (tipo, numero) => request(`/documentos/consultar?tipo=${tipo}&numero=${encodeURIComponent(numero)}`),
  ventaCrear: (venta) => request('/ventas', { method: 'POST', body: JSON.stringify(venta) }),
  cajaAbrir: (data) => request('/cajas/abrir', { method: 'POST', body: JSON.stringify(data) }),
  cajaCerrar: (data) => request('/cajas/cerrar', { method: 'POST', body: JSON.stringify(data) }),
  comprobanteEmitir: (data) => request('/comprobantes', { method: 'POST', body: JSON.stringify(data) }),
  // Boleta o factura de una venta cobrada como nota de venta: { venta_id, tipo, cliente_id }
  comprobanteDesdeNota: (data) => request('/comprobantes/desde-nota', { method: 'POST', body: JSON.stringify(data) }),
  // Emisión directa: el documento tal como se envió a SUNAT (para el A4).
  comprobanteDocumento: (id) => request(`/comprobantes/${id}/documento`),
  // Emisión directa: reenviar un comprobante PENDIENTE y avisos de plazos.
  comprobanteReenviar: (id) => request(`/comprobantes/${id}/reenviar`, { method: 'POST' }),
  sunatAvisos: () => request('/sunat/avisos'),
  // Ingreso rápido de productos (nuevos o para reponer), sin elegir proveedor.
  compraRapida: (data) => request('/compras/rapida', { method: 'POST', body: JSON.stringify(data) }),
  // Módulo "Compra por peso": material por kilo pagado con la caja (devuelve lo del ticket).
  compraPeso: (data) => request('/compras/peso', { method: 'POST', body: JSON.stringify(data) }),
  cajaAbierta: () => request('/cajas/abierta'),
  // Módulo "Varias cajas": todas las cajas abiertas (solo el administrador).
  cajasAbiertas: () => request('/cajas/abiertas'),
  cajasListar: (inicio, fin) => request(`/cajas?fecha_inicio=${inicio}&fecha_fin=${fin}`),
  // Retiro o ingreso de efectivo en la caja abierta (los gastos van por /gastos).
  cajaMovimiento: (data) => request('/cajas/movimiento', { method: 'POST', body: JSON.stringify(data) }),
  cajaMovimientos: () => request('/cajas/movimientos'),
  // Una caja del historial con sus totales, su cierre y sus movimientos.
  cajaDetalle: (id) => request(`/cajas/${id}/detalle`),
  // Módulo Gastos.
  gastos: (filtro = {}) => {
    const q = new URLSearchParams(Object.entries(filtro).filter(([, v]) => v !== '' && v != null && v !== false));
    return request(`/gastos${q.toString() ? `?${q}` : ''}`);
  },
  gastoRegistrar: (data) => request('/gastos', { method: 'POST', body: JSON.stringify(data) }),
  gastoAnular: (id, motivo) => request(`/gastos/${id}/anular`, { method: 'POST', body: JSON.stringify({ motivo }) }),
  gastoCategorias: () => request('/gastos/categorias'),
  gastoCategoriaCrear: (nombre) => request('/gastos/categorias', { method: 'POST', body: JSON.stringify({ nombre }) }),
  gastoCategoriaActualizar: (id, cambios) =>
    request(`/gastos/categorias/${id}`, { method: 'PUT', body: JSON.stringify(cambios) }),
  categorias: () => request('/categorias'),
  categoriaCrear: (data) => request('/categorias', { method: 'POST', body: JSON.stringify(data) }),
  productosStockBajo: () => request('/productos/stock-bajo'),
  productoCrear: (data) => request('/productos', { method: 'POST', body: JSON.stringify(data) }),
  productoActualizar: (id, data) => request(`/productos/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  // Presentaciones (rollo, caja...) y precio por mayor (módulos PRESENTACIONES y PRECIO_MAYOR).
  opcionesVenta: () => request('/productos/opciones-venta'),
  presentacionesProducto: (id) => request(`/productos/${id}/presentaciones`),
  presentacionesGuardar: (id, data) => request(`/productos/${id}/presentaciones`, { method: 'PUT', body: JSON.stringify(data) }),
  // Importar desde Excel/CSV (solo administrador). solo_revisar: true = vista previa.
  // Presentaciones desde Excel (módulo PRESENTACIONES). solo_revisar: true = vista previa.
  presentacionesImportar: (data) => request('/productos/presentaciones/importar', { method: 'POST', body: JSON.stringify(data) }),
  productosImportar: (data) => request('/productos/importar', { method: 'POST', body: JSON.stringify(data) }),
  productoEliminar: (id) => request(`/productos/${id}`, { method: 'DELETE' }),
  productoDesactivar: (id) => request(`/productos/${id}/desactivar`, { method: 'POST' }),
  productosDesactivados: () => request('/productos/desactivados'),
  productoReactivar: (id) => request(`/productos/${id}/reactivar`, { method: 'POST' }),
  lotesDeProducto: (id) => request(`/productos/${id}/lotes`),
  lotesVigentes: () => request('/lotes/vigentes'),
  loteCrear: (data) => request('/lotes', { method: 'POST', body: JSON.stringify(data) }),
  lotesPorVencer: (dias) => request(`/lotes/por-vencer?dias=${dias}`),
  loteDescartar: (id) => request(`/lotes/${id}/descartar`, { method: 'POST' }),
  // Ajustes y Kárdex
  kardex: (productoId, desde, hasta) => {
    const q = new URLSearchParams();
    if (desde) q.set('desde', desde);
    if (hasta) q.set('hasta', hasta);
    return request(`/kardex/${productoId}${q.toString() ? `?${q}` : ''}`);
  },
  inventarioAjustar: (data) => request('/inventario/ajustes', { method: 'POST', body: JSON.stringify(data) }),
  // Cargos rápidos (vaso, bolsa, servicio de madrugada)
  cargosRapidos: () => request('/cargos-rapidos'),
  cargosRapidosGuardar: (lista) => request('/configuracion/cargos-rapidos', { method: 'PUT', body: JSON.stringify(lista) }),
  // Avisos de Yape y Plin (módulo AVISOS_PAGO): celulares de la app Monspeet.
  avisosDispositivos: () => request('/avisos-pago/dispositivos'),
  avisosDispositivoQuitar: (id) => request(`/avisos-pago/dispositivos/${id}`, { method: 'DELETE' }),
  avisosPagosHoy: () => request('/avisos-pago/hoy'),
  // Dólares (módulo DOLARES): tipo de cambio oficial y opciones del negocio.
  dolaresTipoCambio: (fecha) => request(`/dolares/tipo-cambio?fecha=${encodeURIComponent(fecha)}`),
  dolaresConfiguracion: () => request('/dolares/configuracion'),
  dolaresConfiguracionGuardar: (data) => request('/configuracion/dolares', { method: 'PUT', body: JSON.stringify(data) }),
  dolaresPrecios: () => request('/dolares/precios'),
  dolaresCaja: (cajaId) => request(cajaId ? `/dolares/caja?caja_id=${cajaId}` : '/dolares/caja'),
  dolaresCajaGuardar: (data) => request('/dolares/caja', { method: 'PUT', body: JSON.stringify(data) }),
  productoPrecioUsdGuardar: (id, precio_usd) => request(`/productos/${id}/precio-usd`, { method: 'PUT', body: JSON.stringify({ precio_usd }) }),
  lotesVentas: (id) => request(`/lotes/${id}/ventas`),
  medicamentosFichas: () => request('/medicamentos/fichas'),
  recetasLibro: (desde, hasta) => request(`/recetas?desde=${encodeURIComponent(desde)}&hasta=${encodeURIComponent(hasta)}`),
  fichaGuardar: (id, ficha) => request(`/productos/${id}/ficha`, { method: 'PUT', body: JSON.stringify(ficha) }),
  fichaQuitar: (id) => request(`/productos/${id}/ficha`, { method: 'DELETE' }),
  // Lubricentro / Repuestos.
  repuestosFichas: () => request('/repuestos/fichas'),
  repuestoGuardar: (id, ficha) => request(`/productos/${id}/repuesto`, { method: 'PUT', body: JSON.stringify(ficha) }),
  repuestoQuitar: (id) => request(`/productos/${id}/repuesto`, { method: 'DELETE' }),
  // Módulo "3 precios de venta": Precio 2 y 3 de cada producto.
  preciosVenta: () => request('/precios-venta'),
  // Equivalentes elegidos por el dueño (módulo EQUIVALENTES).
  equivalentes: () => request('/equivalentes'),
  equivalentesGuardar: (id, ids) => request(`/productos/${id}/equivalentes`, { method: 'PUT', body: JSON.stringify({ ids }) }),
  // Librería: ficha del libro (autor, editorial, serie, año, edición) y ventas por editorial.
  librosFichas: () => request('/libros/fichas'),
  libroGuardar: (id, ficha) => request(`/productos/${id}/libro`, { method: 'PUT', body: JSON.stringify(ficha) }),
  libroQuitar: (id) => request(`/productos/${id}/libro`, { method: 'DELETE' }),
  librosVentasPorEditorial: (fechaInicio, fechaFin) =>
    request(`/libros/ventas-por-editorial?fecha_inicio=${encodeURIComponent(fechaInicio)}&fecha_fin=${encodeURIComponent(fechaFin)}`),
  preciosVentaGuardar: (id, precios) => request(`/productos/${id}/precios-venta`, { method: 'PUT', body: JSON.stringify(precios) }),
  compatibilidades: () => request('/repuestos/compatibilidades'),
  compatibilidadGuardar: (id, lista) =>
    request(`/productos/${id}/compatibilidad`, { method: 'PUT', body: JSON.stringify({ lista }) }),
  vehiculos: (buscar = '') => request(`/vehiculos${buscar ? `?buscar=${encodeURIComponent(buscar)}` : ''}`),
  vehiculoPorPlaca: (placa) => request(`/vehiculos/placa/${encodeURIComponent(placa)}`),
  vehiculoCrear: (data) => request('/vehiculos', { method: 'POST', body: JSON.stringify(data) }),
  vehiculoActualizar: (id, data) => request(`/vehiculos/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  vehiculoHistorial: (id) => request(`/vehiculos/${id}/historial`),
  vehiculosRecordatorios: (dias = 7) => request(`/vehiculos/recordatorios?dias=${dias}`),
  ordenes: (estado = 'ABIERTAS') => request(`/ordenes?estado=${encodeURIComponent(estado)}`),
  orden: (id) => request(`/ordenes/${id}`),
  ordenCrear: (data) => request('/ordenes', { method: 'POST', body: JSON.stringify(data) }),
  ordenActualizar: (id, data) => request(`/ordenes/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  ordenItems: (id, items) => request(`/ordenes/${id}/items`, { method: 'PUT', body: JSON.stringify({ items }) }),
  ordenEstado: (id, estado, motivo = null) =>
    request(`/ordenes/${id}/estado`, { method: 'POST', body: JSON.stringify({ estado, motivo }) }),
  // Producción del día, mermas y recetas de producción (módulos PRODUCCION e INSUMOS).
  produccion: (desde, hasta) => request(`/produccion?desde=${encodeURIComponent(desde)}&hasta=${encodeURIComponent(hasta)}`),
  produccionRegistrar: (data) => request('/produccion', { method: 'POST', body: JSON.stringify(data) }),
  produccionAnular: (id) => request(`/produccion/${id}/anular`, { method: 'POST' }),
  produccionResumen: (desde, hasta) =>
    request(`/produccion/resumen?desde=${encodeURIComponent(desde)}&hasta=${encodeURIComponent(hasta)}`),
  mermas: (desde, hasta) => request(`/mermas?desde=${encodeURIComponent(desde)}&hasta=${encodeURIComponent(hasta)}`),
  mermaRegistrar: (data) => request('/mermas', { method: 'POST', body: JSON.stringify(data) }),
  mermaAnular: (id) => request(`/mermas/${id}/anular`, { method: 'POST' }),
  formulas: () => request('/formulas'),
  formulaGuardar: (productoId, data) => request(`/formulas/${productoId}`, { method: 'PUT', body: JSON.stringify(data) }),
  formulaBorrar: (productoId) => request(`/formulas/${productoId}`, { method: 'DELETE' }),
  // Pastelería: pedidos por encargo (módulo ENCARGOS).
  encargos: (estado = 'ACTIVOS', buscar = '', clienteId = null) =>
    request(
      `/encargos?estado=${encodeURIComponent(estado)}${buscar ? `&buscar=${encodeURIComponent(buscar)}` : ''}${
        clienteId ? `&cliente_id=${clienteId}` : ''
      }`
    ),
  encargo: (id) => request(`/encargos/${id}`),
  encargoCrear: (data) => request('/encargos', { method: 'POST', body: JSON.stringify(data) }),
  encargoActualizar: (id, data) => request(`/encargos/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  encargoEstado: (id, estado) => request(`/encargos/${id}/estado`, { method: 'POST', body: JSON.stringify({ estado }) }),
  encargoAdelanto: (id, data) => request(`/encargos/${id}/adelantos`, { method: 'POST', body: JSON.stringify(data) }),
  encargoCancelar: (id, data) => request(`/encargos/${id}/cancelar`, { method: 'POST', body: JSON.stringify(data) }),
  encargoQuitarFoto: (id) => request(`/encargos/${id}/foto`, { method: 'DELETE' }),
  encargoSubirFoto: (id, archivo) => subirImagen(`/encargos/${id}/foto`, 'imagen', archivo, 'No se pudo subir la foto'),
  ordenesComisiones: (desde, hasta) =>
    request(`/ordenes/comisiones?desde=${encodeURIComponent(desde)}&hasta=${encodeURIComponent(hasta)}`),
  mecanicos: () => request('/mecanicos'),
  mecanicoCrear: (data) => request('/mecanicos', { method: 'POST', body: JSON.stringify(data) }),
  mecanicoActualizar: (id, data) => request(`/mecanicos/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  paquetes: () => request('/paquetes'),
  paqueteCrear: (data) => request('/paquetes', { method: 'POST', body: JSON.stringify(data) }),
  paqueteActualizar: (id, data) => request(`/paquetes/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  paqueteQuitar: (id) => request(`/paquetes/${id}`, { method: 'DELETE' }),
  lotesMermas: (desde, hasta) => request(`/lotes/mermas?desde=${encodeURIComponent(desde)}&hasta=${encodeURIComponent(hasta)}`),
  proveedores: () => request('/proveedores'),
  proveedorCrear: (data) => request('/proveedores', { method: 'POST', body: JSON.stringify(data) }),
  compras: () => request('/compras'),
  compraDetalle: (id) => request(`/compras/${id}`),
  compraCrear: (data) => request('/compras', { method: 'POST', body: JSON.stringify(data) }),
  // Compras por Excel: lo aprendido del Excel de cada proveedor.
  compraExcelProveedor: (id) => request(`/compras/excel/proveedor/${id}`),
  compraExcelAprender: (id, datos) => request(`/compras/excel/proveedor/${id}`, { method: 'POST', body: JSON.stringify(datos) }),
  compraRecibir: (data) => request('/compras/recibir', { method: 'POST', body: JSON.stringify(data) }),
  devolucionProveedorRegistrar: (data) => request('/devoluciones-proveedor', { method: 'POST', body: JSON.stringify(data) }),
  devolucionesProveedorListar: () => request('/devoluciones-proveedor'),
  devolucionProveedorResolver: (id, data) => request(`/devoluciones-proveedor/${id}/resolver`, { method: 'POST', body: JSON.stringify(data) }),
  devolucionProveedorNotaCredito: (id, numero) =>
    request(`/devoluciones-proveedor/${id}/nota-credito`, { method: 'PUT', body: JSON.stringify({ nota_credito_proveedor: numero }) }),
  ventaParaDevolucion: (identificador) => request(`/ventas/${encodeURIComponent(identificador)}`),
  devolucionCrear: (data) => request('/devoluciones', { method: 'POST', body: JSON.stringify(data) }),
  configuracionObtener: () => request('/configuracion'),
  configuracionActualizar: (data) => request('/configuracion', { method: 'PUT', body: JSON.stringify(data) }),
  // "Completa los datos de tu negocio": solo nombre, RUC y dirección.
  datosNegocioGuardar: (data) => request('/configuracion/datos-negocio', { method: 'PUT', body: JSON.stringify(data) }),
  ordenProductos: () => request('/configuracion/orden-productos'),
  // Número para pagos por Yape o Plin (sale en los WhatsApp con saldo).
  numeroPagos: () => request('/configuracion/pagos'),
  numeroPagosGuardar: (numero, titular) =>
    request('/configuracion/pagos', { method: 'PUT', body: JSON.stringify({ numero, titular }) }),
  margenTicketGuardar: (mm) => request('/configuracion/margen-ticket', { method: 'PUT', body: JSON.stringify({ mm }) }),
  ordenProductosGuardar: (por_codigo) =>
    request('/configuracion/orden-productos', { method: 'PUT', body: JSON.stringify({ por_codigo }) }),
  configuracionSubirLogo: (archivo) => subirImagen('/configuracion/logo', 'logo', archivo, 'Error al subir el logo'),
  usuariosListar: () => request('/usuarios'),
  usuarioPantallas: (id, ocultas) =>
    request(`/usuarios/${id}/pantallas`, { method: 'PUT', body: JSON.stringify({ ocultas }) }),
  misPantallas: () => request('/mi-cuenta/pantallas'),
  usuarioCrear: (data) => request('/usuarios', { method: 'POST', body: JSON.stringify(data) }),
  usuarioDesactivar: (id) => request(`/usuarios/${id}/desactivar`, { method: 'POST' }),
  usuarioReactivar: (id) => request(`/usuarios/${id}/reactivar`, { method: 'POST' }),
  usuarioCambiarNombre: (id, nombre_completo) =>
    request(`/usuarios/${id}/nombre`, { method: 'PUT', body: JSON.stringify({ nombre_completo }) }),
  // El admin le pone una contraseña nueva a un trabajador.
  usuarioRestablecerClave: (id, nueva) =>
    request(`/usuarios/${id}/clave`, { method: 'POST', body: JSON.stringify({ nueva }) }),
  // Mi cuenta: cada usuario, con su contraseña actual. Devuelven { token }.
  cambiarMiClave: (actual, nueva) =>
    request('/mi-cuenta/clave', { method: 'PUT', body: JSON.stringify({ actual, nueva }) }),
  cerrarOtrasSesiones: () => request('/mi-cuenta/cerrar-sesiones', { method: 'POST' }),
  roles: () => request('/roles'),
  modoNegocioCambiar: (modo_negocio) =>
    request('/configuracion/modo-negocio', { method: 'PUT', body: JSON.stringify({ modo_negocio }) }),
  // --- Cafetería / Restaurante (atención en mesas) ---
  mesas: () => request('/mesas'),
  mesaCrear: (data) => request('/mesas', { method: 'POST', body: JSON.stringify(data) }),
  mesaActualizar: (id, data) => request(`/mesas/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  mesaQuitar: (id) => request(`/mesas/${id}/desactivar`, { method: 'POST' }),
  pedidosAbiertos: () => request('/pedidos/abiertos'),
  pedidoAbrir: (data) => request('/pedidos', { method: 'POST', body: JSON.stringify(data) }),
  pedido: (id) => request(`/pedidos/${id}`),
  // Pedidos delivery (dark kitchen, módulo DELIVERY): handlers/delivery.rs
  deliveryTablero: () => request('/delivery'),
  deliveryCrear: (data) => request('/delivery', { method: 'POST', body: JSON.stringify(data) }),
  deliveryActualizar: (id, data) => request(`/delivery/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deliveryResumen: (fecha) => request(`/delivery/resumen${fecha ? `?fecha=${encodeURIComponent(fecha)}` : ''}`),
  deliveryListo: (id) => request(`/delivery/${id}/listo`, { method: 'POST' }),
  // quien: { repartidor_id } (cuenta de repartidor) o { repartidor: 'Nombre' }
  deliveryDespachar: (id, quien, paga_con = null) =>
    request(`/delivery/${id}/despachar`, { method: 'POST', body: JSON.stringify({ ...quien, paga_con }) }),
  deliveryAsignar: (id, repartidor_id) => request(`/delivery/${id}/asignar`, { method: 'POST', body: JSON.stringify({ repartidor_id }) }),
  deliveryRendir: (repartidor_id) => request('/delivery/rendir', { method: 'POST', body: JSON.stringify({ repartidor_id }) }),
  // El repartidor con su cuenta (rol REPARTIDOR)
  repartoMisEntregas: () => request('/reparto'),
  repartoSalir: (id, paga_con = null) => request(`/reparto/${id}/salir`, { method: 'POST', body: JSON.stringify({ paga_con }) }),
  repartoEntregar: (id) => request(`/reparto/${id}/entregar`, { method: 'POST' }),
  deliveryVolver: (id) => request(`/delivery/${id}/volver`, { method: 'POST' }),
  deliveryEntregar: (id) => request(`/delivery/${id}/entregar`, { method: 'POST' }),
  pedidoAgregarItems: (id, items) => request(`/pedidos/${id}/items`, { method: 'POST', body: JSON.stringify({ items }) }),
  // nota: undefined = no tocarla; '' = borrarla.
  pedidoCambiarCantidad: (id, itemId, cantidad, nota) =>
    request(`/pedidos/${id}/items/${itemId}`, {
      method: 'PUT',
      body: JSON.stringify(nota === undefined ? { cantidad } : { cantidad, nota }),
    }),
  pedidoQuitarItem: (id, itemId, motivo) =>
    request(`/pedidos/${id}/items/${itemId}/quitar`, { method: 'POST', body: JSON.stringify({ motivo: motivo || null }) }),
  pedidoEnviar: (id) => request(`/pedidos/${id}/enviar`, { method: 'POST' }),
  pedidoMover: (id, mesa_id) => request(`/pedidos/${id}/mover`, { method: 'POST', body: JSON.stringify({ mesa_id }) }),
  // Sale de una mesa sin pedir nada: el pedido vacío se borra y la mesa queda libre.
  pedidoDescartarVacio: (id) => request(`/pedidos/${id}/descartar-vacio`, { method: 'POST' }),
  pedidoAnular: (id, motivo) => request(`/pedidos/${id}/anular`, { method: 'POST', body: JSON.stringify({ motivo: motivo || null }) }),
  // Barra / cocina: lo que está en preparación o listo sin entregar.
  preparacion: () => request('/preparacion'),
  preparacionListo: (item_ids, listo = true) =>
    request('/preparacion/listo', { method: 'POST', body: JSON.stringify({ item_ids, listo }) }),
  preparacionEntregado: (item_ids) =>
    request('/preparacion/entregado', { method: 'POST', body: JSON.stringify({ item_ids }) }),
  // Módulo "Impresión de comandas": ¿la comanda sale en la estación? (el equipo del mozo no la imprime).
  comandasEstado: () => request('/preparacion/comandas'),
  // Estación de comandas: lo enviado que aún no se imprimió (cada línea sale una sola vez).
  comandasTomar: () => request('/preparacion/comandas/tomar', { method: 'POST' }),
  modificadores: () => request('/modificadores'),
  negocioGuardar: (rubro, modulos) =>
    request('/configuracion/negocio', { method: 'PUT', body: JSON.stringify({ rubro, modulos }) }),
  categoriaIgv: (id, afectacion_igv) =>
    request(`/categorias/${id}/igv`, { method: 'PUT', body: JSON.stringify({ afectacion_igv }) }),
  productoIgv: (id, afectacion_igv) =>
    request(`/productos/${id}/igv`, { method: 'PUT', body: JSON.stringify({ afectacion_igv }) }),
  igvVenta: (ventaId) => request(`/igv/venta/${ventaId}`),
  detraccion: () => request('/detraccion'),
  // Cotizaciones (módulo COTIZACIONES)
  cotizaciones: (estado) => request(`/cotizaciones${estado ? `?estado=${estado}` : ''}`),
  cotizacion: (id) => request(`/cotizaciones/${id}`),
  cotizacionCrear: (datos) => request('/cotizaciones', { method: 'POST', body: JSON.stringify(datos) }),
  cotizacionAnular: (id) => request(`/cotizaciones/${id}/anular`, { method: 'POST' }),
  // Ventas al crédito (módulo CREDITO)
  creditos: (estado) => request(`/creditos${estado ? `?estado=${estado}` : ''}`),
  credito: (id) => request(`/creditos/${id}`),
  creditoAbonar: (id, datos) => request(`/creditos/${id}/abonos`, { method: 'POST', body: JSON.stringify(datos) }),
  creditoDeudaCliente: (clienteId) => request(`/creditos/cliente/${clienteId}`),
  // Cierre de mes: estado de cuenta (todo lo pendiente o de un mes) y pago de varias cuentas.
  creditoEstadoCuenta: (clienteId, desde, hasta) =>
    request(`/creditos/estado-cuenta/${clienteId}${desde && hasta ? `?desde=${desde}&hasta=${hasta}` : ''}`),
  creditoPagarCliente: (clienteId, datos) => request(`/creditos/cliente/${clienteId}/pagar`, { method: 'POST', body: JSON.stringify(datos) }),
  // Guías de remisión (módulo GUIAS)
  guias: () => request('/guias'),
  guiasConfig: () => request('/guias/config'),
  guiasConfigGuardar: (datos) => request('/configuracion/guias', { method: 'PUT', body: JSON.stringify(datos) }),
  guia: (id) => request(`/guias/${id}`),
  guiaVenta: (folio) => request(`/guias/venta/${encodeURIComponent(folio)}`),
  guiaCrear: (datos) => request('/guias', { method: 'POST', body: JSON.stringify(datos) }),
  guiaConsultar: (id) => request(`/guias/${id}/consultar`, { method: 'POST' }),
  // Guía emitida directo a SUNAT: XML firmado ('xml') o constancia ('cdr').
  guiaArchivo: (id, cual) => descargarArchivoSunat(`/guias/${id}/${cual}`),
  // Ropa y calzado: tallas y colores (módulo VARIANTES) y cambio de prenda (módulo CAMBIOS)
  modeloCrear: (datos) => request('/modelos', { method: 'POST', body: JSON.stringify(datos) }),
  modeloActualizar: (id, datos) => request(`/modelos/${id}`, { method: 'PUT', body: JSON.stringify(datos) }),
  modeloCompartirImagen: (id, productoId) => request(`/modelos/${id}/imagen/${productoId}`, { method: 'POST' }),
  // Un producto creado sin tallas pasa a ser la primera talla de un modelo.
  modeloDesdeProducto: (productoId, datos) =>
    request(`/modelos/desde-producto/${productoId}`, { method: 'POST', body: JSON.stringify(datos) }),
  cambiosConfig: () => request('/cambios/config'),
  cambiosConfigGuardar: (dias) => request('/configuracion/cambios', { method: 'PUT', body: JSON.stringify({ dias }) }),
  cambioVenta: (identificador) => request(`/cambios/venta/${encodeURIComponent(identificador)}`),
  detraccionGuardar: (datos) => request('/configuracion/detraccion', { method: 'PUT', body: JSON.stringify(datos) }),
  unidades: () => request('/unidades'),
  unidadesGuardar: (activas) => request('/configuracion/unidades', { method: 'PUT', body: JSON.stringify({ activas }) }),
  cartaDia: () => request('/carta-dia'),
  cartaAgregar: (nombre, precio) => request('/carta-dia', { method: 'POST', body: JSON.stringify({ nombre, precio }) }),
  cartaActualizar: (id, cambios) => request(`/carta-dia/${id}`, { method: 'PUT', body: JSON.stringify(cambios) }),
  cartaQuitar: (id) => request(`/carta-dia/${id}/quitar`, { method: 'POST' }),
  modificadorCrear: (data) => request('/modificadores', { method: 'POST', body: JSON.stringify(data) }),
  modificadorActualizar: (id, data) => request(`/modificadores/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  modificadorQuitar: (id) => request(`/modificadores/${id}/desactivar`, { method: 'POST' }),
  canjearCodigo: (codigo) => request('/suscripcion/canjear-codigo', { method: 'POST', body: JSON.stringify({ codigo }) }),
  suscripcionEstado: () => request('/suscripcion/estado'),
  suscripcionUso: () => request('/suscripcion/uso'),
  // Comprobantes extra de ciclos cerrados: { cargos, pendiente }.
  suscripcionCargos: () => request('/suscripcion/cargos'),
  // `clave`: la firma del enlace (?k=...); sin ella el servidor no lo muestra.
  comprobantePublico: async (identificador, id, clave) => {
    const k = clave ? `?k=${encodeURIComponent(clave)}` : '';
    const res = await fetch(`${API_URL}/publico/comprobante/${encodeURIComponent(identificador)}/${id}${k}`);
    const data = await leerRespuesta(res);
    if (!res.ok) {
      const mensaje = typeof data === 'string' ? data : data?.message;
      throw new Error(mensaje || 'No se pudo cargar el comprobante');
    }
    return data;
  },
  reportesVentas: (inicio, fin) => request(`/reportes/ventas?fecha_inicio=${inicio}&fecha_fin=${fin}`),
  reportesProductosVendidos: (inicio, fin) => request(`/reportes/productos-vendidos?fecha_inicio=${inicio}&fecha_fin=${fin}`),
  reportesMasVendidosPorCategoria: (inicio, fin) =>
    request(`/reportes/mas-vendidos-por-categoria?fecha_inicio=${inicio}&fecha_fin=${fin}`),
  reportesGananciasPeriodo: (desde, hasta) => request(`/reportes/ganancias/periodo?desde=${desde}&hasta=${hasta}`),
  reportesEstadisticas: (inicio, fin) => request(`/reportes/estadisticas?fecha_inicio=${inicio}&fecha_fin=${fin}`),
  reportesCompras: (inicio, fin) => request(`/reportes/compras?fecha_inicio=${inicio}&fecha_fin=${fin}`),
  // Registro de ventas para el contador: solo lo informado a SUNAT (solo administrador).
  reportesComprobantesSunat: (inicio, fin) => request(`/reportes/comprobantes-sunat?fecha_inicio=${inicio}&fecha_fin=${fin}`),
  // Módulo "Reporte de ganancias" (solo administrador). mes: "2026-10".
  reportesGanancias: (mes) => request(`/reportes/ganancias${mes ? `?mes=${mes}` : ''}`),
  // Costo promedio de cada producto: [{ producto_id, costo_promedio }]
  gananciasCostos: () => request('/ganancias/costos'),
  // Dinero invertido en mercadería ahora mismo (stock × costo).
  gananciasInventario: () => request('/ganancias/inventario'),
  // Tecnología: órdenes de reparación (módulo REPARACIONES). Adelantos,
  // cancelar y foto usan las rutas de encargos (son encargos por dentro).
  reparaciones: (estado = 'ACTIVOS', buscar = '') =>
    request(`/reparaciones?estado=${estado}${buscar ? `&buscar=${encodeURIComponent(buscar)}` : ''}`),
  reparacion: (id) => request(`/reparaciones/${id}`),
  reparacionCrear: (data) => request('/reparaciones', { method: 'POST', body: JSON.stringify(data) }),
  reparacionActualizar: (id, data) => request(`/reparaciones/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  reparacionEtapa: (id, etapa) => request(`/reparaciones/${id}/etapa`, { method: 'POST', body: JSON.stringify({ etapa }) }),
  reparacionDevolver: (id) => request(`/reparaciones/${id}/devolver`, { method: 'POST' }),
  reparacionGarantia: (serie, excluir) =>
    request(`/reparaciones/garantia?serie=${encodeURIComponent(serie)}${excluir ? `&excluir=${excluir}` : ''}`),
  reparacionTecnicos: () => request('/reparaciones/tecnicos'),
  // Restaurante: margen por plato (módulo COSTEO, solo administrador).
  costeoConfig: () => request('/costeo/config'),
  costeoGuardarConfig: (data) => request('/costeo/config', { method: 'PUT', body: JSON.stringify(data) }),
  costeoCarta: () => request('/costeo/carta'),
  costeoInsumos: () => request('/costeo/insumos'),
  costeoCrearInsumo: (data) => request('/costeo/insumos', { method: 'POST', body: JSON.stringify(data) }),
  costeoActualizarInsumo: (id, data) => request(`/costeo/insumos/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  costeoBorrarInsumo: (id) => request(`/costeo/insumos/${id}`, { method: 'DELETE' }),
  costeoPlato: (productoId) => request(`/costeo/platos/${productoId}`),
  costeoGuardarPlato: (productoId, data) => request(`/costeo/platos/${productoId}`, { method: 'PUT', body: JSON.stringify(data) }),
  costeoReporte: (mes) => request(`/costeo/reporte${mes ? `?mes=${mes}` : ''}`),
  comprobantesListar: (filtros = {}) => {
    const params = new URLSearchParams(filtros).toString();
    return request(`/comprobantes${params ? `?${params}` : ''}`);
  },
  comprobantePdfUrl: (id) => {
    const token = obtenerToken();
    return `${API_URL}/comprobantes/${id}/pdf${token ? `?token=${encodeURIComponent(token)}` : ''}`;
  },
  // XML firmado ('xml') o constancia de SUNAT ('cdr') de un comprobante.
  // Devuelve el archivo y su extensión: el CDR puede llegar como XML o ZIP.
  comprobanteArchivo: (id, cual) => descargarArchivoSunat(`/comprobantes/${id}/${cual}`),
  // Notas de crédito (emisión directa).
  notaCreditoPreparar: (comprobanteId) => request(`/comprobantes/${comprobanteId}/nota-credito`),
  notaCreditoEmitir: (comprobanteId, data) =>
    request(`/comprobantes/${comprobanteId}/nota-credito`, { method: 'POST', body: JSON.stringify(data) }),
  notaCreditoReenviar: (id) => request(`/notas-credito/${id}/reenviar`, { method: 'POST' }),
  notaCreditoDocumento: (id) => request(`/notas-credito/${id}/documento`),
  notaCreditoArchivo: (id, cual) => descargarArchivoSunat(`/notas-credito/${id}/${cual}`),
  // Anulación (baja de facturas, resumen diario de boletas).
  comprobanteAnulacion: (id) => request(`/comprobantes/${id}/anulacion`),
  comprobanteAnular: (id, data) => request(`/comprobantes/${id}/anular`, { method: 'POST', body: JSON.stringify(data) }),
  comprobanteAnulacionConsultar: (id) => request(`/comprobantes/${id}/anulacion/consultar`, { method: 'POST' }),
  productoSubirImagen: (id, archivo) => subirImagen(`/productos/${id}/imagen`, 'imagen', archivo, 'Error al subir la imagen'),
  // Foto 2 del producto (solo con el módulo Catálogo).
  productoFotosExtra: () => request('/productos/fotos-extra'),
  productoSubirFoto2: (id, archivo) => subirImagen(`/productos/${id}/foto-2`, 'imagen', archivo, 'Error al subir la foto 2'),
  productoQuitarFoto2: (id) => request(`/productos/${id}/foto-2`, { method: 'DELETE' }),
};

// Sube una imagen (producto, logo, foto de encargo). Si el servidor la
// rechaza, su mensaje llega tal cual al usuario ("La imagen es demasiado
// grande...", "Sube una foto JPG, PNG o WebP"): el servidor responde texto,
// no JSON, y antes se perdía y solo salía el mensaje genérico.
async function subirImagen(ruta, campo, archivo, mensajeGenerico) {
  const token = obtenerToken();
  const formData = new FormData();
  formData.append(campo, archivo);
  let res;
  try {
    res = await fetch(`${API_URL}${ruta}`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    });
  } catch {
    throw new Error(`${mensajeGenerico}: revisa tu conexión a internet.`);
  }
  const texto = await res.text();
  let data;
  try {
    data = JSON.parse(texto);
  } catch {
    data = null;
  }
  if (!res.ok) {
    if (res.status === 413) throw new Error('La imagen pesa demasiado. Prueba con otra foto o toma una captura de pantalla de ella.');
    throw new Error(data?.message || (texto && texto.length < 300 ? texto : '') || mensajeGenerico);
  }
  return data;
}

// XML firmado ('xml') o constancia de SUNAT ('cdr') de un comprobante o de
// una nota de crédito. Devuelve el archivo y su extensión: el CDR puede
// llegar como XML o ZIP.
async function descargarArchivoSunat(ruta) {
  const token = obtenerToken();
  const res = await fetch(`${API_URL}${ruta}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (res.status === 401) {
    cerrarSesionVencida();
    window.location.reload();
    throw new Error('Tu sesión expiró. Vuelve a iniciar sesión.');
  }
  if (!res.ok) {
    const texto = await res.text().catch(() => '');
    // Un servidor que aún no tiene esta descarga responde 404 sin texto.
    throw new Error(texto && texto.length < 200 ? texto : 'No se pudo descargar el archivo. Intenta de nuevo en un momento.');
  }
  const tipo = res.headers.get('content-type') || '';
  return { blob: await res.blob(), extension: tipo.includes('zip') ? 'zip' : 'xml' };
}
