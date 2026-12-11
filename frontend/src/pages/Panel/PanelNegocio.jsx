import { useEffect, useState } from 'react';
import { ArrowLeft, CalendarClock, FileCheck2, Users } from 'lucide-react';
import { panelApi } from '../../api/panel';
import { confirmar } from '../../utils/confirmar';
import PanelFacturacion from './PanelFacturacion';
import PanelUsuarios from './PanelUsuarios';
import { DIAS_RECORDATORIO, fechaCorta, fechaCortaUtc, situacion, soles, textoDias, tonoUso, UNIDADES } from './formato';

/** Ficha de un negocio: su suscripción y su facturación electrónica. */
export default function PanelNegocio({ negocio, onVolver, onActualizado }) {
  const [pestana, setPestana] = useState('SUSCRIPCION');
  const s = situacion(negocio);

  // Vuelve a leer el negocio después de un cambio (estado, fecha, modo).
  const refrescar = async () => {
    try {
      const lista = await panelApi.negocios();
      const actual = lista.find((n) => n.id === negocio.id);
      if (actual) onActualizado(actual);
    } catch {
      // si falla, la ficha sigue mostrando lo último que se leyó
    }
  };

  return (
    <section>
      <button type="button" className="pnl-volver" onClick={onVolver}>
        <ArrowLeft size={16} /> Negocios
      </button>

      <div className="pnl-ficha-cabecera">
        <div>
          <h1>{negocio.nombre}</h1>
          <p>
            {negocio.identificador}
            {negocio.slug && ` · ${window.location.host}/${negocio.slug}`}
            {negocio.usuarios?.length > 0 && ` · usuarios: ${negocio.usuarios.join(', ')}`}
            {negocio.fecha_creacion && ` · cliente desde ${fechaCortaUtc(negocio.fecha_creacion)}`}
          </p>
        </div>
        <span className="pnl-ficha-chips">
          {negocio.tipo === 'DEMO' && <span className="pnl-chip pnl-chip-gris pnl-chip-grande">Demo</span>}
          <span className={`pnl-chip pnl-chip-${s.tono} pnl-chip-grande`}>{s.texto}</span>
        </span>
      </div>

      <div className="pnl-pestanas" role="tablist">
        <button type="button" role="tab" aria-selected={pestana === 'SUSCRIPCION'} className={pestana === 'SUSCRIPCION' ? 'activo' : ''} onClick={() => setPestana('SUSCRIPCION')}>
          <CalendarClock size={16} /> Suscripción
        </button>
        <button type="button" role="tab" aria-selected={pestana === 'FACTURACION'} className={pestana === 'FACTURACION' ? 'activo' : ''} onClick={() => setPestana('FACTURACION')}>
          <FileCheck2 size={16} /> Facturación electrónica
        </button>
        <button type="button" role="tab" aria-selected={pestana === 'USUARIOS'} className={pestana === 'USUARIOS' ? 'activo' : ''} onClick={() => setPestana('USUARIOS')}>
          <Users size={16} /> Usuarios
        </button>
      </div>

      {pestana === 'SUSCRIPCION' && <Suscripcion negocio={negocio} onCambio={refrescar} />}
      {pestana === 'FACTURACION' && <PanelFacturacion negocio={negocio} onCambio={refrescar} />}
      {pestana === 'USUARIOS' && <PanelUsuarios negocio={negocio} />}
    </section>
  );
}

const RAPIDOS = [
  [1, 'meses', '+1 mes'],
  [3, 'meses', '+3 meses'],
  [6, 'meses', '+6 meses'],
  [1, 'anios', '+1 año'],
];

