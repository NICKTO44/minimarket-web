// API del panel de Monspeet (el dueño del sistema). Sesión propia, separada
// de la de los negocios: otro token, guardado con otra clave.
import { API_URL } from './api';

const CLAVE_SESION = 'monspeet_panel_sesion';

export function sesionPanel() {
  try {
    return JSON.parse(localStorage.getItem(CLAVE_SESION) || 'null');
  } catch {
    return null;
  }
}

export function guardarSesionPanel(sesion) {
  try {
    if (sesion) localStorage.setItem(CLAVE_SESION, JSON.stringify(sesion));
    else localStorage.removeItem(CLAVE_SESION);
  } catch {
    // sin almacenamiento: la sesión dura lo que dure la pestaña
  }
}

/** Se dispara cuando la sesión del panel vence, para volver al login. */
export const EVENTO_SESION_VENCIDA = 'panel-sesion-vencida';

async function leer(res) {
  const esJson = res.headers.get('content-type')?.includes('application/json');
  return esJson ? res.json().catch(() => null) : res.text();
}

async function pedir(ruta, { metodo = 'GET', cuerpo, formulario } = {}) {
  const headers = {};
  const token = sesionPanel()?.token;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cuerpo !== undefined) headers['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(`${API_URL}${ruta}`, {
      method: metodo,
      headers,
      body: formulario ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined),
    });
  } catch {
    throw new Error('No se pudo conectar con el backend. ¿Está corriendo?');
  }
  const datos = await leer(res);
  if (res.status === 401 && ruta !== '/panel/login') {
    guardarSesionPanel(null);
    window.dispatchEvent(new Event(EVENTO_SESION_VENCIDA));
    throw new Error('Tu sesión del panel venció. Vuelve a entrar.');
  }
  if (!res.ok) {
    const mensaje = typeof datos === 'string' && datos ? datos : datos?.message;
    throw new Error(mensaje || `Error ${res.status}`);
  }
  return datos;
}

export const panelApi = {
  login: (usuario, clave) => pedir('/panel/login', { metodo: 'POST', cuerpo: { usuario, clave } }),

  negocios: () => pedir('/panel/negocios'),
  // Crear un negocio (como el registro, pero el RUC es opcional: sin RUC trabaja solo con tickets).
  crearNegocio: (datos) => pedir('/panel/negocios', { metodo: 'POST', cuerpo: datos }),
  renovar: (id, cantidad, unidad) => pedir(`/panel/negocios/${id}/renovar`, { metodo: 'POST', cuerpo: { cantidad, unidad } }),
  cambiarEstado: (id, estado) => pedir(`/panel/negocios/${id}/estado`, { metodo: 'POST', cuerpo: { estado } }),
  // CLIENTE (negocio real) o DEMO (cuenta de prueba, sin vencimiento).
  cambiarTipo: (id, tipo) => pedir(`/panel/negocios/${id}/tipo`, { metodo: 'PUT', cuerpo: { tipo } }),
  // BASICO, COMERCIAL o PRO: límite de comprobantes y mensualidad del negocio.
  cambiarPlan: (id, plan) => pedir(`/panel/negocios/${id}/plan`, { metodo: 'PUT', cuerpo: { plan } }),
  // Comprobantes extra de ciclos cerrados y marcarlos pagados (o devolverlos a pendiente).
  cargos: (id) => pedir(`/panel/negocios/${id}/cargos`),
  marcarCargo: (cargoId, pagado) => pedir(`/panel/cargos/${cargoId}`, { metodo: 'PUT', cuerpo: { pagado } }),
  // WhatsApp del dueño para el recordatorio de vencimiento ('' lo borra).
  cambiarWhatsapp: (id, whatsapp) => pedir(`/panel/negocios/${id}/whatsapp`, { metodo: 'PUT', cuerpo: { whatsapp } }),
  // Anota que ya se le mandó el recordatorio por su vencimiento actual.
  marcarRecordatorio: (id) => pedir(`/panel/negocios/${id}/recordatorio`, { metodo: 'PUT' }),
  fijarVencimiento: (id, fecha) => pedir(`/panel/negocios/${id}/vencimiento`, { metodo: 'PUT', cuerpo: { fecha } }),
  cambiarDireccion: (id, direccion) => pedir(`/panel/negocios/${id}/direccion`, { metodo: 'PUT', cuerpo: { direccion } }),

  codigos: () => pedir('/panel/codigos'),
  generarCodigo: (cantidad, unidad, dias_para_caducar) =>
    pedir('/panel/codigos', { metodo: 'POST', cuerpo: { cantidad, unidad, dias_para_caducar } }),

  facturacion: (id) => pedir(`/panel/negocios/${id}/facturacion`),
  guardarDatos: (id, datos) => pedir(`/panel/negocios/${id}/facturacion/datos`, { metodo: 'PUT', cuerpo: datos }),
  darDeAlta: (id, { archivo, claveCertificado, usuarioSol, claveSol, ambiente, greId, greClave }) => {
    const f = new FormData();
    f.append('certificado', archivo);
    f.append('clave_certificado', claveCertificado || '');
    f.append('usuario_sol', usuarioSol);
    f.append('clave_sol', claveSol);
    f.append('ambiente', ambiente);
    // Credenciales API de SUNAT para guías de remisión (opcionales).
    f.append('gre_client_id', greId || '');
    f.append('gre_client_secret', greClave || '');
    return pedir(`/panel/negocios/${id}/facturacion/alta`, { metodo: 'POST', formulario: f });
  },
  // Establecimiento anexo (Ficha RUC): { activo, codigo, direccion }.
  guardarEstablecimiento: (id, datos) => pedir(`/panel/negocios/${id}/facturacion/establecimiento`, { metodo: 'PUT', cuerpo: datos }),
  cambiarModo: (id, modo) => pedir(`/panel/negocios/${id}/facturacion/modo`, { metodo: 'PUT', cuerpo: { modo } }),
  probar: (id) => pedir(`/panel/negocios/${id}/facturacion/probar`, { metodo: 'POST' }),
  // Usuarios del negocio y restablecer la contraseña de uno (el dueño que la olvidó).
  usuarios: (id) => pedir(`/panel/negocios/${id}/usuarios`),
  restablecerClave: (id, usuarioId, nueva) =>
    pedir(`/panel/negocios/${id}/usuarios/${usuarioId}/clave`, { metodo: 'POST', cuerpo: { nueva } }),
};
