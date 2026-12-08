import { useEffect, useState } from 'react';
import { Lock, LogOut, MessageCircle, MonitorSmartphone, Pencil, X } from 'lucide-react';
import { api, guardarTokenSesion } from '../api/api';
import { etiquetaRol } from '../utils/menu';
import './PanelPerfil.css';

// Panel "Mi perfil": se abre al tocar la tarjeta del usuario (Sidebar,
// Menú arriba y celular). Cualquier usuario cambia aquí su propia
// contraseña (pide la actual) y cierra su sesión en otros equipos; el
// administrador además edita su nombre y ve los días de su suscripción.
// Las claves y nombres de los trabajadores siguen en Configuración → Usuarios.

const SOPORTE_WHATSAPP = '51910372220';
const CLAVE_VACIA = { actual: '', nueva: '', repetir: '' };

function textoSuscripcion(dias) {
  if (dias == null) return null;
  if (dias < 0) return { texto: 'Vencida', tono: 'mal' };
  if (dias === 0) return { texto: 'Vence hoy', tono: 'mal' };
  if (dias === 1) return { texto: 'Vence mañana', tono: 'aviso' };
  return { texto: `Vence en ${dias} días`, tono: dias <= 5 ? 'aviso' : 'bien' };
}

export default function PanelPerfil({
  usuario,
  nombreTienda,
  diasRestantesSuscripcion,
  onLogout,
  onCerrar,
  onNombreCambiado,
  variante = 'lateral',
}) {
  const esAdmin = usuario?.rol_id === 1;
  const [vista, setVista] = useState(null); // null | 'CLAVE' | 'NOMBRE'
  const [clave, setClave] = useState(CLAVE_VACIA);
  const [nombre, setNombre] = useState(usuario?.nombre || '');
  const [ocupado, setOcupado] = useState(false);
  const [mensaje, setMensaje] = useState(null);

  // Escape cierra el panel.
  useEffect(() => {
    const alTeclear = (e) => e.key === 'Escape' && onCerrar();
    window.addEventListener('keydown', alTeclear);
    return () => window.removeEventListener('keydown', alTeclear);
  }, [onCerrar]);

  if (!usuario) return null;

  const abrir = (v) => {
    setMensaje(null);
    setClave(CLAVE_VACIA);
    setNombre(usuario.nombre || '');
    setVista((actual) => (actual === v ? null : v));
  };

  const cambiarClave = async (e) => {
    e.preventDefault();
    const error = (texto) => setMensaje({ tipo: 'error', texto });
    if (!clave.actual) return error('Escribe tu contraseña actual.');
    if (clave.nueva.length < 8) return error('La contraseña nueva debe tener al menos 8 caracteres.');
    if (clave.nueva !== clave.repetir) return error('La contraseña nueva no coincide al repetirla.');
    if (clave.nueva === clave.actual) return error('La contraseña nueva debe ser distinta de la actual.');
    setOcupado(true);
    setMensaje(null);
    try {
      const r = await api.cambiarMiClave(clave.actual, clave.nueva);
      guardarTokenSesion(r?.token);
      setClave(CLAVE_VACIA);
      setVista(null);
      setMensaje({ tipo: 'exito', texto: r?.mensaje || 'Contraseña cambiada.' });
    } catch (err) {
      error(err.message);
    } finally {
      setOcupado(false);
    }
  };

  const cerrarOtras = async () => {
    setOcupado(true);
    setMensaje(null);
    setVista(null);
    try {
      const r = await api.cerrarOtrasSesiones();
      guardarTokenSesion(r?.token);
      setMensaje({ tipo: 'exito', texto: r?.mensaje || 'Se cerró tu sesión en los demás equipos.' });
    } catch (err) {
      setMensaje({ tipo: 'error', texto: err.message });
    } finally {
      setOcupado(false);
    }
  };

  const guardarNombre = async (e) => {
    e.preventDefault();
    const limpio = nombre.split(/\s+/).filter(Boolean).join(' ');
    if (!limpio) return setMensaje({ tipo: 'error', texto: 'Escribe tu nombre completo.' });
    if (limpio === usuario.nombre) return setVista(null);
    setOcupado(true);
    setMensaje(null);
    try {
      await api.usuarioCambiarNombre(usuario.id, limpio);
      onNombreCambiado?.(limpio);
      setVista(null);
      setMensaje({ tipo: 'exito', texto: 'Nombre actualizado.' });
    } catch (err) {
      setMensaje({ tipo: 'error', texto: err.message });
    } finally {
      setOcupado(false);
    }
  };

  const textoAyuda = `Hola, necesito ayuda con Monspeet POS. Negocio: ${nombreTienda || ''}. Usuario: ${usuario.username || usuario.nombre}.`;
  const enlaceAyuda = `https://wa.me/${SOPORTE_WHATSAPP}?text=${encodeURIComponent(textoAyuda)}`;
  const suscripcion = esAdmin ? textoSuscripcion(diasRestantesSuscripcion) : null;

  const campoClave = (k, etiqueta, autoComplete) => (
    <label className="perfil-campo">
      <span>{etiqueta}</span>
      <input
        type="password"
        autoComplete={autoComplete}
        value={clave[k]}
        onChange={(e) => setClave({ ...clave, [k]: e.target.value })}
      />
    </label>
  );

  return (
    <div className={`perfil-capa perfil-${variante}`} onClick={onCerrar}>
      <div className="perfil-panel" role="dialog" aria-label="Mi perfil" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="perfil-cerrar" onClick={onCerrar} aria-label="Cerrar">
          <X size={16} />
        </button>

        <div className="perfil-encabezado">
          <span className="perfil-avatar">{(usuario.nombre || '?').charAt(0).toUpperCase()}</span>
          <div className="perfil-quien">
            <div className="perfil-nombre-fila">
              <strong className="perfil-nombre">{usuario.nombre}</strong>
              {esAdmin && (
                <button type="button" className="perfil-editar" onClick={() => abrir('NOMBRE')} aria-label="Editar mi nombre" title="Editar mi nombre">
                  <Pencil size={13} />
                </button>
              )}
            </div>
            <span className="perfil-rol">
              {etiquetaRol(usuario)}
              {usuario.username ? ` · usuario: ${usuario.username}` : ''}
            </span>
          </div>
        </div>

        {vista === 'NOMBRE' && (
          <form className="perfil-form" onSubmit={guardarNombre}>
            <label className="perfil-campo">
              <span>Mi nombre completo</span>
              <input value={nombre} maxLength={80} autoFocus onChange={(e) => setNombre(e.target.value)} />
            </label>
            <div className="perfil-form-botones">
              <button type="button" className="perfil-boton-sec" onClick={() => setVista(null)}>
                Cancelar
              </button>
              <button type="submit" className="perfil-boton" disabled={ocupado}>
                {ocupado ? 'Guardando...' : 'Guardar'}
              </button>
            </div>
          </form>
        )}

        <div className="perfil-datos">
          <div className="perfil-dato">
            <span>Negocio</span>
            <span>{nombreTienda}</span>
          </div>
          {suscripcion && (
            <div className="perfil-dato">
              <span>Suscripción</span>
              <span className={`perfil-tono-${suscripcion.tono}`}>{suscripcion.texto}</span>
            </div>
          )}
        </div>

        {mensaje && <p className={`perfil-mensaje perfil-mensaje-${mensaje.tipo}`}>{mensaje.texto}</p>}

        <div className="perfil-acciones">
          <button type="button" className="perfil-accion" onClick={() => abrir('CLAVE')} aria-expanded={vista === 'CLAVE'}>
            <Lock size={16} />
            Cambiar mi contraseña
          </button>
          {vista === 'CLAVE' && (
            <form className="perfil-form" onSubmit={cambiarClave}>
              {campoClave('actual', 'Contraseña actual', 'current-password')}
              {campoClave('nueva', 'Contraseña nueva (mínimo 8 caracteres)', 'new-password')}
              {campoClave('repetir', 'Repite la contraseña nueva', 'new-password')}
              <p className="perfil-nota">Al cambiarla se cierra tu sesión en los demás equipos; en este sigues conectado.</p>
              <div className="perfil-form-botones">
                <button type="button" className="perfil-boton-sec" onClick={() => setVista(null)}>
                  Cancelar
                </button>
                <button type="submit" className="perfil-boton" disabled={ocupado}>
                  {ocupado ? 'Guardando...' : 'Cambiar contraseña'}
                </button>
              </div>
            </form>
          )}
          <button type="button" className="perfil-accion" onClick={cerrarOtras} disabled={ocupado}>
            <MonitorSmartphone size={16} />
            Cerrar sesión en otros equipos
          </button>
          <a className="perfil-accion" href={enlaceAyuda} target="_blank" rel="noopener noreferrer">
            <MessageCircle size={16} />
            Ayuda por WhatsApp
          </a>
        </div>

        <div className="perfil-pie">
          <button type="button" className="perfil-accion perfil-salir" onClick={onLogout}>
            <LogOut size={16} />
            Cerrar sesión
          </button>
        </div>
      </div>
    </div>
  );
}