function Suscripcion({ negocio, onCambio }) {
  const [cantidad, setCantidad] = useState('1');
  const [unidad, setUnidad] = useState('meses');
  const [fecha, setFecha] = useState(negocio.fecha_vencimiento || '');
  const [aviso, setAviso] = useState(null); // { tipo: 'ok'|'error', texto }
  const [ocupado, setOcupado] = useState(false);
  const s = situacion(negocio);

  const hacer = async (accion) => {
    setOcupado(true);
    setAviso(null);
    try {
      const r = await accion();
      setAviso({ tipo: 'ok', texto: r.mensaje });
      if (r.fecha_vencimiento !== undefined) setFecha(r.fecha_vencimiento || '');
      await onCambio();
    } catch (e) {
      setAviso({ tipo: 'error', texto: e.message });
    } finally {
      setOcupado(false);
    }
  };

  const renovar = async (n, u) => {
    const etiqueta = UNIDADES.find((x) => x.valor === u);
    const texto = `${n} ${n === 1 ? etiqueta.singular : etiqueta.plural}`;
    const vencido = negocio.dias_restantes === null || negocio.dias_restantes < 0;
    const ok = await confirmar({
      titulo: `¿Renovar ${texto}?`,
      mensaje: vencido
        ? 'Como ya venció (o no tenía fecha), se cuenta desde hoy.'
        : 'Se suma desde su fecha actual: no pierde los días que ya tenía pagados.',
      detalle: { etiqueta: negocio.nombre, valor: `+ ${texto}` },
      textoConfirmar: 'Renovar',
      tipo: 'normal',
      icono: 'tiempo',
    });
    if (ok) hacer(() => panelApi.renovar(negocio.id, n, u));
  };

  const cambiarEstado = async (estado) => {
    if (estado === negocio.estado) return;
    const textos = {
      ACTIVO: ['¿Reactivar el negocio?', 'Vuelve a usar el sistema normalmente (si su fecha no venció).', 'Reactivar', 'normal', 'reactivar'],
      RESTRINGIDO: ['¿Pasar a modo lectura?', 'Podrá entrar y ver su información, pero no vender ni cambiar nada.', 'Modo lectura', 'peligro', 'aviso'],
      SUSPENDIDO: ['¿Suspender el negocio?', 'Nadie del negocio podrá entrar al sistema hasta que lo reactives.', 'Suspender', 'peligro', 'usuario'],
    }[estado];
    const ok = await confirmar({
      titulo: textos[0],
      mensaje: textos[1],
      detalle: { etiqueta: 'Negocio', valor: negocio.nombre },
      textoConfirmar: textos[2],
      tipo: textos[3],
      icono: textos[4],
    });
    if (ok) hacer(() => panelApi.cambiarEstado(negocio.id, estado));
  };

  const guardarFecha = async (nueva) => {
    const ok = await confirmar({
      titulo: nueva ? '¿Cambiar la fecha de vencimiento?' : '¿Dejarlo sin vencimiento?',
      mensaje: nueva ? 'Se reemplaza la fecha actual por esta, sin sumar nada.' : 'No vencerá nunca hasta que le pongas una fecha.',
      detalle: { etiqueta: negocio.nombre, valor: nueva ? fechaCorta(nueva) : 'Sin vencimiento' },
      textoConfirmar: 'Guardar',
      tipo: 'normal',
      icono: 'tiempo',
    });
    if (ok) hacer(() => panelApi.fijarVencimiento(negocio.id, nueva || null));
  };

  const tipo = negocio.tipo || 'CLIENTE';
  const cambiarTipo = async (nuevo) => {
    if (nuevo === tipo) return;
    const ok = await confirmar(
      nuevo === 'DEMO'
        ? {
            titulo: '¿Marcar como demo?',
            mensaje: 'Pasa a la lista de Demos y deja de vencer: queda activa y sin fecha de vencimiento, como Mi Minimarket.',
            detalle: { etiqueta: 'Negocio', valor: negocio.nombre },
            textoConfirmar: 'Marcar como demo',
            tipo: 'normal',
            icono: 'tiempo',
          }
        : {
            titulo: '¿Marcar como cliente?',
            mensaje: 'Pasa a la lista de Clientes. Su suscripción no cambia: si no tiene vencimiento, fíjale uno o renuévalo.',
            detalle: { etiqueta: 'Negocio', valor: negocio.nombre },
            textoConfirmar: 'Marcar como cliente',
            tipo: 'normal',
            icono: 'usuario',
          }
    );
    if (ok) hacer(() => panelApi.cambiarTipo(negocio.id, nuevo));
  };

  // Plan del negocio: cambia su límite de comprobantes y su mensualidad.
  const plan = negocio.plan || 'BASICO';
  const PLANES = [
    ['BASICO', 'Básico', 'S/ 57 · 250 al mes'],
    ['COMERCIAL', 'Comercial', 'S/ 105 · 700 al mes'],
    ['PRO', 'Pro', 'S/ 175 · 1,800 al mes'],
  ];
  const cambiarPlan = async (nuevo) => {
    if (nuevo === plan) return;
    const [, nombre, detalle] = PLANES.find(([valor]) => valor === nuevo);
    const ok = await confirmar({
      titulo: `¿Pasar al plan ${nombre}?`,
      mensaje: 'Desde este ciclo se cuenta con su nuevo límite y su nueva mensualidad. No cambia su vencimiento ni lo que ya emitió.',
      detalle: { etiqueta: negocio.nombre, valor: `${nombre} · ${detalle}` },
      textoConfirmar: `Pasar a ${nombre}`,
      tipo: 'normal',
      icono: 'tiempo',
    });
    if (ok) hacer(() => panelApi.cambiarPlan(negocio.id, nuevo));
  };

  const n = Number(cantidad);
  const cantidadValida = Number.isInteger(n) && n >= 1 && n <= 120;

  return (
    <div className="pnl-rejilla">
      <div className="pnl-caja">
        <h2>Tipo de cuenta</h2>
        <div className="pnl-segmentos" role="radiogroup" aria-label="Tipo de cuenta">
          {[
            ['CLIENTE', 'Cliente (negocio real)'],
            ['DEMO', 'Demo (cuenta de prueba)'],
          ].map(([valor, texto]) => (
            <button
              key={valor}
              type="button"
              role="radio"
              aria-checked={tipo === valor}
              className={tipo === valor ? 'activo' : ''}
              disabled={ocupado}
              onClick={() => cambiarTipo(valor)}
            >
              {texto}
            </button>
          ))}
        </div>
        <p className="pnl-nota">Las demos se listan aparte y no vencen. Los negocios que se registran entran como clientes.</p>
      </div>

      <div className="pnl-caja">
        <h2>Plan</h2>
        <div className="pnl-segmentos" role="radiogroup" aria-label="Plan">
          {PLANES.map(([valor, texto, detalle]) => (
            <button
              key={valor}
              type="button"
              role="radio"
              aria-checked={plan === valor}
              className={plan === valor ? 'activo' : ''}
              disabled={ocupado}
              onClick={() => cambiarPlan(valor)}
              title={detalle}
            >
              {texto}
            </button>
          ))}
        </div>
        <p className="pnl-nota">{PLANES.find(([valor]) => valor === plan)?.[2]}. Si pasa del límite no se le corta: cada comprobante extra se suma a su siguiente mensualidad.</p>
      </div>

      <UsoDelPlan uso={negocio.uso} />

      <CargosExtra negocio={negocio} onCambio={onCambio} />

      <div className="pnl-caja">
        <h2>Estado actual</h2>
        <div className="pnl-estado-grande">
          <div>
            <span>Vence</span>
            <strong>{negocio.fecha_vencimiento ? fechaCorta(negocio.fecha_vencimiento) : 'Sin vencimiento'}</strong>
            {negocio.fecha_vencimiento && <small className={`pnl-texto-${s.tono}`}>{textoDias(negocio.dias_restantes)}</small>}
          </div>
          <div>
            <span>Puede</span>
            <strong>{negocio.acceso === 'COMPLETO' ? 'Usar todo' : negocio.acceso === 'LECTURA' ? 'Solo ver' : 'Nada (bloqueado)'}</strong>
            {negocio.motivo && <small>{negocio.motivo}</small>}
          </div>
        </div>

        <h3>Estado de la cuenta</h3>
        <div className="pnl-segmentos" role="radiogroup" aria-label="Estado de la cuenta">
          {[
            ['ACTIVO', 'Activo'],
            ['RESTRINGIDO', 'Modo lectura'],
            ['SUSPENDIDO', 'Suspendido'],
          ].map(([valor, texto]) => (
            <button
              key={valor}
              type="button"
              role="radio"
              aria-checked={negocio.estado === valor}
              className={`${negocio.estado === valor ? `activo pnl-seg-${valor.toLowerCase()}` : ''}`}
              disabled={ocupado}
              onClick={() => cambiarEstado(valor)}
            >
              {texto}
            </button>
          ))}
        </div>
        <p className="pnl-nota">
          "Modo lectura" es lo mismo que pasa solo cuando vence: entra pero no vende. "Suspendido" no deja ni entrar.
        </p>
      </div>

      <div className="pnl-caja">
        <h2>Renovar</h2>
        <p className="pnl-nota">Igual que canjear un código: suma tiempo y deja la cuenta activa.</p>
        <div className="pnl-rapidos">
          {RAPIDOS.map(([c, u, texto]) => (
            <button key={texto} type="button" className="pnl-boton" disabled={ocupado} onClick={() => renovar(c, u)}>
              {texto}
            </button>
          ))}
        </div>
        <div className="pnl-linea">
          <input
            className="pnl-input-corto"
            inputMode="numeric"
            value={cantidad}
            onChange={(e) => setCantidad(e.target.value.replace(/\D/g, ''))}
            aria-label="Cantidad"
          />
          <select value={unidad} onChange={(e) => setUnidad(e.target.value)} aria-label="Unidad">
            {UNIDADES.map((u) => (
              <option key={u.valor} value={u.valor}>
                {u.plural}
              </option>
            ))}
          </select>
          <button type="button" className="pnl-boton pnl-boton-principal" disabled={ocupado || !cantidadValida} onClick={() => renovar(n, unidad)}>
            Renovar
          </button>
        </div>

        <h3>Corregir la fecha</h3>
        <div className="pnl-linea">
          <input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} aria-label="Fecha de vencimiento" />
          <button type="button" className="pnl-boton" disabled={ocupado || !fecha || fecha === negocio.fecha_vencimiento} onClick={() => guardarFecha(fecha)}>
            Guardar fecha
          </button>
          <button type="button" className="pnl-boton pnl-boton-texto" disabled={ocupado || !negocio.fecha_vencimiento} onClick={() => guardarFecha(null)}>
            Sin vencimiento
          </button>
        </div>
      </div>

      <DireccionDelNegocio negocio={negocio} onCambio={onCambio} />

      <WhatsappDelDueno negocio={negocio} onCambio={onCambio} />

      {aviso && <p className={`pnl-aviso pnl-aviso-${aviso.tipo} pnl-ancho`}>{aviso.texto}</p>}
    </div>
  );
}

