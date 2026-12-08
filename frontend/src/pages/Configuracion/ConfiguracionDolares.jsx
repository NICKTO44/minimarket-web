import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/api';
import BuscadorProducto from '../../components/BuscadorProducto';
import { hoyLima } from '../../utils/formato';
import './ConfiguracionCargos.css';

/**
 * Configuración → Dólares (módulo DOLARES): el tipo de cambio oficial de hoy y
 * las opciones que elige cada negocio. Todo el sistema sigue en soles: cada
 * monto en US$ se guarda con su tipo de cambio y su equivalente en soles.
 */
export default function ConfiguracionDolares({ onMensaje }) {
  const [guardada, setGuardada] = useState(null);
  const [form, setForm] = useState(null);
  const [hoy, setHoy] = useState(undefined);
  const [guardando, setGuardando] = useState(false);
  // Precios fijos en US$ ({ producto_id: usd }) y los productos para elegir.
  const [fijos, setFijos] = useState({});
  const [productos, setProductos] = useState([]);
  const [productoSel, setProductoSel] = useState('');
  const [precioUsd, setPrecioUsd] = useState('');

  const cargarFijos = useCallback(() => {
    api
      .dolaresPrecios()
      .then((m) => setFijos(m || {}))
      .catch(() => setFijos({}));
  }, []);

  useEffect(() => {
    api
      .dolaresConfiguracion()
      .then((c) => {
        setGuardada(c);
        setForm({ ...c, tc_cobro_margen: c.tc_cobro_margen ? String(c.tc_cobro_margen) : '' });
      })
      .catch((e) => onMensaje({ tipo: 'error', texto: e.message }));
    api
      .dolaresTipoCambio(hoyLima())
      .then(setHoy)
      .catch(() => setHoy(null));
  }, [onMensaje]);

  useEffect(() => {
    if (!guardada?.precio_fijo_usd) return;
    cargarFijos();
    api
      .productos()
      .then((p) => setProductos(Array.isArray(p) ? p : []))
      .catch(() => setProductos([]));
  }, [guardada?.precio_fijo_usd, cargarFijos]);

  if (!form) return null;

  const ponerFijo = async (id, precio) => {
    try {
      await api.productoPrecioUsdGuardar(id, precio);
      onMensaje({ tipo: 'exito', texto: precio ? 'Precio en dólares guardado.' : 'Precio en dólares quitado.' });
      setProductoSel('');
      setPrecioUsd('');
      cargarFijos();
    } catch (e) {
      onMensaje({ tipo: 'error', texto: e.message });
    }
  };

  const margen = parseFloat(form.tc_cobro_margen);
  const margenMalo = form.tc_cobro === 'PROPIO' && !(Number.isFinite(margen) && margen >= 0 && margen <= 1);
  const datos = {
    precio_fijo_usd: !!form.precio_fijo_usd,
    tc_cobro: form.tc_cobro,
    tc_cobro_margen: form.tc_cobro === 'PROPIO' && Number.isFinite(margen) ? margen : 0,
    caja_dolares: !!form.caja_dolares,
  };
  const sinCambios =
    guardada &&
    datos.precio_fijo_usd === guardada.precio_fijo_usd &&
    datos.tc_cobro === guardada.tc_cobro &&
    Math.abs(datos.tc_cobro_margen - guardada.tc_cobro_margen) < 0.0005 &&
    datos.caja_dolares === guardada.caja_dolares;

  const guardar = async () => {
    setGuardando(true);
    try {
      const c = await api.dolaresConfiguracionGuardar(datos);
      setGuardada(c);
      setForm({ ...c, tc_cobro_margen: c.tc_cobro_margen ? String(c.tc_cobro_margen) : '' });
      onMensaje({ tipo: 'exito', texto: 'Opciones de dólares guardadas.' });
    } catch (e) {
      onMensaje({ tipo: 'error', texto: e.message });
    } finally {
      setGuardando(false);
    }
  };

  const poner = (campo, valor) => setForm((f) => ({ ...f, [campo]: valor }));
  const ejemploCobro = hoy && form.tc_cobro === 'PROPIO' && Number.isFinite(margen) ? (hoy.venta + margen).toFixed(3) : null;

  return (
    <section className="cfg-card cc">
      <h3 className="cfg-subtitulo-seccion">Dólares</h3>
      <p className="cc-ayuda">
        Tu sistema sigue llevando todo en soles: cada monto en dólares se guarda con el tipo de cambio <b>oficial de venta</b> (SUNAT/SBS) de
        la fecha del comprobante y su equivalente en soles. Así tu caja, ganancias y reportes no se descuadran.
      </p>
      <p className="cc-ayuda">
        {hoy === undefined
          ? 'Trayendo el tipo de cambio de hoy…'
          : hoy
            ? `Tipo de cambio oficial de hoy: compra S/ ${hoy.compra.toFixed(3)} · venta S/ ${hoy.venta.toFixed(3)}${
                hoy.fecha_publicada && hoy.fecha_publicada !== hoy.fecha ? ` (publicado el ${hoy.fecha_publicada})` : ''
              }.`
            : 'No se pudo traer el tipo de cambio de hoy. Al registrar en dólares podrás escribirlo a mano.'}
      </p>

      <div className="cc-lista">
        <label className="cc-fila">
          <input type="checkbox" checked={!!form.precio_fijo_usd} onChange={(e) => poner('precio_fijo_usd', e.target.checked)} />
          <span className="cc-producto">
            <b>Precio fijo en dólares por producto</b>
            <small>
              Apagado: al vender en dólares, el precio en US$ sale de tu precio en soles con el tipo de cambio del día. Encendido: a los
              productos que quieras les pones su propio precio en US$, que no cambia con el tipo de cambio.
            </small>
          </span>
        </label>

        <div className="cc-fila">
          <span className="cc-producto">
            <b>Tipo de cambio para cobrar en soles</b>
            <small>Cuando un cliente paga en soles una venta en dólares.</small>
            <label>
              <input type="radio" name="tc_cobro" checked={form.tc_cobro === 'OFICIAL'} onChange={() => poner('tc_cobro', 'OFICIAL')} /> El
              oficial del día
            </label>
            <label>
              <input type="radio" name="tc_cobro" checked={form.tc_cobro === 'PROPIO'} onChange={() => poner('tc_cobro', 'PROPIO')} /> El
              oficial más{' '}
              <input
                className="cc-campo"
                type="number"
                min="0"
                max="1"
                step="0.001"
                inputMode="decimal"
                placeholder="0.030"
                value={form.tc_cobro_margen}
                disabled={form.tc_cobro !== 'PROPIO'}
                onChange={(e) => poner('tc_cobro_margen', e.target.value)}
                aria-label="Soles que se suman al tipo de cambio oficial"
              />{' '}
              soles por dólar
            </label>
            {ejemploCobro && <small>Hoy cobrarías a S/ {ejemploCobro} por dólar.</small>}
            {margenMalo && <small style={{ color: '#b91c1c' }}>Escribe cuánto sumas: entre 0 y 1 sol (por ejemplo 0.03).</small>}
          </span>
        </div>

        <label className="cc-fila">
          <input type="checkbox" checked={!!form.caja_dolares} onChange={(e) => poner('caja_dolares', e.target.checked)} />
          <span className="cc-producto">
            <b>Caja en dólares</b>
            <small>
              Los dólares en efectivo se cuadran en su propia caja, aparte de los soles. Apagado: todo se cuadra en la caja en soles.
            </small>
          </span>
        </label>
      </div>

      <div className="cc-pie">
        <button type="button" className="cfg-boton-guardar" onClick={guardar} disabled={sinCambios || margenMalo || guardando}>
          {guardando ? 'Guardando…' : 'Guardar'}
        </button>
      </div>

      {guardada?.precio_fijo_usd && (
        <>
          <h4 className="cfg-subtitulo-seccion" style={{ fontSize: 14, marginTop: 16 }}>
            Productos con precio fijo en dólares
          </h4>
          <p className="cc-ayuda">
            Al vender en dólares, estos productos van a su precio en US$. Los demás se convierten de su precio en soles con el tipo de cambio
            del día.
          </p>
          <div className="cc-lista">
            {Object.entries(fijos).length === 0 && <p className="cc-ayuda">Todavía ningún producto tiene precio fijo en dólares.</p>}
            {Object.entries(fijos).map(([id, usd]) => {
              const p = productos.find((x) => String(x.id) === String(id));
              return (
                <div key={id} className="cc-fila">
                  <div className="cc-producto">
                    <b>{p ? p.nombre : `Producto ${id}`}</b>
                    <small>
                      US$ {Number(usd).toFixed(2)}
                      {p ? ` · en soles S/ ${Number(p.precio).toFixed(2)}` : ''}
                    </small>
                  </div>
                  <button type="button" className="cc-quitar" onClick={() => ponerFijo(id, null)}>
                    Quitar
                  </button>
                </div>
              );
            })}
          </div>
          <div className="cc-agregar">
            <BuscadorProducto productos={productos} valor={productoSel} onElegir={setProductoSel} />
          </div>
          {productoSel && (
            <div className="cc-pie">
              <label>
                Precio en US${' '}
                <input
                  className="cc-campo"
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={precioUsd}
                  onChange={(e) => setPrecioUsd(e.target.value)}
                />
              </label>{' '}
              <button
                type="button"
                className="cfg-boton-guardar"
                disabled={!(parseFloat(precioUsd) > 0)}
                onClick={() => ponerFijo(productoSel, parseFloat(precioUsd))}
              >
                Poner precio
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
