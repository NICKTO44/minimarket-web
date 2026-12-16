import { useState, useEffect, useRef } from 'react';
import { textoComprobanteCompra } from '../../utils/compras';
import { api } from '../../api/api';
import './Reportes.css';
import { nombreMetodo, partesDelPago } from '../../utils/metodoPago';
import { fechaHoraLima, hoyLima } from '../../utils/formato';
import Ganancias from './Ganancias';
import GananciasPeriodo from './GananciasPeriodo';
import MargenPlatos from './MargenPlatos';
import VentasEditorial from './VentasEditorial';
import VerComprobanteVenta from '../../components/VerComprobanteVenta';
import { TIPO_XLSX } from '../../utils/hojas';
import { descargarArchivo } from '../../utils/pdfTicket';
import { libroComprobantesSunat, libroReporteVentas } from '../../utils/reporteVentasExcel';

// Nombres de la tabla "Ventas por método de pago" que piden aclaración.
const NOMBRE_EN_REPORTE = {
  YAPE_PLIN: 'Yape/Plin (ventas de antes, sin separar)',
  CREDITO: 'Al crédito (por cobrar)',
};

// El día de hoy en Perú (el servidor corta los reportes en esa hora).
const hoy = () => hoyLima();

// `hasta`: cuántos días antes de hoy termina (Ayer: de -1 a -1).
const RANGOS_RAPIDOS = [
  { label: 'Hoy', dias: 0 },
  { label: 'Ayer', dias: 1, hasta: 1 },
  { label: '7 días', dias: 6 },
  { label: '30 días', dias: 29 },
];

const soles = (n) => `S/ ${(Number(n) || 0).toFixed(2)}`;

// Comprobante de una venta: "Boleta BT01-15" y su estado, o solo ticket.
const TIPO_COMPROBANTE = { BOLETA: 'Boleta', FACTURA: 'Factura' };
const ESTADO_COMPROBANTE = {
  ACEPTADO: ['Aceptado', 'ok'],
  PENDIENTE: ['Pendiente', 'aviso'],
  RECHAZADO: ['Rechazado', 'error'],
  ERROR: ['Con error', 'error'],
};
function datosComprobante(c) {
  if (!c) return { texto: 'Sin comprobante', estado: 'Solo ticket', tono: 'tenue' };
  const numero = c.serie && c.numero != null ? ` ${c.serie}-${c.numero}` : '';
  const [estado, tono] = ESTADO_COMPROBANTE[c.estado] || [c.estado || '', 'tenue'];
  return { texto: `${TIPO_COMPROBANTE[c.tipo] || c.tipo}${numero}`, estado, tono };
}

// Con qué comparar lo cobrado por cada medio (franja del filtro).
function ayudaDelMetodo(metodo) {
  if (metodo === 'EFECTIVO') return 'Compáralo con el efectivo de la caja.';
  if (metodo === 'CREDITO') return 'Es lo que quedó por cobrar.';
  return `Compáralo con los movimientos de ${nombreMetodo(metodo)} a esas horas.`;
}

