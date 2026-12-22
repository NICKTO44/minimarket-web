import { useState, useEffect } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, ReceiptText } from 'lucide-react';
import { api, esSinConexion } from '../../api/api';
import { cajaProvisional, encolar, programarSincronizacion } from '../../utils/sinConexion';
import { ventasDeCajaPorMetodo } from '../../utils/metodoPago';
import { fechaHoraLima, textoDiferencia } from '../../utils/formato';
import { etiquetaMetodo } from '../../utils/gastos';
import FormularioGasto from '../../components/FormularioGasto';
import MovimientoCaja from '../../components/MovimientoCaja';
import CajaDolares from './CajaDolares';
import './Caja.css';

const NOMBRE_MOVIMIENTO = { GASTO: 'Gasto', RETIRO: 'Retiro', INGRESO: 'Ingreso' };

const efectivoDe = (c) => c.monto_inicial + c.ventas_efectivo + c.ingresos_total - c.retiros_total - c.gastos_total;

// Módulo "Varias cajas": el administrador ve las cajas abiertas de los
// demás vendedores y puede cerrar cualquiera (con el efectivo contado).
function OtrasCajas({ cajas, usuario, onCerrada }) {
  const [cerrando, setCerrando] = useState(null);
  const [contado, setContado] = useState('');
  const [procesando, setProcesando] = useState(false);
  const [error, setError] = useState(null);

  if (cajas.length === 0) return null;

  const cerrar = async (c) => {
    const monto = parseFloat(contado);
    if (isNaN(monto) || monto < 0) {
      setError('Ingresa el efectivo contado de esa caja.');
      return;
    }
    setProcesando(true);
    setError(null);
    try {
      await api.cajaCerrar({
        caja_id: c.id,
        usuario_id: usuario.id,
        usuario_rol_id: usuario.rol_id,
        monto_contado: monto,
        observaciones: `Cerrada por ${usuario?.nombre || 'el administrador'}`,
      });
      setCerrando(null);
      setContado('');
      onCerrada(`Caja de ${c.usuario_nombre} cerrada. Diferencia: ${textoDiferencia(monto - efectivoDe(c))}.`);
    } catch (e) {
      setError(e.message);
    } finally {
      setProcesando(false);
    }
  };

  return (
    <div className="caja-card">
      <h2>Cajas de los vendedores</h2>
      <p className="caja-subtitulo">Abiertas ahora, cada una en su computadora.</p>
      {cajas.map((c) => (
        <div key={c.id} className="caja-otra">
          <div className="caja-encabezado">
            <strong>{c.usuario_nombre}</strong>
            <span className="caja-badge">Desde {fechaHoraLima(c.fecha_apertura)}</span>
          </div>
          <div className="caja-resumen-fila">
            <span>Vendido ({c.numero_transacciones} ventas)</span>
            <strong>S/ {c.total_ventas.toFixed(2)}</strong>
          </div>
          <div className="caja-resumen-fila">
            <span>Efectivo esperado</span>
            <strong>S/ {efectivoDe(c).toFixed(2)}</strong>
          </div>
          {cerrando === c.id ? (
            <>
              <label className="caja-label">Efectivo contado de esta caja</label>
              <input type="number" placeholder="0.00" value={contado} onChange={(e) => setContado(e.target.value)} />
              {error && <p className="caja-mensaje caja-mensaje-error">{error}</p>}
              <div className="caja-mov-acciones">
                <button type="button" onClick={() => cerrar(c)} disabled={procesando}>
                  {procesando ? 'Cerrando...' : 'Confirmar cierre'}
                </button>
                <button type="button" onClick={() => { setCerrando(null); setError(null); }} disabled={procesando}>
                  Cancelar
                </button>
              </div>
            </>
          ) : (
            <div className="caja-mov-acciones">
              <button type="button" onClick={() => { setCerrando(c.id); setContado(''); setError(null); }}>
                Cerrar esta caja
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// sinConexion: módulo "Venta sin conexión" (sin internet se puede abrir la
// caja y registrar gastos de caja; se suben al volver la conexión).
// variasCajas: módulo "Varias cajas" (cada vendedor abre la suya; el
// administrador ve además las de los demás).
// dolares: módulo "Dólares" (con caja en dólares, su tarjeta aparece aquí).
// ciego (módulo "Cierre a ciegas", solo para quien no es administrador): no
// se muestran ventas, efectivo esperado ni diferencia; solo se cuenta y se cierra.
export default function Caja({ usuario, sinConexion = false, variasCajas = false, esAdmin = false, dolares = false, ciego = false }) {
  const [caja, setCaja] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [montoInicial, setMontoInicial] = useState('');
  const [montoContado, setMontoContado] = useState('');
  const [observaciones, setObservaciones] = useState('');
  const [procesando, setProcesando] = useState(false);
  const [mensaje, setMensaje] = useState(null);
  const [resumenCierre, setResumenCierre] = useState(null);
  // Gastos, retiros e ingresos del turno, y la ventana abierta para
  // registrar uno ('GASTO' | 'RETIRO' | 'INGRESO').
  const [movimientos, setMovimientos] = useState([]);
  const [ventana, setVentana] = useState(null);
  // Con "Varias cajas": las cajas abiertas de los demás (solo el administrador).
  const [otrasCajas, setOtrasCajas] = useState([]);
  const conOtras = variasCajas && esAdmin;

  const cargarCaja = () => {
    setCargando(true);
    api
      .cajaAbierta()
      .then((c) => {
        setCaja(c);
        if (c) api.cajaMovimientos().then(setMovimientos).catch(() => setMovimientos([]));
        else setMovimientos([]);
        if (conOtras) {
          api
            .cajasAbiertas()
            .then((todas) => setOtrasCajas((todas || []).filter((o) => o.id !== c?.id)))
            .catch(() => setOtrasCajas([]));
        }
      })
      .catch(() => setCaja(null))
      .finally(() => setCargando(false));
  };

  const otraCerrada = (texto) => {
    setMensaje({ tipo: 'exito', texto });
    cargarCaja();
  };

  const panelOtras = conOtras && <OtrasCajas cajas={otrasCajas} usuario={usuario} onCerrada={otraCerrada} />;

  const movimientoGuardado = (texto) => {
    setVentana(null);
    setMensaje({ tipo: 'exito', texto });
    cargarCaja();
  };

  useEffect(() => {
    cargarCaja();
  }, []);

  // El efectivo esperado SOLO considera ventas en efectivo — las ventas
  // por tarjeta/transferencia/Yape no afectan el conteo físico de billetes.
  const efectivoEsperado = caja
    ? caja.monto_inicial + caja.ventas_efectivo + caja.ingresos_total - caja.retiros_total - caja.gastos_total
    : 0;

  const diferencia = montoContado !== '' ? parseFloat(montoContado) - efectivoEsperado : null;

  const abrirCaja = async () => {
    setMensaje(null);
    const monto = parseFloat(montoInicial);
    if (isNaN(monto) || monto < 0) {
      setMensaje({ tipo: 'error', texto: 'Ingresa un monto inicial válido.' });
      return;
    }
    setProcesando(true);
    try {
      await api.cajaAbrir({
        usuario_id: usuario.id,
        numero_caja: 1,
        monto_inicial: monto,
        observaciones: observaciones || null,
      });
      setMontoInicial('');
      setObservaciones('');
      setMensaje({ tipo: 'exito', texto: 'Caja abierta correctamente.' });
      cargarCaja();
    } catch (e) {
      if (sinConexion && esSinConexion(e)) {
        await abrirSinConexion(monto);
      } else {
        setMensaje({ tipo: 'error', texto: e.message });
      }
    } finally {
      setProcesando(false);
    }
  };

  // Sin internet: la apertura queda guardada en el equipo y se sube al
  // volver la conexión. Mientras tanto se ve una caja provisional.
  const abrirSinConexion = async (monto) => {
    await encolar('ABRIR_CAJA', { monto_inicial: monto, observaciones: observaciones || null }, { total: monto, descripcion: 'Monto inicial' });
    await cajaProvisional({
      id: null,
      provisional: true,
      usuario_nombre: usuario?.nombre || '',
      monto_inicial: monto,
      ventas_efectivo: 0,
      ventas_tarjeta: 0,
      ventas_transferencia: 0,
      ventas_yape: 0,
      ventas_plin: 0,
      ventas_yape_plin: 0,
      detalle_billeteras: true,
      total_ventas: 0,
      numero_transacciones: 0,
      devoluciones_monto: 0,
      retiros_total: 0,
      ingresos_total: 0,
      gastos_total: 0,
      fecha_apertura: new Date().toISOString().slice(0, 19).replace('T', ' '),
    });
    programarSincronizacion(2000);
    setMontoInicial('');
    setObservaciones('');
    setMensaje({ tipo: 'exito', texto: 'Caja abierta sin internet. Se registrará en el sistema al volver la conexión.' });
    cargarCaja();
  };

  const cerrarCaja = async () => {
    setMensaje(null);
    const monto = parseFloat(montoContado);
    if (isNaN(monto) || monto < 0) {
      setMensaje({ tipo: 'error', texto: 'Ingresa el monto contado en efectivo.' });
      return;
    }
    if (sinConexion && caja?.provisional) {
      setMensaje({ tipo: 'error', texto: 'Esta caja se abrió sin internet: ciérrala cuando vuelva la conexión y se hayan subido sus ventas.' });
      return;
    }
    setProcesando(true);
    try {
      await api.cajaCerrar({
        caja_id: caja.id,
        usuario_id: usuario.id,
        usuario_rol_id: usuario.rol_id,
        monto_contado: monto,
        observaciones: observaciones || null,
      });
      setResumenCierre({
        efectivoEsperado,
        montoContado: monto,
        diferencia: monto - efectivoEsperado,
        // Efectivo, tarjeta, Yape, Plin y transferencia, cada uno en su línea.
        porMetodo: ventasDeCajaPorMetodo(caja),
        totalVentas: caja.total_ventas,
        numeroTransacciones: caja.numero_transacciones,
        devolucionesMonto: caja.devoluciones_monto,
      });
      setMontoContado('');
      setObservaciones('');
      setCaja(null);
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
    } finally {
      setProcesando(false);
    }
  };

  if (cargando) {
    return (
      <div className="caja-layout">
        <p className="caja-cargando">Cargando estado de caja...</p>
      </div>
    );
  }

  if (resumenCierre && ciego) {
    return (
      <div className="caja-layout">
        <div className="caja-card caja-resumen-cierre">
          <h2>Caja cerrada</h2>
          <div className="caja-resumen-fila caja-resumen-total">
            <span>Efectivo entregado</span>
            <strong>S/ {resumenCierre.montoContado.toFixed(2)}</strong>
          </div>
          <p className="caja-subtitulo">El administrador revisa el cuadre de la caja.</p>
          <button className="caja-boton-primario" onClick={() => setResumenCierre(null)}>
            Abrir nueva caja
          </button>
        </div>
      </div>
    );
  }

  if (resumenCierre) {
    const estadoDif =
      Math.abs(resumenCierre.diferencia) < 0.01
        ? 'sin-diferencia'
        : Math.abs(resumenCierre.diferencia) <= 10
        ? 'aceptable'
        : 'significativa';

    return (
      <div className="caja-layout">
        <div className="caja-card caja-resumen-cierre">
          <h2>Caja cerrada — Reporte del turno</h2>

          <div className="caja-seccion-titulo">Ventas por método de pago</div>
          {resumenCierre.porMetodo.map((m) => (
            <div key={m.clave} className="caja-resumen-fila" data-metodo={m.clave}>
              <span>{m.label}</span>
              <strong>S/ {m.valor.toFixed(2)}</strong>
            </div>
          ))}
                   <div className="caja-resumen-fila caja-resumen-total">
            <span>Total vendido bruto ({resumenCierre.numeroTransacciones} ventas)</span>
            <strong>S/ {resumenCierre.totalVentas.toFixed(2)}</strong>
          </div>
          <div className="caja-resumen-fila">
            <span>Venta neta (descontando devoluciones)</span>
            <strong>S/ {(resumenCierre.totalVentas - resumenCierre.devolucionesMonto).toFixed(2)}</strong>
          </div>
          {resumenCierre.devolucionesMonto > 0 && (
            <div className="caja-resumen-fila caja-fila-negativa">
              <span>Devoluciones</span>
              <strong>- S/ {resumenCierre.devolucionesMonto.toFixed(2)}</strong>
            </div>
          )}

          <div className="caja-separador"></div>

          <div className="caja-seccion-titulo">Cuadre de efectivo</div>
          <div className="caja-resumen-fila">
            <span>Efectivo esperado</span>
            <strong>S/ {resumenCierre.efectivoEsperado.toFixed(2)}</strong>
          </div>
          <div className="caja-resumen-fila">
            <span>Efectivo contado</span>
            <strong>S/ {resumenCierre.montoContado.toFixed(2)}</strong>
          </div>
          <div className={`caja-diferencia caja-diferencia-${estadoDif}`}>
            <span>Diferencia</span>
            <strong>{textoDiferencia(resumenCierre.diferencia)}</strong>
          </div>

          <button className="caja-boton-primario" onClick={() => setResumenCierre(null)}>
            Abrir nueva caja
          </button>
        </div>
      </div>
    );
  }

  if (!caja) {
    return (
      <div className="caja-layout">
        <div className="caja-card">
          <h2>{variasCajas ? 'Abrir mi caja' : 'Abrir caja'}</h2>
          <p className="caja-subtitulo">
            {variasCajas
              ? 'No tienes una caja abierta. Cada vendedor abre la suya en su computadora; las de los demás siguen abiertas.'
              : 'No hay ninguna caja abierta en el sistema.'}
          </p>

          <label className="caja-label">Monto inicial en efectivo</label>
          <input
            type="number"
            placeholder="0.00"
            value={montoInicial}
            onChange={(e) => setMontoInicial(e.target.value)}
          />

          <label className="caja-label">Observaciones (opcional)</label>
          <textarea
            placeholder="Ej: turno de la mañana"
            value={observaciones}
            onChange={(e) => setObservaciones(e.target.value)}
          />

          {mensaje && <p className={`caja-mensaje caja-mensaje-${mensaje.tipo}`}>{mensaje.texto}</p>}

          <button className="caja-boton-primario" onClick={abrirCaja} disabled={procesando}>
            {procesando ? 'Abriendo...' : 'Abrir caja'}
          </button>
        </div>
        {panelOtras}
      </div>
    );
  }

  return (
    <div className="caja-layout">
      <div className="caja-card">
        <div className="caja-encabezado">
          <h2>{variasCajas ? 'Mi caja' : 'Caja abierta'}</h2>
          <span className="caja-badge">{caja.usuario_nombre}</span>
        </div>
        <p className="caja-subtitulo">Desde {fechaHoraLima(caja.fecha_apertura)}</p>
        {sinConexion && caja.provisional && (
          <p className="caja-mensaje caja-mensaje-error">Abierta sin internet: se registrará al volver la conexión.</p>
        )}

        {ciego ? (
          <p className="caja-subtitulo">
            Cierre a ciegas: al terminar, cuenta el efectivo de la caja y escribe cuánto hay abajo.
          </p>
        ) : (
          <>
        <div className="caja-seccion-titulo">Ventas por método de pago</div>
        {ventasDeCajaPorMetodo(caja).map((m) => (
          <div key={m.clave} className="caja-resumen-fila" data-metodo={m.clave}>
            <span>{m.label}</span>
            <strong>S/ {m.valor.toFixed(2)}</strong>
          </div>
        ))}
               <div className="caja-resumen-fila caja-resumen-total">
          <span>Total vendido bruto ({caja.numero_transacciones} ventas)</span>
          <strong>S/ {caja.total_ventas.toFixed(2)}</strong>
        </div>
        <div className="caja-resumen-fila">
          <span>Venta neta (descontando devoluciones)</span>
          <strong>S/ {(caja.total_ventas - caja.devoluciones_monto).toFixed(2)}</strong>
        </div>
        {caja.devoluciones_monto > 0 && (
          <div className="caja-resumen-fila caja-fila-negativa">
            <span>Devoluciones</span>
            <strong>- S/ {caja.devoluciones_monto.toFixed(2)}</strong>
          </div>
        )}

        <div className="caja-separador"></div>

        <div className="caja-seccion-titulo">Movimientos de efectivo</div>
        <div className="caja-resumen-fila">
          <span>Monto inicial</span>
          <strong>S/ {caja.monto_inicial.toFixed(2)}</strong>
        </div>
        <div className="caja-resumen-fila">
          <span>{caja.devoluciones_monto > 0 ? 'Ventas en efectivo (ya sin devoluciones)' : 'Ventas en efectivo'}</span>
          <strong>+ S/ {caja.ventas_efectivo.toFixed(2)}</strong>
        </div>
        <div className="caja-resumen-fila">
          <span>Ingresos manuales</span>
          <strong>+ S/ {caja.ingresos_total.toFixed(2)}</strong>
        </div>
        <div className="caja-resumen-fila">
          <span>Retiros</span>
          <strong>- S/ {caja.retiros_total.toFixed(2)}</strong>
        </div>
        <div className="caja-resumen-fila">
          <span>Gastos</span>
          <strong>- S/ {caja.gastos_total.toFixed(2)}</strong>
        </div>
        <div className="caja-resumen-fila caja-resumen-total">
          <span>Efectivo esperado</span>
          <strong>S/ {efectivoEsperado.toFixed(2)}</strong>
        </div>
        {efectivoEsperado < -0.005 && (
          <p className="caja-mov-alerta">
            Se registró salida de más efectivo del que había en la caja. Anula en Gastos el gasto que se pagó con plata de otro lado
            y vuelve a registrarlo con esa forma de pago.
          </p>
        )}
          </>
        )}

        <div className="caja-mov-acciones">
          <button type="button" onClick={() => setVentana('GASTO')}>
            <ReceiptText size={16} /> Gasto
          </button>
          <button type="button" onClick={() => setVentana('RETIRO')}>
            <ArrowUpFromLine size={16} /> Retiro
          </button>
          <button type="button" onClick={() => setVentana('INGRESO')}>
            <ArrowDownToLine size={16} /> Ingreso
          </button>
        </div>

        {movimientos.length > 0 && (
          <ul className="caja-mov-lista" aria-label="Movimientos del turno">
            {movimientos.map((m) => (
              <li key={m.id}>
                <span className={`caja-mov-tipo caja-mov-${m.tipo.toLowerCase()}`}>{NOMBRE_MOVIMIENTO[m.tipo] || m.tipo}</span>
                <span className="caja-mov-motivo">
                  {m.motivo}
                  <small>
                    {m.hora}
                    {m.usuario ? ` · ${m.usuario}` : ''}
                    {m.gasto_id ? ` · Gasto N.° ${m.gasto_id}` : ''}
                    {m.metodo_pago ? ` · ${etiquetaMetodo(m.metodo_pago)} (no descuenta el efectivo)` : ''}
                  </small>
                </span>
                <strong>
                  {m.tipo === 'INGRESO' ? '+' : '−'} S/ {m.monto.toFixed(2)}
                </strong>
              </li>
            ))}
          </ul>
        )}

        <div className="caja-separador"></div>

        {dolares && <CajaDolares cajaId={caja.id} />}

        <h3 className="caja-subtitulo-cierre">Cerrar caja</h3>
        <label className="caja-label">Efectivo contado físicamente</label>
        <input
          type="number"
          placeholder="0.00"
          value={montoContado}
          onChange={(e) => setMontoContado(e.target.value)}
        />

        {diferencia !== null && !ciego && (
          <p
            className={`caja-diferencia-preview ${
              Math.abs(diferencia) < 0.01 ? 'ok' : Math.abs(diferencia) <= 10 ? 'aceptable' : 'alerta'
            }`}
          >
            Diferencia: {textoDiferencia(diferencia)}
          </p>
        )}

        <label className="caja-label">Observaciones (opcional)</label>
        <textarea
          placeholder="Notas sobre el cierre..."
          value={observaciones}
          onChange={(e) => setObservaciones(e.target.value)}
        />

        {mensaje && <p className={`caja-mensaje caja-mensaje-${mensaje.tipo}`}>{mensaje.texto}</p>}

        <button className="caja-boton-cerrar" onClick={cerrarCaja} disabled={procesando}>
          {procesando ? 'Cerrando...' : 'Cerrar caja'}
        </button>
      </div>

      {panelOtras}

      {ventana === 'GASTO' && (
        <FormularioGasto
          soloCaja
          sinConexion={sinConexion}
          efectivoCaja={efectivoEsperado}
          ocultarMontos={ciego}
          onCerrar={() => setVentana(null)}
          onGuardado={(r) => movimientoGuardado(r.mensaje)}
        />
      )}
      {(ventana === 'RETIRO' || ventana === 'INGRESO') && (
        <MovimientoCaja
          tipo={ventana}
          cajaId={caja.id}
          usuario={usuario}
          disponible={efectivoEsperado}
          ocultarMontos={ciego}
          onCerrar={() => setVentana(null)}
          onGuardado={(deCaja) =>
            movimientoGuardado(
              ventana === 'INGRESO'
                ? 'Ingreso registrado.'
                : deCaja
                  ? 'Retiro registrado.'
                  : 'Retiro registrado. No descuenta el efectivo de la caja.'
            )
          }
        />
      )}
    </div>
  );
}