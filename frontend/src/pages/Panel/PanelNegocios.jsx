import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronRight, MessageCircle, Plus, RefreshCw, Search } from 'lucide-react';
import { panelApi } from '../../api/panel';
import PanelNuevoNegocio from './PanelNuevoNegocio';
import {
  DIAS_RECORDATORIO,
  enlaceWhatsapp,
  fechaCorta,
  mensajeRecordatorio,
  modoFacturacion,
  numeroWhatsapp,
  recordatorioEnviado,
  situacion,
  soles,
  textoDias,
  tonoUso,
} from './formato';

/** Todos los negocios, con su suscripción y su modo de facturación. */
export default function PanelNegocios({ onAbrir }) {
  const [negocios, setNegocios] = useState(null);
  const [error, setError] = useState('');
  const [buscar, setBuscar] = useState('');
  const [filtro, setFiltro] = useState('TODOS');
  // Clientes (negocios reales) o Demos (cuentas de prueba): todo lo de abajo
  // (contadores, filtros y búsqueda) es dentro del grupo elegido.
  const [grupo, setGrupo] = useState('CLIENTE');
  const [cargando, setCargando] = useState(false);
  const [creando, setCreando] = useState(false);

  const cargar = async () => {
    setCargando(true);
    setError('');
    try {
      setNegocios(await panelApi.negocios());
    } catch (e) {
      setError(e.message);
    } finally {
      setCargando(false);
    }
  };

  useEffect(() => {
    let vivo = true;
    panelApi
      .negocios()
      .then((lista) => vivo && setNegocios(lista))
      .catch((e) => vivo && setError(e.message));
    return () => {
      vivo = false;
    };
  }, []);

  const tipoDe = (n) => n.tipo || 'CLIENTE';
  const porGrupo = useMemo(
    () => ({
      CLIENTE: (negocios || []).filter((n) => tipoDe(n) === 'CLIENTE'),
      DEMO: (negocios || []).filter((n) => tipoDe(n) === 'DEMO'),
    }),
    [negocios]
  );

  const conteo = useMemo(() => {
    const lista = porGrupo[grupo];
    const tono = (n) => situacion(n).tono;
    return {
      TODOS: lista.length,
      AL_DIA: lista.filter((n) => tono(n) === 'verde').length,
      ATENCION: lista.filter((n) => tono(n) !== 'verde').length,
      DIRECTO: lista.filter((n) => n.facturacion?.modo === 'DIRECTO').length,
      EXCESO: lista.filter((n) => n.uso?.extra > 0).length,
      PENDIENTE: lista.filter((n) => n.pendiente_extra > 0).length,
    };
  }, [porGrupo, grupo]);

  const visibles = useMemo(() => {
    const texto = buscar.trim().toLowerCase();
    return porGrupo[grupo]
      .filter((n) => {
        if (filtro === 'AL_DIA') return situacion(n).tono === 'verde';
        if (filtro === 'ATENCION') return situacion(n).tono !== 'verde';
        if (filtro === 'DIRECTO') return n.facturacion?.modo === 'DIRECTO';
        if (filtro === 'EXCESO') return n.uso?.extra > 0;
        if (filtro === 'PENDIENTE') return n.pendiente_extra > 0;
        return true;
      })
      .filter(
        (n) =>
          !texto ||
          [n.nombre, n.identificador, n.facturacion?.ruc, ...(n.usuarios || [])].some((v) => (v || '').toLowerCase().includes(texto))
      );
  }, [porGrupo, grupo, buscar, filtro]);

  const FILTROS = [
    ['TODOS', 'Todos'],
    ['AL_DIA', 'Al día'],
    ['ATENCION', 'Requieren atención'],
    ['DIRECTO', 'Emisión directa'],
    ['EXCESO', 'Pasaron su plan'],
    ['PENDIENTE', 'Extra por cobrar'],
  ];

  return (
    <section>
      <div className="pnl-titulo">
        <div>
          <h1>Negocios</h1>
          <p>Suscripción y facturación de cada cliente de Monspeet.</p>
        </div>
        <div className="pnl-acciones">
          <button type="button" className="pnl-boton" onClick={() => setCreando((v) => !v)}>
            <Plus size={15} /> Nuevo negocio
          </button>
          <button type="button" className="pnl-boton" onClick={cargar} disabled={cargando}>
            <RefreshCw size={15} className={cargando ? 'pnl-girando' : ''} /> Actualizar
          </button>
        </div>
      </div>

      {creando && <PanelNuevoNegocio onCreado={cargar} onCerrar={() => setCreando(false)} />}

      {negocios && <Recordatorios negocios={porGrupo.CLIENTE} onCambio={cargar} onAbrir={onAbrir} />}

      <div className="pnl-segmentos pnl-grupos" role="radiogroup" aria-label="Tipo de negocio">
        {[
          ['CLIENTE', 'Clientes'],
          ['DEMO', 'Demos'],
        ].map(([valor, texto]) => (
          <button
            key={valor}
            type="button"
            role="radio"
            aria-checked={grupo === valor}
            className={grupo === valor ? 'activo' : ''}
            onClick={() => {
              setGrupo(valor);
              setFiltro('TODOS');
            }}
          >
            {texto} <span className="pnl-grupo-numero">{negocios ? porGrupo[valor].length : '—'}</span>
          </button>
        ))}
      </div>

      <div className="pnl-resumen">
        {FILTROS.map(([clave, texto]) => (
          <button
            key={clave}
            type="button"
            className={`pnl-tarjeta${filtro === clave ? ' activo' : ''}${(clave === 'ATENCION' && conteo.ATENCION > 0) || (clave === 'EXCESO' && conteo.EXCESO > 0) || (clave === 'PENDIENTE' && conteo.PENDIENTE > 0) ? ' alerta' : ''}`}
            onClick={() => setFiltro(clave)}
          >
            <strong>{negocios ? conteo[clave] : '—'}</strong>
            <span>{texto}</span>
          </button>
        ))}
      </div>

      <label className="pnl-buscar">
        <Search size={16} />
        <input value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Buscar por nombre, identificador, RUC o usuario" />
      </label>

      {error && <p className="pnl-error">{error}</p>}
      {!negocios && !error && <p className="pnl-tenue">Cargando negocios...</p>}

      {negocios && (
        <div className="pnl-tabla" role="table" aria-label="Negocios">
          <div className="pnl-fila pnl-fila-cabecera" role="row">
            <span role="columnheader">Negocio</span>
            <span role="columnheader">Suscripción</span>
            <span role="columnheader">Vence</span>
            <span role="columnheader">Facturación</span>
            <span role="columnheader">Comprobantes del ciclo</span>
            <span aria-hidden="true" />
          </div>
          {visibles.map((n) => {
            const s = situacion(n);
            const f = modoFacturacion(n.facturacion);
            return (
              <button key={n.id} type="button" className="pnl-fila" role="row" onClick={() => onAbrir(n)}>
                <span className="pnl-negocio" role="cell">
                  <strong>{n.nombre}</strong>
                  <small>
                    {n.identificador}
                    {n.facturacion?.ruc ? ` · RUC ${n.facturacion.ruc}` : ''}
                  </small>
                </span>
                <span role="cell">
                  <span className={`pnl-chip pnl-chip-${s.tono}`}>{s.texto}</span>
                </span>
                <span className="pnl-vence" role="cell">
                  <strong>{n.fecha_vencimiento ? fechaCorta(n.fecha_vencimiento) : '—'}</strong>
                  <small className={s.tono !== 'verde' ? `pnl-texto-${s.tono}` : ''}>{textoDias(n.dias_restantes)}</small>
                </span>
                <span role="cell">
                  <span className={`pnl-chip pnl-chip-${f.tono}`}>{f.texto}</span>
                </span>
                <UsoCorto uso={n.uso} pendiente={n.pendiente_extra} />
                <ChevronRight size={18} className="pnl-flecha" aria-hidden="true" />
              </button>
            );
          })}
          {visibles.length === 0 && (
            <p className="pnl-tenue pnl-vacio">
              {porGrupo[grupo].length === 0
                ? grupo === 'DEMO'
                  ? 'Todavía no hay demos. Marca una cuenta como demo desde su ficha.'
                  : 'Todavía no hay clientes.'
                : 'Ningún negocio coincide.'}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** Barra corta del plan en la lista: "132 / 250" y lo extra si pasó. */
function UsoCorto({ uso, pendiente = 0 }) {
  if (!uso) {
    return (
      <span className="pnl-uso" role="cell">
        <small className="pnl-tenue">Sin datos</small>
      </span>
    );
  }
  const tono = tonoUso(uso);
  return (
    <span className="pnl-uso" role="cell" title={`Ciclo ${fechaCorta(uso.ciclo_inicio)} – ${fechaCorta(uso.ciclo_fin)}${uso.incluye_prueba ? ' (incluye la prueba gratis)' : ''}`}>
      <span className="pnl-uso-cifras">
        <strong className={tono !== 'verde' ? `pnl-texto-${tono}` : ''}>{uso.usados}</strong> / {uso.limite}
      </span>
      <span className="pnl-uso-barra" aria-hidden="true">
        <span className={`pnl-uso-relleno pnl-uso-${tono}`} style={{ width: `${Math.min(100, uso.porcentaje)}%` }} />
      </span>
      <small className={uso.extra > 0 ? 'pnl-texto-rojo' : ''}>
        {String(uso.plan || '').replace(/^Plan /i, '').replace(/^./, (c) => c.toUpperCase())} ·{' '}
        {uso.extra > 0 ? `+${uso.extra} extra · ${soles(uso.monto_extra)}` : `Quedan ${uso.limite - uso.usados}`}
      </small>
      {pendiente > 0 && <small className="pnl-texto-rojo">Extra por cobrar: {soles(pendiente)}</small>}
    </span>
  );
}

/**
 * Clientes que vencen en los próximos días (hasta hoy), con un botón que abre
 * WhatsApp con el recordatorio ya escrito. Al enviarlo queda "Enviado" hasta
 * que renueve (el aviso dentro del sistema solo lo ve el admin y no sale en el POS).
 */
function Recordatorios({ negocios, onCambio, onAbrir }) {
  const [ocupado, setOcupado] = useState(null);
  const [error, setError] = useState('');
  const [numeros, setNumeros] = useState({});

  const lista = negocios
    .filter((n) => n.estado !== 'SUSPENDIDO' && n.dias_restantes != null && n.dias_restantes >= 0 && n.dias_restantes <= DIAS_RECORDATORIO)
    .sort((a, b) => a.dias_restantes - b.dias_restantes);
  if (lista.length === 0) return null;
  const pendientes = lista.filter((n) => !recordatorioEnviado(n)).length;

  const enviar = async (n, numero) => {
    // Primero se abre WhatsApp (en el mismo clic, para que el navegador no lo bloquee).
    window.open(enlaceWhatsapp(numero, mensajeRecordatorio(n)), '_blank', 'noopener');
    setOcupado(n.id);
    setError('');
    try {
      await panelApi.marcarRecordatorio(n.id);
      await onCambio();
    } catch (e) {
      setError(e.message);
    } finally {
      setOcupado(null);
    }
  };

  const guardarNumero = async (n) => {
    setOcupado(n.id);
    setError('');
    try {
      await panelApi.cambiarWhatsapp(n.id, numeros[n.id] || '');
      await onCambio();
    } catch (e) {
      setError(e.message);
    } finally {
      setOcupado(null);
    }
  };

  return (
    <div className="pnl-caja pnl-recordatorios">
      <h2>
        Recordar vencimiento{' '}
        <span className={`pnl-chip pnl-chip-${pendientes > 0 ? 'ambar' : 'verde'}`}>
          {pendientes > 0 ? `${pendientes} por escribir` : 'Todos avisados'}
        </span>
      </h2>
      <p className="pnl-nota">Clientes que vencen en {DIAS_RECORDATORIO} días o menos. El botón abre tu WhatsApp con el mensaje listo; revísalo y envíalo.</p>
      <ul className="pnl-recordatorio-lista">
        {lista.map((n) => {
          const numero = numeroWhatsapp(n);
          const enviado = recordatorioEnviado(n);
          return (
            <li key={n.id} className="pnl-recordatorio">
              <button type="button" className="pnl-boton-texto pnl-recordatorio-negocio" onClick={() => onAbrir(n)}>
                <strong>{n.nombre}</strong>
                <small className={n.dias_restantes <= 1 ? 'pnl-texto-rojo' : 'pnl-texto-ambar'}>
                  {textoDias(n.dias_restantes)} · {fechaCorta(n.fecha_vencimiento)}
                </small>
              </button>
              {numero ? (
                <>
                  <small className="pnl-tenue">+{numero}{!n.whatsapp ? ' (teléfono del negocio)' : ''}</small>
                  <button
                    type="button"
                    className={`pnl-boton${enviado ? '' : ' pnl-boton-principal'}`}
                    disabled={ocupado === n.id}
                    onClick={() => enviar(n, numero)}
                  >
                    {enviado ? <Check size={15} /> : <MessageCircle size={15} />} {enviado ? 'Enviado · reenviar' : 'Enviar por WhatsApp'}
                  </button>
                </>
              ) : (
                <span className="pnl-linea">
                  <input
                    value={numeros[n.id] || ''}
                    onChange={(e) => setNumeros((v) => ({ ...v, [n.id]: e.target.value }))}
                    placeholder="Celular del dueño"
                    inputMode="tel"
                    aria-label={`WhatsApp de ${n.nombre}`}
                  />
                  <button type="button" className="pnl-boton" disabled={ocupado === n.id || !(numeros[n.id] || '').trim()} onClick={() => guardarNumero(n)}>
                    Guardar
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {error && <p className="pnl-error">{error}</p>}
    </div>
  );
}