/** Dirección propia del negocio en el sistema: <dominio>/<direccion>. */
function DireccionDelNegocio({ negocio, onCambio }) {
  const [direccion, setDireccion] = useState(negocio.slug || '');
  const [aviso, setAviso] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const limpia = direccion
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const enlace = `${window.location.origin}/${negocio.slug || ''}`;

  const guardar = async () => {
    const ok = await confirmar({
      titulo: '¿Cambiar la dirección?',
      mensaje: 'El negocio entrará por la dirección nueva. La anterior deja de funcionar (los enlaces de boletas no cambian).',
      detalle: { etiqueta: negocio.nombre, valor: `${window.location.host}/${limpia}` },
      textoConfirmar: 'Cambiar',
      tipo: 'normal',
      icono: 'tiempo',
    });
    if (!ok) return;
    setOcupado(true);
    setAviso(null);
    try {
      const r = await panelApi.cambiarDireccion(negocio.id, limpia);
      setDireccion(r.slug);
      setAviso({ tipo: 'ok', texto: r.mensaje });
      await onCambio();
    } catch (e) {
      setAviso({ tipo: 'error', texto: e.message });
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div className="pnl-caja pnl-ancho">
      <h2>Dirección del negocio</h2>
      <p className="pnl-nota">
        {negocio.slug ? (
          <>
            Entra por{' '}
            <a href={enlace} target="_blank" rel="noreferrer">
              {window.location.host}/{negocio.slug}
            </a>
            : el login sale con su logo y su color.
          </>
        ) : (
          'Todavía no tiene dirección propia (se le asigna al reiniciar el servidor).'
        )}
      </p>
      <div className="pnl-linea">
        <input
          value={direccion}
          maxLength={30}
          onChange={(e) => setDireccion(e.target.value)}
          placeholder="verane"
          aria-label="Dirección del negocio"
        />
        <button
          type="button"
          className="pnl-boton"
          disabled={ocupado || limpia.length < 3 || limpia === negocio.slug}
          onClick={guardar}
        >
          Guardar dirección
        </button>
      </div>
      {limpia && limpia !== direccion.trim() && <p className="pnl-nota">Quedará como: {window.location.host}/{limpia}</p>}
      {aviso && <p className={`pnl-aviso pnl-aviso-${aviso.tipo}`}>{aviso.texto}</p>}
    </div>
  );
}

/** Boletas y facturas del ciclo frente al plan, y lo que cobrar al renovar. */
function UsoDelPlan({ uso }) {
  if (!uso) {
    return (
      <div className="pnl-caja pnl-ancho">
        <h2>Comprobantes del ciclo</h2>
        <p className="pnl-nota">No se pudo leer la base de este negocio.</p>
      </div>
    );
  }
  const tono = tonoUso(uso);
  return (
    <div className="pnl-caja pnl-ancho pnl-uso pnl-uso-grande">
      <h2>
        Comprobantes del ciclo · {uso.plan} ({soles(uso.precio)})
      </h2>
      <span className="pnl-uso-cifras">
        <strong className={tono !== 'verde' ? `pnl-texto-${tono}` : ''}>{uso.usados}</strong> de {uso.limite} boletas y facturas ·
        del {fechaCorta(uso.ciclo_inicio)} al {fechaCorta(uso.ciclo_fin)}
        {uso.incluye_prueba && ' · primer mes pagado, incluye la prueba gratis'}
      </span>
      <span className="pnl-uso-barra" aria-hidden="true">
        <span className={`pnl-uso-relleno pnl-uso-${tono}`} style={{ width: `${Math.min(100, uso.porcentaje)}%` }} />
      </span>
      {uso.extra > 0 && (
        <p className="pnl-uso-aviso">
          Pasó su plan: {uso.extra} comprobante{uso.extra === 1 ? '' : 's'} extra × {soles(uso.precio_extra)} = {soles(uso.monto_extra)}. En la
          siguiente renovación cobra {soles(uso.total_siguiente)}.
        </p>
      )}
      <dl className="pnl-uso-detalle">
        <div>
          <dt>Boletas</dt>
          <dd>{uso.boletas}</dd>
        </div>
        <div>
          <dt>Facturas</dt>
          <dd>{uso.facturas}</dd>
        </div>
        <div>
          <dt>Próxima mensualidad</dt>
          <dd className={uso.extra > 0 ? 'pnl-texto-rojo' : ''}>{soles(uso.total_siguiente)}</dd>
        </div>
      </dl>
      <p className="pnl-nota">
        Cuentan las boletas y facturas enviadas a SUNAT (también las anuladas). No cuentan notas de crédito, guías, rechazadas ni con error.
        Si pasa del límite no se le corta: sigue emitiendo.
      </p>
    </div>
  );
}

/**
 * Comprobantes extra de ciclos cerrados. Cristhian los marca pagados cuando
 * el cliente los paga; el negocio lo ve al instante en su Suscripción.
 */
function CargosExtra({ negocio, onCambio }) {
  const [cargos, setCargos] = useState(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(null);

  const cargar = () =>
    panelApi
      .cargos(negocio.id)
      .then((lista) => {
        setCargos(lista || []);
        setError('');
      })
      .catch((e) => setError(e.message));

  useEffect(() => {
    cargar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [negocio.id, negocio.pendiente_extra]);

  const marcar = async (cargo, pagado) => {
    const ok = await confirmar({
      titulo: pagado ? '¿Marcar como pagado?' : '¿Volver a pendiente?',
      mensaje: pagado
        ? 'El negocio lo verá como pagado en su Suscripción y ya no se le sumará.'
        : 'Vuelve a quedar como deuda en su Suscripción.',
      detalle: {
        etiqueta: `${fechaCorta(cargo.ciclo_inicio)} – ${fechaCorta(cargo.ciclo_fin)}`,
        valor: `${cargo.extra} extra · ${soles(cargo.monto)}`,
      },
      textoConfirmar: pagado ? 'Marcar pagado' : 'Volver a pendiente',
      tipo: 'normal',
      icono: 'tiempo',
    });
    if (!ok) return;
    setOcupado(cargo.id);
    try {
      await panelApi.marcarCargo(cargo.id, pagado);
      await cargar();
      onCambio?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setOcupado(null);
    }
  };

  const pendiente = (cargos || []).filter((c) => c.estado === 'PENDIENTE').reduce((s, c) => s + c.monto, 0);

  return (
    <div className="pnl-caja pnl-ancho">
      <h2>Comprobantes extra de ciclos cerrados</h2>
      {error && <p className="pnl-aviso pnl-aviso-error">{error}</p>}
      {!cargos ? (
        <p className="pnl-nota">Cargando...</p>
      ) : cargos.length === 0 ? (
        <p className="pnl-nota">No tiene comprobantes extra de ciclos anteriores.</p>
      ) : (
        <>
          <ul className="pnl-cargos">
            {cargos.map((c) => (
              <li key={c.id} className="pnl-cargo">
                <span>
                  <strong>
                    {fechaCorta(c.ciclo_inicio)} – {fechaCorta(c.ciclo_fin)}
                  </strong>
                  <small>
                    {c.usados} de {c.limite} · {c.extra} extra × {soles(c.precio_extra)}
                  </small>
                </span>
                <span className={c.estado === 'PAGADO' ? 'pnl-texto-verde' : 'pnl-texto-rojo'}>
                  {soles(c.monto)} · {c.estado === 'PAGADO' ? `Pagado ${c.pagado_en ? fechaCorta(c.pagado_en) : ''}` : 'Pendiente'}
                </span>
                <button
                  type="button"
                  className="pnl-boton"
                  disabled={ocupado === c.id}
                  onClick={() => marcar(c, c.estado !== 'PAGADO')}
                >
                  {c.estado === 'PAGADO' ? 'Volver a pendiente' : 'Marcar pagado'}
                </button>
              </li>
            ))}
          </ul>
          <p className="pnl-nota">
            {pendiente > 0 ? (
              <>
                Por cobrar: <strong className="pnl-texto-rojo">{soles(pendiente)}</strong>. Márcalo pagado cuando el cliente te lo pague.
              </>
            ) : (
              'Todo pagado.'
            )}
          </p>
        </>
      )}
    </div>
  );
}

/** Celular del dueño para el recordatorio de vencimiento por WhatsApp. */
function WhatsappDelDueno({ negocio, onCambio }) {
  const [numero, setNumero] = useState(negocio.whatsapp ? `+${negocio.whatsapp}` : '');
  const [aviso, setAviso] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const telefono = negocio.facturacion?.telefono;

  const guardar = async () => {
    setOcupado(true);
    setAviso(null);
    try {
      const r = await panelApi.cambiarWhatsapp(negocio.id, numero);
      setNumero(r.whatsapp ? `+${r.whatsapp}` : '');
      setAviso({ tipo: 'ok', texto: r.whatsapp ? 'WhatsApp guardado.' : 'Se borró: se usará el teléfono del negocio.' });
      await onCambio();
    } catch (e) {
      setAviso({ tipo: 'error', texto: e.message });
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div className="pnl-caja pnl-ancho">
      <h2>WhatsApp del dueño</h2>
      <p className="pnl-nota">
        A este número le escribes desde "Recordar vencimiento" cuando le falten {DIAS_RECORDATORIO} días o menos.
        {telefono ? ` Si lo dejas vacío se usa el teléfono del negocio (${telefono}).` : ' El negocio no tiene teléfono en su Configuración.'}
      </p>
      <div className="pnl-linea">
        <input value={numero} onChange={(e) => setNumero(e.target.value)} placeholder="987 654 321" inputMode="tel" aria-label="WhatsApp del dueño" />
        <button type="button" className="pnl-boton" disabled={ocupado || numero === (negocio.whatsapp ? `+${negocio.whatsapp}` : '')} onClick={guardar}>
          Guardar
        </button>
      </div>
      {aviso && <p className={`pnl-aviso pnl-aviso-${aviso.tipo}`}>{aviso.texto}</p>}
    </div>
  );
}