// ganancias: el negocio tiene encendido el módulo "Reporte de ganancias" y
// quien mira es el administrador. Sin eso, esta pantalla es la de siempre.
// metodoInicial: abrir con las ventas ya filtradas por ese medio (desde el
// Resumen); onFiltroUsado avisa que ya se aplicó, para no repetirlo.
// costeo: restaurante con el módulo "Margen por plato" (solo administrador).
// editoriales: módulo "Ficha del libro" (librería): pestaña de ventas por editorial.
export default function Reportes({ ganancias = false, costeo = false, editoriales = false, nombreNegocio = '', ruc = '', registroSunat = false, onVerSinPrecio, metodoInicial = null, onFiltroUsado }) {
  const [pestana, setPestana] = useState('VENTAS');
  const [fechaInicio, setFechaInicio] = useState(hoy());
  const [fechaFin, setFechaFin] = useState(hoy());
  const [estadisticas, setEstadisticas] = useState(null);
  const [productosVendidos, setProductosVendidos] = useState([]);
  const [masVendidosCategoria, setMasVendidosCategoria] = useState([]);
  // Ganancias: por mes (con gastos) o por días (hoy, ayer, semana, fechas).
  const [gananciasPor, setGananciasPor] = useState('MES');
  const [ventas, setVentas] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [mensaje, setMensaje] = useState(null);
  // Filtros de "Ventas del período" y la venta con sus productos abiertos.
  const [metodoFiltro, setMetodoFiltro] = useState(metodoInicial || 'TODOS');
  const [cajeroFiltro, setCajeroFiltro] = useState('TODOS');
  // Usuarios activos del negocio: el filtro Cajero sale aunque alguno
  // todavía no haya vendido en el período.
  const [usuariosActivos, setUsuariosActivos] = useState([]);
  // Compras del período: solo el administrador (null = no se muestran).
  const [compras, setCompras] = useState(null);
  const [ventaAbierta, setVentaAbierta] = useState(null);
  // Venta cuyo comprobante se está viendo (solo lectura).
  const [comprobanteDe, setComprobanteDe] = useState(null);
  const seccionVentas = useRef(null);

  useEffect(() => {
    if (metodoInicial) onFiltroUsado?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cargar = () => {
    setCargando(true);
    setMensaje(null);
    Promise.all([
      api.reportesEstadisticas(fechaInicio, fechaFin),
      api.reportesProductosVendidos(fechaInicio, fechaFin),
      api.reportesVentas(fechaInicio, fechaFin),
      api.reportesMasVendidosPorCategoria(fechaInicio, fechaFin).catch(() => []),
    ])
      .then(([e, p, v, c]) => {
        setEstadisticas(e);
        setProductosVendidos(p);
        setVentas(v);
        setMasVendidosCategoria(c || []);
      })
      .catch((err) => setMensaje({ tipo: 'error', texto: err.message }))
      .finally(() => setCargando(false));
  };

  useEffect(() => {
    cargar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fechaInicio, fechaFin]);

  useEffect(() => {
    let vivo = true;
    api
      .reportesCompras(fechaInicio, fechaFin)
      .then((lista) => {
        if (vivo) setCompras(lista || []);
      })
      .catch(() => {
        if (vivo) setCompras(null);
      });
    return () => {
      vivo = false;
    };
  }, [fechaInicio, fechaFin]);

  useEffect(() => {
    let vivo = true;
    api
      .usuariosListar()
      .then((lista) => {
        if (vivo) setUsuariosActivos((lista || []).filter((u) => u.activo).map((u) => u.nombre_completo).filter(Boolean));
      })
      .catch(() => {});
    return () => {
      vivo = false;
    };
  }, []);

  // Ventas que tocan el medio elegido (un mixto aparece en sus dos medios)
  // y lo que entró por ese medio en cada una.
  const metodos = ['TODOS', ...new Set([...(estadisticas?.por_metodo || []).map((m) => m.metodo), metodoFiltro])].filter(
    (m, i, lista) => lista.indexOf(m) === i
  );
  const cajeros = [...new Set([...ventas.map((v) => v.cajero), ...usuariosActivos].filter(Boolean))].sort();
  const cobradoDe = (v) =>
    metodoFiltro === 'TODOS'
      ? Number(v.total) || 0
      : partesDelPago(v)
          .filter((p) => p.metodo === metodoFiltro)
          .reduce((suma, p) => suma + p.monto, 0);
  const ventasVisibles = ventas.filter(
    (v) =>
      (metodoFiltro === 'TODOS' || partesDelPago(v).some((p) => p.metodo === metodoFiltro)) &&
      (cajeroFiltro === 'TODOS' || v.cajero === cajeroFiltro)
  );
  // Los totales cuentan solo ventas completadas (igual que la tabla de arriba).
  const completadas = ventasVisibles.filter((v) => v.estado === 'COMPLETADA');
  const totalCobrado = completadas.reduce((suma, v) => suma + cobradoDe(v), 0);
  const nombreFiltro = metodoFiltro === 'TODOS' ? '' : nombreMetodo(metodoFiltro);
  const deCajero = cajeroFiltro === 'TODOS' ? '' : ` · ${cajeroFiltro}`;

  const verVentasDe = (metodo) => {
    setMetodoFiltro((actual) => (actual === metodo ? 'TODOS' : metodo));
    seccionVentas.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const alternarVenta = (id) => setVentaAbierta((actual) => (actual === id ? null : id));

  // Excel con lo que se ve en pantalla (mismas fechas y filtros).
  const descargarExcel = () => {
    const filtroTexto = [nombreFiltro, cajeroFiltro === 'TODOS' ? '' : cajeroFiltro].filter(Boolean).join(' · ');
    const libro = libroReporteVentas({
      negocio: nombreNegocio,
      fechaInicio,
      fechaFin,
      estadisticas,
      ventas: ventasVisibles,
      productosVendidos,
      metodoFiltro,
      filtroTexto,
      cobradoDe,
    });
    const rango = fechaInicio === fechaFin ? fechaInicio : `${fechaInicio}_al_${fechaFin}`;
    descargarArchivo(libro, `Ventas-${rango}.xlsx`, { tipo: TIPO_XLSX });
  };

  // Excel para el contador: solo boletas, facturas y notas de crédito
  // informadas a SUNAT (sin notas de venta ni rechazados). Solo administrador.
  const [bajandoContador, setBajandoContador] = useState(false);
  const descargarParaContador = async () => {
    setBajandoContador(true);
    setMensaje(null);
    try {
      const filas = await api.reportesComprobantesSunat(fechaInicio, fechaFin);
      if (!filas?.length) {
        setMensaje({ tipo: 'error', texto: 'No hay boletas, facturas ni notas de crédito en estas fechas.' });
        return;
      }
      const libro = libroComprobantesSunat({ negocio: nombreNegocio, ruc, fechaInicio, fechaFin, filas });
      const rango = fechaInicio === fechaFin ? fechaInicio : `${fechaInicio}_al_${fechaFin}`;
      descargarArchivo(libro, `Comprobantes-SUNAT-${rango}.xlsx`, { tipo: TIPO_XLSX });
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
    } finally {
      setBajandoContador(false);
    }
  };

  const aplicarRangoRapido = (dias, hasta = 0) => {
    setFechaInicio(hoyLima(-dias));
    setFechaFin(hoyLima(-hasta));
  };

  const pestanas = (ganancias || costeo || editoriales) && (
    <div className="rep-pestanas" role="tablist" aria-label="Tipo de reporte">
      {[
        ['VENTAS', 'Ventas'],
        ganancias && ['GANANCIAS', 'Ganancias'],
        costeo && ['MARGEN', 'Margen por plato'],
        editoriales && ['EDITORIALES', 'Por editorial'],
      ].filter(Boolean).map(([valor, texto]) => (
        <button
          key={valor}
          type="button"
          role="tab"
          aria-selected={pestana === valor}
          className={pestana === valor ? 'activa' : ''}
          onClick={() => setPestana(valor)}
        >
          {texto}
        </button>
      ))}
    </div>
  );

  if (costeo && pestana === 'MARGEN') {
    return (
      <div className="rep-layout">
        <div className="rep-header">
          <h1>Reportes</h1>
        </div>
        {pestanas}
        <MargenPlatos />
      </div>
    );
  }

  if (editoriales && pestana === 'EDITORIALES') {
    return (
      <div className="rep-layout">
        <div className="rep-header">
          <h1>Reportes</h1>
        </div>
        {pestanas}
        <VentasEditorial />
      </div>
    );
  }

  if (ganancias && pestana === 'GANANCIAS') {
    return (
      <div className="rep-layout">
        <div className="rep-header">
          <h1>Reportes</h1>
        </div>
        {pestanas}
        <div className="rep-rangos-rapidos gp-modo" role="group" aria-label="Ver ganancias por">
          <button type="button" className={gananciasPor === 'MES' ? 'activo' : ''} onClick={() => setGananciasPor('MES')}>
            Por mes
          </button>
          <button type="button" className={gananciasPor === 'DIAS' ? 'activo' : ''} onClick={() => setGananciasPor('DIAS')}>
            Por días (hoy, ayer, semana…)
          </button>
        </div>
        {gananciasPor === 'MES' ? <Ganancias onVerSinPrecio={onVerSinPrecio} /> : <GananciasPeriodo />}
      </div>
    );
  }

  return (
    <div className="rep-layout">
      <div className="rep-header">
        <h1>Reportes</h1>
        <div className="rep-rangos-rapidos">
          {RANGOS_RAPIDOS.map((r) => (
            <button
              key={r.label}
              className={fechaInicio === hoyLima(-r.dias) && fechaFin === hoyLima(-(r.hasta || 0)) ? 'activo' : ''}
              onClick={() => aplicarRangoRapido(r.dias, r.hasta)}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {pestanas}

      <div className="rep-fechas">
        <div className="rep-campo-fecha">
          <label>Desde</label>
          <input type="date" value={fechaInicio} onChange={(e) => setFechaInicio(e.target.value)} max={fechaFin} />
        </div>
        <div className="rep-campo-fecha">
          <label>Hasta</label>
          <input type="date" value={fechaFin} onChange={(e) => setFechaFin(e.target.value)} min={fechaInicio} max={hoy()} />
        </div>
        <button type="button" className="rep-boton-excel" onClick={descargarExcel} disabled={cargando || !estadisticas}>
          Descargar Excel
        </button>
        {registroSunat && (
          <button
            type="button"
            className="rep-boton-excel rep-boton-contador"
            onClick={descargarParaContador}
            disabled={bajandoContador}
            title="Solo boletas, facturas y notas de crédito enviadas a SUNAT, con base imponible e IGV"
          >
            {bajandoContador ? 'Preparando…' : 'Excel para el contador (SUNAT)'}
          </button>
        )}
      </div>

      {mensaje && <p className="rep-mensaje">{mensaje.texto}</p>}

      {cargando ? (
        <p className="rep-cargando">Cargando...</p>
      ) : (
        <>
          {estadisticas && (
            <div className="rep-tarjetas">
              <div className="rep-tarjeta">
                <span className="rep-tarjeta-label">Ventas</span>
                <strong className="rep-tarjeta-valor">{estadisticas.ventas_cantidad}</strong>
                <span className="rep-tarjeta-sub">S/ {estadisticas.ventas_total.toFixed(2)}</span>
              </div>
              <div className="rep-tarjeta">
                <span className="rep-tarjeta-label">Ticket promedio</span>
                <strong className="rep-tarjeta-valor">S/ {estadisticas.ticket_promedio.toFixed(2)}</strong>
              </div>
              <div className="rep-tarjeta rep-tarjeta-negativa">
                <span className="rep-tarjeta-label">Devoluciones</span>
                <strong className="rep-tarjeta-valor">{estadisticas.devoluciones_cantidad}</strong>
                <span className="rep-tarjeta-sub">- S/ {estadisticas.devoluciones_total.toFixed(2)}</span>
              </div>
              {/* Gastos del negocio en las fechas elegidas (solo lo ve el administrador). */}
              {estadisticas.gastos_total != null && (
                <div className="rep-tarjeta rep-tarjeta-negativa">
                  <span className="rep-tarjeta-label">Gastos</span>
                  <strong className="rep-tarjeta-valor">{estadisticas.gastos_cantidad}</strong>
                  <span className="rep-tarjeta-sub">- S/ {estadisticas.gastos_total.toFixed(2)}</span>
                </div>
              )}
              <div className="rep-tarjeta rep-tarjeta-destacada">
                <span className="rep-tarjeta-label">Total neto</span>
                <strong className="rep-tarjeta-valor">S/ {estadisticas.total_neto.toFixed(2)}</strong>
              </div>
            </div>
          )}

          {estadisticas?.por_metodo?.length > 0 && (
            <div className="rep-seccion">
              <h2>Ventas por método de pago</h2>
              <div className="rep-tabla-wrapper">
                <table className="rep-tabla rep-tabla-metodos">
                  <thead>
                    <tr>
                      <th>Método</th>
                      <th className="num">Pagos</th>
                      <th className="num">Monto</th>
                      <th className="rep-metodo-barra-th">Del total</th>
                      <th>
                        <span className="rep-solo-lector">Ver ventas</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {estadisticas.por_metodo.map((m) => {
                      const parte = estadisticas.ventas_total > 0 ? (m.monto / estadisticas.ventas_total) * 100 : 0;
                      return (
                        <tr key={m.metodo} data-metodo={m.metodo} className={metodoFiltro === m.metodo ? 'rep-fila-activa' : ''}>
                          <td>{NOMBRE_EN_REPORTE[m.metodo] || nombreMetodo(m.metodo)}</td>
                          <td className="num">{m.cantidad}</td>
                          <td className="num">S/ {m.monto.toFixed(2)}</td>
                          <td>
                            <div className="rep-metodo-barra">
                              <span className="rep-metodo-pista">
                                <span className="rep-metodo-relleno" style={{ width: `${Math.min(100, parte)}%` }} />
                              </span>
                              <span className="rep-metodo-porcentaje">{parte.toFixed(1)}%</span>
                            </div>
                          </td>
                          <td className="rep-celda-accion">
                            <button
                              type="button"
                              className={`rep-boton-ver${metodoFiltro === m.metodo ? ' activo' : ''}`}
                              aria-pressed={metodoFiltro === m.metodo}
                              onClick={() => verVentasDe(m.metodo)}
                            >
                              {metodoFiltro === m.metodo ? 'Viendo' : 'Ver ventas'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className="rep-nota">
                Una venta con pago mixto cuenta su parte en efectivo y su parte en el otro medio. No descuenta las
                devoluciones.
              </p>
            </div>
          )}

          <div className="rep-seccion">
            <h2>Productos más vendidos</h2>
            <div className="rep-tabla-wrapper">
              <table className="rep-tabla">
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th>Cantidad</th>
                    <th>Total vendido</th>
                  </tr>
                </thead>
                <tbody>
                  {productosVendidos.map((p, idx) => (
                    <tr key={idx}>
                      <td>{p.producto_nombre}</td>
                      <td>{p.cantidad_vendida}</td>
                      <td>S/ {p.total_vendido.toFixed(2)}</td>
                    </tr>
                  ))}
                  {productosVendidos.length === 0 && (
                    <tr>
                      <td colSpan={3} className="rep-sin-resultados">
                        No hay ventas en este período.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {masVendidosCategoria.length > 0 && (
            <div className="rep-seccion">
              <h2>Más vendidos por categoría</h2>
              <div className="rep-top-categorias">
                {masVendidosCategoria.map((c) => (
                  <div key={c.categoria} className="rep-top-categoria">
                    <h3>{c.categoria}</h3>
                    <ol>
                      {c.productos.map((p, i) => (
                        <li key={i}>
                          <span className="rep-top-nombre">{p.producto_nombre}</span>
                          <span className="rep-top-cantidad">
                            {Number(p.cantidad_vendida.toFixed(3))} · S/ {p.total_vendido.toFixed(2)}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="rep-seccion" ref={seccionVentas}>
            <h2>Ventas del período ({ventasVisibles.length})</h2>

            <div className="rep-filtros">
              <div className="rep-filtro" role="group" aria-label="Filtrar por método de pago">
                <span className="rep-filtro-titulo">Método</span>
                {metodos.map((m) => (
                  <button
                    key={m}
                    type="button"
                    data-metodo={m === 'TODOS' ? undefined : m}
                    className={`rep-chip${metodoFiltro === m ? ' activo' : ''}`}
                    aria-pressed={metodoFiltro === m}
                    onClick={() => setMetodoFiltro(m)}
                  >
                    {m === 'TODOS' ? 'Todos' : nombreMetodo(m)}
                  </button>
                ))}
              </div>
              {cajeros.length > 0 && (
                <div className="rep-filtro" role="group" aria-label="Filtrar por cajero">
                  <span className="rep-filtro-titulo">Cajero</span>
                  {['TODOS', ...cajeros].map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`rep-chip${cajeroFiltro === c ? ' activo' : ''}`}
                      aria-pressed={cajeroFiltro === c}
                      onClick={() => setCajeroFiltro(c)}
                    >
                      {c === 'TODOS' ? 'Todos' : c}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {metodoFiltro !== 'TODOS' && (
              <div className="rep-franja">
                <strong>
                  Cobrado por {nombreFiltro}: {completadas.length} {completadas.length === 1 ? 'pago' : 'pagos'} ·{' '}
                  {soles(totalCobrado)}
                  {deCajero}
                </strong>
                <span>{ayudaDelMetodo(metodoFiltro)}</span>
              </div>
            )}

            <div className="rep-tabla-wrapper rep-ventas-tabla">
              <table className="rep-tabla">
                <thead>
                  <tr>
                    <th>Folio</th>
                    <th>Fecha</th>
                    <th>Cajero</th>
                    <th>Cómo pagó</th>
                    <th>Comprobante</th>
                    <th>Estado</th>
                    {metodoFiltro !== 'TODOS' && <th className="num">Por {nombreFiltro}</th>}
                    <th className="num">Total</th>
                    <th>
                      <span className="rep-solo-lector">Productos</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {ventasVisibles.map((v) => {
                    const partes = partesDelPago(v);
                    const comp = datosComprobante(v.comprobante);
                    const abierta = ventaAbierta === v.id;
                    return (
                      <FilaVenta
                        key={v.id}
                        venta={v}
                        partes={partes}
                        comp={comp}
                        abierta={abierta}
                        metodoFiltro={metodoFiltro}
                        cobrado={cobradoDe(v)}
                        onAlternar={() => alternarVenta(v.id)}
                        onVerComprobante={() => setComprobanteDe(v)}
                      />
                    );
                  })}
                  {ventasVisibles.length === 0 && (
                    <tr>
                      <td colSpan={9} className="rep-sin-resultados">
                        {ventas.length === 0 ? 'No hay ventas en este período.' : 'Ninguna venta coincide con el filtro.'}
                      </td>
                    </tr>
                  )}
                </tbody>
                {ventasVisibles.length > 0 && (
                  <tfoot>
                    <tr>
                      <td colSpan={6} className="rep-pie-texto">
                        {metodoFiltro === 'TODOS'
                          ? `Total de ${completadas.length} ventas completadas${deCajero}`
                          : `Total cobrado por ${nombreFiltro}${deCajero}`}
                      </td>
                      {metodoFiltro !== 'TODOS' && <td className="num rep-pie-total">{soles(totalCobrado)}</td>}
                      <td className={`num${metodoFiltro === 'TODOS' ? ' rep-pie-total' : ''}`}>
                        {metodoFiltro === 'TODOS' ? soles(totalCobrado) : ''}
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>

            <div className="rep-ventas-tarjetas">
              {ventasVisibles.map((v) => {
                const comp = datosComprobante(v.comprobante);
                const abierta = ventaAbierta === v.id;
                return (
                  <div key={v.id} className="rep-venta-tarjeta">
                    <button type="button" className="rep-venta-cabeza" aria-expanded={abierta} onClick={() => alternarVenta(v.id)}>
                      <span className="rep-venta-datos">
                        <strong>
                          {fechaHoraLima(v.fecha_hora)} · {v.cajero}
                        </strong>
                        <small>
                          <ComoPago partes={partesDelPago(v)} metodoFiltro={metodoFiltro} />
                        </small>
                        <small className={`rep-comp-${comp.tono}`}>
                          {comp.texto} · {comp.estado}
                          {v.estado !== 'COMPLETADA' ? ` · Venta ${v.estado.toLowerCase()}` : ''}
                        </small>
                      </span>
                      <strong className="rep-venta-monto">{soles(cobradoDe(v))}</strong>
                    </button>
                    {abierta && (
                      <ProductosDeVenta
                        venta={v}
                        esMixto={partesDelPago(v).length > 1}
                        onVerComprobante={() => setComprobanteDe(v)}
                      />
                    )}
                  </div>
                );
              })}
              {ventasVisibles.length === 0 && (
                <p className="rep-sin-resultados">
                  {ventas.length === 0 ? 'No hay ventas en este período.' : 'Ninguna venta coincide con el filtro.'}
                </p>
              )}
            </div>
            {comprobanteDe && <VerComprobanteVenta venta={comprobanteDe} onCerrar={() => setComprobanteDe(null)} />}
            <p className="rep-nota">
              Los totales cuentan solo ventas completadas. En un pago mixto, cada medio cuenta solo su parte; los productos son de
              toda la venta.
            </p>
          </div>

          {compras && <ComprasDelPeriodo compras={compras} />}
        </>
      )}
    </div>
  );
}
const PAGO_COMPRA = {
  EFECTIVO_CAJA: 'Efectivo de la caja',
  EFECTIVO: 'Efectivo (no de la caja)',
  YAPE: 'Yape',
  PLIN: 'Plin',
  TRANSFERENCIA: 'Transferencia',
  CREDITO: 'Crédito',
  MIXTO: 'Mixto',
};
const ORDEN_PAGO_COMPRA = Object.keys(PAGO_COMPRA);

/** Con qué se pagó la compra: el detalle (medio_pago) o, en datos viejos, tipo_pago. */
const medioCompra = (c) => c.medio_pago || c.tipo_pago || '';

/** Compras del período (solo el administrador): total por forma de pago y el detalle. */
function ComprasDelPeriodo({ compras }) {
  const [medioFiltro, setMedioFiltro] = useState('');
  const vigentes = compras.filter((c) => c.estado !== 'CANCELADA');
  const total = vigentes.reduce((s, c) => s + (Number(c.total) || 0), 0);
  const porMedio = {};
  for (const c of vigentes) {
    const m = medioCompra(c);
    porMedio[m] = porMedio[m] || { medio: m, cantidad: 0, monto: 0 };
    porMedio[m].cantidad += 1;
    porMedio[m].monto += Number(c.total) || 0;
  }
  const resumen = Object.values(porMedio).sort(
    (a, b) => (ORDEN_PAGO_COMPRA.indexOf(a.medio) + 99) % 99 - (ORDEN_PAGO_COMPRA.indexOf(b.medio) + 99) % 99
  );
  const lista = medioFiltro ? compras.filter((c) => medioCompra(c) === medioFiltro) : compras;
  const enLista = lista.filter((c) => c.estado !== 'CANCELADA');
  const totalLista = enLista.reduce((s, c) => s + (Number(c.total) || 0), 0);
  const porPagar = enLista.reduce((s, c) => s + (Number(c.saldo_pendiente) || 0), 0);
  return (
    <>
      {resumen.length > 0 && (
        <div className="rep-seccion">
          <h2>Compras por forma de pago</h2>
          <div className="rep-tabla-wrapper">
            <table className="rep-tabla rep-tabla-metodos">
              <thead>
                <tr>
                  <th>Pagado con</th>
                  <th className="num">Compras</th>
                  <th className="num">Monto</th>
                  <th className="rep-metodo-barra-th">Del total</th>
                  <th>
                    <span className="rep-solo-lector">Ver compras</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {resumen.map((m) => {
                  const parte = total > 0 ? (m.monto / total) * 100 : 0;
                  const activo = medioFiltro === m.medio;
                  return (
                    <tr key={m.medio} data-metodo={m.medio} className={activo ? 'rep-fila-activa' : ''}>
                      <td>{PAGO_COMPRA[m.medio] || m.medio || 'Sin dato'}</td>
                      <td className="num">{m.cantidad}</td>
                      <td className="num">{soles(m.monto)}</td>
                      <td>
                        <div className="rep-metodo-barra">
                          <span className="rep-metodo-pista">
                            <span className="rep-metodo-relleno" style={{ width: `${Math.min(100, parte)}%` }} />
                          </span>
                          <span className="rep-metodo-porcentaje">{parte.toFixed(1)}%</span>
                        </div>
                      </td>
                      <td className="rep-celda-accion">
                        <button
                          type="button"
                          className={`rep-boton-ver${activo ? ' activo' : ''}`}
                          aria-pressed={activo}
                          onClick={() => setMedioFiltro(activo ? '' : m.medio)}
                        >
                          {activo ? 'Viendo' : 'Ver compras'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="rep-nota">
            Total comprado: <strong>{soles(total)}</strong>. "Efectivo de la caja" es lo que salió de la caja abierta (ya
            está descontado en Caja); lo demás no tocó la caja. No cuenta las compras canceladas.
          </p>
        </div>
      )}
    <div className="rep-seccion">
      <h2>
        Compras del período ({enLista.length})
        {medioFiltro && (
          <>
            {' '}
            · {PAGO_COMPRA[medioFiltro] || medioFiltro}{' '}
            <button type="button" className="rep-boton-ver" onClick={() => setMedioFiltro('')}>
              Ver todas
            </button>
          </>
        )}
      </h2>
      <div className="rep-tabla-wrapper">
        <table className="rep-tabla">
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Folio</th>
              <th>Proveedor</th>
              <th>Comprobante</th>
              <th>Pago</th>
              <th>Estado</th>
              <th>Registró</th>
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {lista.map((c) => (
              <tr key={c.id}>
                <td>{c.fecha_compra}</td>
                <td>{c.folio}</td>
                <td>
                  {c.proveedor}
                  {c.proveedor_documento && <span className="rep-sub">{c.proveedor_documento}</span>}
                </td>
                <td>{textoComprobanteCompra(c)}</td>
                <td>
                  {PAGO_COMPRA[medioCompra(c)] || medioCompra(c)}
                  {c.saldo_pendiente > 0.004 && <span className="rep-sub">Debe {soles(c.saldo_pendiente)}</span>}
                </td>
                <td>{c.estado}</td>
                <td>{c.registrado_por}</td>
                <td className="num">{soles(c.total)}</td>
              </tr>
            ))}
            {lista.length === 0 && (
              <tr>
                <td colSpan={8} className="rep-sin-resultados">
                  No hay compras en este período.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {lista.length > 0 && (
        <p className="rep-nota">
          {medioFiltro ? 'Total con este pago' : 'Total comprado'}: <strong>{soles(totalLista)}</strong>
          {porPagar > 0.004 && (
            <>
              {' '}
              · Por pagar a proveedores: <strong>{soles(porPagar)}</strong>
            </>
          )}
          . No cuenta las compras canceladas.
        </p>
      )}
    </div>
    </>
  );
}

/** "Cómo pagó": cada parte del pago; con un filtro, resalta la de ese medio. */
function ComoPago({ partes, metodoFiltro }) {
  const mixto = partes.length > 1;
  return (
    <span className="rep-como-pago">
      {mixto && <span className="rep-etiqueta-mixto">Mixto</span>}
      {partes.map((p, i) => {
        const tono = metodoFiltro === 'TODOS' ? '' : p.metodo === metodoFiltro ? ' resaltada' : ' atenuada';
        return (
          <span key={i} data-metodo={p.metodo} className={`rep-pieza${tono}`}>
            {mixto ? `${soles(p.monto)} ` : ''}
            {nombreMetodo(p.metodo)}
            {i < partes.length - 1 ? ' +' : ''}
          </span>
        );
      })}
    </span>
  );
}

// Texto del botón según el comprobante que tiene la venta.
function textoVerComprobante(venta) {
  const tipo = venta.comprobante?.tipo;
  if (tipo === 'FACTURA') return 'Ver factura';
  if (tipo === 'BOLETA') return 'Ver boleta';
  return 'Ver nota de venta';
}

/** Los productos de una venta, al desplegarla. */
function ProductosDeVenta({ venta, esMixto, onVerComprobante }) {
  const productos = venta.productos || [];
  return (
    <div className="rep-productos">
      {venta.estado === 'COMPLETADA' && onVerComprobante && (
        <div className="rep-productos-acciones">
          <button type="button" className="rep-boton-ver" onClick={onVerComprobante}>
            {textoVerComprobante(venta)}
          </button>
        </div>
      )}
      {productos.length === 0 ? (
        <p className="rep-nota">No se pudieron leer los productos de esta venta.</p>
      ) : (
        <table className="rep-productos-tabla">
          <thead>
            <tr>
              <th>Producto</th>
              <th className="num">Cant.</th>
              <th className="num">Precio</th>
              <th className="num">Subtotal</th>
            </tr>
          </thead>
          <tbody>
            {productos.map((p, i) => (
              <tr key={i}>
                <td>{p.nombre}</td>
                <td className="num">{Number(p.cantidad).toLocaleString('es-PE', { maximumFractionDigits: 3 })}</td>
                <td className="num">{soles(p.precio_unitario)}</td>
                <td className="num">{soles(p.subtotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {esMixto && <p className="rep-nota">Pago mixto: los productos son de toda la venta; el pago se repartió como dice "Cómo pagó".</p>}
    </div>
  );
}

function FilaVenta({ venta, partes, comp, abierta, metodoFiltro, cobrado, onAlternar, onVerComprobante }) {
  const columnas = metodoFiltro === 'TODOS' ? 8 : 9;
  return (
    <>
      <tr className={abierta ? 'rep-fila-abierta' : ''}>
        <td>{venta.folio}</td>
        <td>{fechaHoraLima(venta.fecha_hora)}</td>
        <td>{venta.cajero}</td>
        <td>
          <ComoPago partes={partes} metodoFiltro={metodoFiltro} />
        </td>
        <td>
          <span className="rep-comp">
            <span>{comp.texto}</span>
            <small className={`rep-comp-${comp.tono}`}>{comp.estado}</small>
          </span>
        </td>
        <td>
          <span className={`rep-badge rep-badge-${venta.estado.toLowerCase()}`}>{venta.estado}</span>
        </td>
        {metodoFiltro !== 'TODOS' && <td className="num rep-cobrado">{soles(cobrado)}</td>}
        <td className={`num${metodoFiltro === 'TODOS' ? ' rep-cobrado' : ' rep-total-tenue'}`}>{soles(venta.total)}</td>
        <td className="rep-celda-accion">
          <button type="button" className={`rep-boton-ver${abierta ? ' activo' : ''}`} aria-expanded={abierta} onClick={onAlternar}>
            {abierta ? 'Ocultar' : `Productos (${(venta.productos || []).length})`}
          </button>
        </td>
      </tr>
      {abierta && (
        <tr className="rep-fila-detalle">
          <td colSpan={columnas}>
            <ProductosDeVenta venta={venta} esMixto={partes.length > 1} onVerComprobante={onVerComprobante} />
          </td>
        </tr>
      )}
    </>
  );
}
