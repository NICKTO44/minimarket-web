import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowRightLeft,
  Ban,
  Bell,
  Check,
  CheckCheck,
  ChefHat,
  ChevronRight,
  ClipboardList,
  Minus,
  Plus,
  Printer,
  ReceiptText,
  Send,
  Split,
  StickyNote,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { api, API_URL } from '../../api/api';
import { confirmar } from '../../utils/confirmar';
import { esMesero } from '../../utils/menu';
import { tiempoAbierto, tituloPedido } from '../../utils/mesas';
import TicketMesa from '../../components/TicketMesa';
import { imprimirTicket } from '../../utils/imprimirTicket';
import ModalOpciones from './ModalOpciones';
import DialogoTexto from './DialogoTexto';
import CuentaSeparada from './CuentaSeparada';
import { usePedidoOptimista } from './usePedidoOptimista';
import { esRespaldoLavanderia } from '../../utils/textosEncargos';

const TODAS = '__todas__';

// Cada cuánto se trae lo último (barra/cocina marca productos listos).
const REFRESCO_MS = 6000;
// Cada cuánto se vuelve a traer la carta (platos agotados, carta de hoy).
const REFRESCO_PRODUCTOS_MS = 20000;
// Categoría de los platos del día (la crea el backend, ver carta.rs).
const CATEGORIA_CARTA = 'Carta del día';

/**
 * Pedido de una mesa (o para llevar): a la izquierda la carta, a la
 * derecha la cuenta. Lo nuevo queda "Por enviar" hasta que se manda a
 * preparar (sale la comanda); lo enviado ya no se edita, solo se anula.
 */
export default function PedidoMesa({ pedidoId, usuario, nombreTienda, mesas, onVolver, onCobrar, onIrACarta }) {
  const mesero = esMesero(usuario);
  const [productos, setProductos] = useState([]);
  // Mientras llega la carta no se dice "No hay productos con ese nombre".
  const [productosCargados, setProductosCargados] = useState(false);
  const [grupos, setGrupos] = useState([]);
  // null mientras carga; true si el negocio ya usó alguna vez la carta del día.
  const [usaCarta, setUsaCarta] = useState(null);
  const [busqueda, setBusqueda] = useState('');
  const [categoria, setCategoria] = useState(TODAS);
  const [error, setError] = useState(null);
  const [aviso, setAviso] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const [productoConOpciones, setProductoConOpciones] = useState(null);
  const [dialogo, setDialogo] = useState(null);
  const [ticket, setTicket] = useState(null);
  const [moverAbierto, setMoverAbierto] = useState(false);
  const [cuentaAbierta, setCuentaAbierta] = useState(false);
  const [separarAbierto, setSepararAbierto] = useState(false);
  const [imagenesFallidas, setImagenesFallidas] = useState(() => new Set());
  // Cambia en cada impresión para volver a dibujar (e imprimir) el ticket.
  const numeroTicket = useRef(0);
  // Módulo "Impresión de comandas": la comanda sale en la estación de
  // comandas, no en este equipo (el botón "Comanda" sigue reimprimiendo aquí si hace falta).
  const [comandasAuto, setComandasAuto] = useState(false);
  useEffect(() => {
    api
      .comandasEstado()
      .then((c) => setComandasAuto(!!c.activo))
      .catch(() => setComandasAuto(false));
  }, []);

  // Los cambios se ven al instante y se guardan en segundo plano.
  const {
    detalle,
    cargar,
    refrescar,
    guardando,
    sincronizar,
    agregar,
    cambiarCantidad,
    cambiarNota,
    quitarPendiente,
    aplicarServidor,
  } = usePedidoOptimista(pedidoId, setError);

  useEffect(() => {
    Promise.all([cargar(), api.productos(), api.modificadores()])
      .then(([, p, g]) => {
        // El costo de envío de Pedidos delivery no es un plato de la carta.
        setProductos(p.filter((x) => !esRespaldoLavanderia(x)));
        setGrupos(g);
        setProductosCargados(true);
      })
      .catch((e) => setError(e.message));
    // Solo para el aviso "Aún no hay carta de hoy" (si nunca la usan, no sale).
    api
      .categorias()
      .then((c) => setUsaCarta(c.some((x) => x.nombre === CATEGORIA_CARTA)))
      .catch(() => setUsaCarta(false));
  }, [cargar]);

  // La cocina puede marcar platos agotados mientras se toma el pedido.
  useEffect(() => {
    const intervalo = setInterval(() => {
      api
        .productos()
        .then((p) => setProductos(p.filter((x) => !esRespaldoLavanderia(x))))
        .catch(() => {});
    }, REFRESCO_PRODUCTOS_MS);
    return () => clearInterval(intervalo);
  }, []);

  useEffect(() => {
    const intervalo = setInterval(() => refrescar().catch(() => {}), REFRESCO_MS);
    return () => clearInterval(intervalo);
  }, [refrescar]);

  // Imprime el ticket apenas se dibuja (comanda o precuenta). Solo el
  // ticket: el resto del sistema no entra en la impresión (así la impresora
  // no recibe la página entera ni Chrome achica el ticket).
  useEffect(() => {
    if (!ticket) return undefined;
    const t = setTimeout(() => imprimirTicket(), 80);
    return () => clearTimeout(t);
  }, [ticket]);

  useEffect(() => {
    if (!aviso) return undefined;
    const t = setTimeout(() => setAviso(null), 2500);
    return () => clearTimeout(t);
  }, [aviso]);

  const gruposPorProducto = useMemo(() => {
    const mapa = new Map();
    grupos.forEach((g) =>
      g.producto_ids.forEach((pid) => {
        if (!mapa.has(pid)) mapa.set(pid, []);
        mapa.get(pid).push(g);
      })
    );
    return mapa;
  }, [grupos]);

  // La carta del día va primero (categoría y productos); luego lo de siempre.
  const categorias = useMemo(() => {
    // Un producto fijo que quedó en la categoría "Carta del día" va dentro de
    // esa misma pestaña (antes salía una pestaña repetida).
    const set = new Set(
      productos
        .filter((p) => !p.carta_dia && p.categoria_nombre !== CATEGORIA_CARTA)
        .map((p) => p.categoria_nombre)
        .filter(Boolean)
    );
    const resto = [...set].sort((a, b) => a.localeCompare(b));
    const hayCarta = productos.some((p) => p.carta_dia || p.categoria_nombre === CATEGORIA_CARTA);
    return hayCarta ? [CATEGORIA_CARTA, ...resto] : resto;
  }, [productos]);

  const hayCartaHoy = productos.some((p) => p.carta_dia);

  const productosVisibles = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    const enCategoria = (p) =>
      categoria === TODAS ||
      (categoria === CATEGORIA_CARTA
        ? p.carta_dia || p.categoria_nombre === CATEGORIA_CARTA
        : !p.carta_dia && p.categoria_nombre === categoria);
    return productos
      .filter((p) => enCategoria(p) && (!q || p.nombre.toLowerCase().includes(q) || p.codigo.toLowerCase().includes(q)))
      .sort((a, b) => Number(!!b.carta_dia) - Number(!!a.carta_dia));
  }, [productos, busqueda, categoria]);

  const items = detalle?.items || [];
  const pendientes = items.filter((i) => i.estado === 'PENDIENTE');
  const enviados = items.filter((i) => i.estado === 'ENVIADO');
  // Etapas de lo enviado: en preparación -> listo (barra/cocina) -> entregado.
  const preparando = enviados.filter((i) => !i.fecha_listo);
  const listos = enviados.filter((i) => i.fecha_listo && !i.fecha_entregado);
  const entregados = enviados.filter((i) => i.fecha_entregado);
  const anulados = items.filter((i) => i.estado === 'ANULADO');
  const activos = [...enviados, ...pendientes];
  const total = activos.reduce((s, i) => s + i.subtotal, 0);
  const unidades = activos.reduce((s, i) => s + i.cantidad, 0);

  // Para acciones que sí esperan al servidor (enviar, mover, anular).
  const ejecutar = async (accion, textoOk) => {
    setOcupado(true);
    setError(null);
    try {
      await sincronizar();
      const r = await accion();
      if (textoOk) setAviso(textoOk);
      return r;
    } catch (e) {
      setError(e.message);
      return null;
    } finally {
      setOcupado(false);
    }
  };

  const tocarProducto = (producto) => {
    setError(null);
    if (producto.agotado) {
      setError(`"${producto.nombre}" se agotó.`);
      return;
    }
    if (gruposPorProducto.has(producto.id)) {
      setProductoConOpciones(producto);
      return;
    }
    // Sin opciones: si ya hay una línea igual sin enviar, se le suma 1.
    const igual = pendientes.find((i) => i.producto_id === producto.id && !i.opciones && !i.nota);
    if (igual) {
      cambiarCantidad(igual, igual.cantidad + 1);
    } else {
      agregar({
        producto_id: producto.id,
        nombre_producto: producto.nombre,
        precio_unitario: producto.precio,
        cantidad: 1,
        opcion_ids: [],
        nota: null,
      });
    }
  };

  // Desde la ventana de opciones: el texto y el precio se arman aquí para
  // mostrarlos al instante; el servidor los vuelve a calcular al guardar.
  const agregarConOpciones = (producto, item) => {
    const elegidas = (gruposPorProducto.get(producto.id) || []).flatMap((g) =>
      g.opciones.filter((o) => item.opcion_ids.includes(o.id))
    );
    agregar({
      producto_id: producto.id,
      nombre_producto: producto.nombre,
      precio_unitario: producto.precio + elegidas.reduce((s, o) => s + o.precio_extra, 0),
      opciones: elegidas.map((o) => o.nombre).join(', ') || null,
      cantidad: item.cantidad,
      opcion_ids: item.opcion_ids,
      nota: item.nota,
    });
    setProductoConOpciones(null);
  };

  const cambiarCantidadLinea = (item, cantidad) => {
    if (cantidad < 1) {
      quitar(item);
      return;
    }
    cambiarCantidad(item, cantidad);
  };

  const quitar = (item) => {
    if (item.estado === 'PENDIENTE') {
      quitarPendiente(item);
      return;
    }
    setDialogo({
      titulo: `Anular ${item.cantidad} × ${item.nombre_producto}`,
      mensaje: 'Ya se mandó a preparar. Queda registrado quién lo anuló y por qué.',
      placeholder: 'Motivo (ej. el cliente cambió de pedido)',
      obligatorio: true,
      peligro: true,
      textoConfirmar: 'Anular',
      alConfirmar: async (motivo) => {
        await sincronizar();
        aplicarServidor(await api.pedidoQuitarItem(pedidoId, item.id, motivo));
      },
    });
  };

  // Una línea de varios platos iguales se parte en dos: uno queda aparte para
  // ponerle su propia nota ("uno sin cebolla"). Solo sin opciones elegidas
  // (las opciones tienen su propio precio y se eligen al agregar).
  const separarUno = (item) => {
    if (item.cantidad < 2 || item.opciones) return;
    cambiarCantidad(item, item.cantidad - 1);
    agregar({
      producto_id: item.producto_id,
      nombre_producto: item.nombre_producto,
      precio_unitario: item.precio_unitario,
      cantidad: 1,
      opcion_ids: [],
      nota: null,
    });
  };

  const editarNota = (item) => {
    setDialogo({
      titulo: `Nota para ${item.nombre_producto}`,
      mensaje:
        item.cantidad > 1
          ? `Sale en la comanda de barra/cocina y va para los ${item.cantidad}. Si uno lleva algo distinto, primero toca “Separar” y ponle su nota.`
          : 'Sale en la comanda de barra/cocina.',
      placeholder: 'Ej. sin azúcar, bien caliente',
      valorInicial: item.nota || '',
      textoConfirmar: 'Guardar nota',
      alConfirmar: async (nota) => cambiarNota(item, nota),
    });
  };

  // Un doble clic no manda dos veces (el segundo daba "No hay productos
  // nuevos para enviar").
  const enviando = useRef(false);
  const enviar = async () => {
    if (enviando.current) return;
    enviando.current = true;
    try {
      const comanda = await ejecutar(() => api.pedidoEnviar(pedidoId), 'Enviado a preparar');
      if (!comanda) return;
      if (!comandasAuto) {
        setTicket({ tipo: 'COMANDA', pedido: comanda.pedido, items: comanda.items, clave: ++numeroTicket.current });
      }
      await cargar().catch(() => {});
    } finally {
      enviando.current = false;
    }
  };

  const entregar = async (lineas) => {
    const r = await ejecutar(() => api.preparacionEntregado(lineas.map((i) => i.id)), 'Entregado');
    if (r) cargar().catch(() => {});
  };

  const imprimirPrecuenta = () => {
    setTicket({ tipo: 'PRECUENTA', pedido: detalle, items: activos, clave: ++numeroTicket.current });
  };

  const reimprimirComanda = () => {
    setTicket({ tipo: 'COMANDA', pedido: detalle, items: enviados, clave: ++numeroTicket.current });
  };

  const anularPedido = () => {
    const hayEnviados = enviados.length > 0;
    setDialogo({
      titulo: `¿Anular ${tituloPedido(detalle)}?`,
      mensaje: hayEnviados
        ? 'Ya se preparó parte del pedido. Escribe el motivo; queda registrado.'
        : 'La mesa queda libre y el pedido se descarta.',
      placeholder: 'Motivo',
      obligatorio: hayEnviados,
      peligro: true,
      textoConfirmar: 'Anular pedido',
      alConfirmar: async (motivo) => {
        await sincronizar();
        await api.pedidoAnular(pedidoId, motivo);
        onVolver();
      },
    });
  };

  const moverA = async (mesa) => {
    const d = await ejecutar(() => api.pedidoMover(pedidoId, mesa.id), `Pedido movido a ${mesa.nombre}`);
    if (d) {
      aplicarServidor(d);
      setMoverAbierto(false);
    }
  };

  // Antes de salir se termina de guardar lo que falte. Si no se pidió nada,
  // la mesa vuelve a quedar libre (el servidor solo borra un pedido vacío).
  const volver = () => {
    sincronizar()
      .then(() => api.pedidoDescartarVacio(pedidoId))
      .catch(() => {})
      .finally(onVolver);
  };
  // Si se sale de la pantalla por el menú (sin "Volver"), lo mismo, unos
  // segundos después para que termine de guardarse lo último que se tocó.
  // Solo si de verdad se salió: si la pantalla se vuelve a montar con el
  // mismo pedido (React en desarrollo, o al girar la tableta), no se toca,
  // porque el mesero lo sigue usando (antes se borraba y salía "El pedido no
  // existe" al enviar a preparar).
  const pedidoEnPantalla = useRef(null);
  useEffect(() => {
    pedidoEnPantalla.current = pedidoId;
    return () => {
      pedidoEnPantalla.current = null;
      setTimeout(() => {
        if (pedidoEnPantalla.current !== pedidoId) api.pedidoDescartarVacio(pedidoId).catch(() => {});
      }, 3000);
    };
  }, [pedidoId]);

  const cobrar = async () => {
    if (activos.length === 0) return;
    if (pendientes.length > 0) {
      const ok = await confirmar({
        titulo: `Hay ${pendientes.length} producto(s) sin enviar a preparar`,
        mensaje: 'Si igual se cobran (por ejemplo, una bebida embotellada), continúa. Si no, envíalos primero.',
        textoConfirmar: 'Cobrar igual',
        icono: 'aviso',
      });
      if (!ok) return;
    }
    // Se cobra exactamente lo que quedó guardado en el servidor.
    const actual = await ejecutar(() => api.pedido(pedidoId));
    if (!actual) return;
    const lineas = actual.items.filter((i) => i.estado !== 'ANULADO');
    if (lineas.length === 0) return;
    onCobrar({ ...actual, items: lineas });
  };

  // Cuentas separadas: lo que paga esta persona, con su cantidad.
  const lineasDe = (seleccion) =>
    seleccion.map(({ item, cantidad }) => ({
      ...item,
      cantidad,
      subtotal: Math.round(cantidad * item.precio_unitario * 100) / 100,
    }));

  const precuentaSeparada = (seleccion) => {
    setTicket({ tipo: 'PRECUENTA', pedido: detalle, items: lineasDe(seleccion), clave: ++numeroTicket.current });
  };

  const cobrarSeparado = async (seleccion) => {
    if (seleccion.some((s) => s.item.estado === 'PENDIENTE')) {
      const ok = await confirmar({
        titulo: 'Hay productos sin enviar a preparar en esta cuenta',
        mensaje: 'Si igual se cobran (por ejemplo, una bebida embotellada), continúa. Si no, envíalos primero.',
        textoConfirmar: 'Cobrar igual',
        icono: 'aviso',
      });
      if (!ok) return;
    }
    // Se revisa contra lo guardado en el servidor (otro pudo cambiar la mesa).
    const actual = await ejecutar(() => api.pedido(pedidoId));
    if (!actual) return;
    const vigentes = actual.items.filter((i) => i.estado !== 'ANULADO');
    const lineas = [];
    for (const { item, cantidad } of seleccion) {
      const i = vigentes.find((x) => x.id === item.id);
      if (!i || i.cantidad < cantidad) {
        setError('El pedido cambió. Vuelve a elegir lo que paga esta persona.');
        setSepararAbierto(false);
        return;
      }
      lineas.push({ item: i, cantidad });
    }
    setSepararAbierto(false);
    // Si eligió todo lo que queda, es el cobro de siempre y la mesa se libera.
    const esTodo = vigentes.every((i) => lineas.some((l) => l.item.id === i.id && l.cantidad === i.cantidad));
    if (esTodo) {
      onCobrar({ ...actual, items: vigentes });
      return;
    }
    onCobrar({
      ...actual,
      items: lineasDe(lineas),
      parcial: lineas.map((l) => ({ item_id: l.item.id, cantidad: l.cantidad })),
    });
  };

  if (!detalle) {
    return (
      <div className="pedido-layout">
        <p className="mesas-vacio">{error || 'Cargando pedido...'}</p>
        {error && (
          <button type="button" className="mesas-boton-secundario" onClick={onVolver}>
            <ArrowLeft size={16} /> Volver a mesas
          </button>
        )}
      </div>
    );
  }

  const mesasLibres = mesas.filter((m) => !m.pedido && m.id !== detalle.mesa_id);

  const filaItem = (item) => {
    const editable = item.estado === 'PENDIENTE';
    const esListo = item.estado === 'ENVIADO' && item.fecha_listo && !item.fecha_entregado;
    const puedeAnular = item.estado === 'ENVIADO' && !item.fecha_entregado && !mesero;
    return (
      <div
        key={item.id}
        className={`pedido-item pedido-item-${item.estado.toLowerCase()}${item.fecha_entregado ? ' pedido-item-entregado' : ''}`}
      >
        <div className="pedido-item-info">
          <span className="pedido-item-nombre">
            {!editable && <span className="pedido-item-cant-fija">{item.cantidad}×</span>}
            {item.nombre_producto}
          </span>
          {item.opciones && <span className="pedido-item-opciones">{item.opciones}</span>}
          {item.nota && <span className="pedido-item-nota">“{item.nota}”</span>}
          <span className="pedido-item-precio">
            S/ {item.precio_unitario.toFixed(2)} c/u · <strong>S/ {item.subtotal.toFixed(2)}</strong>
          </span>
        </div>
        {editable && (
          <div className="pedido-item-controles">
            <button type="button" onClick={() => editarNota(item)} aria-label="Nota" title="Nota para cocina">
              <StickyNote size={15} />
            </button>
            {item.cantidad > 1 && !item.opciones && (
              <button
                type="button"
                onClick={() => separarUno(item)}
                aria-label="Separar uno"
                title="Separar uno para ponerle su propia nota"
              >
                <Split size={15} />
              </button>
            )}
            <button type="button" onClick={() => cambiarCantidadLinea(item, item.cantidad - 1)} aria-label="Menos">
              {item.cantidad === 1 ? <Trash2 size={15} /> : <Minus size={15} />}
            </button>
            <span>{item.cantidad}</span>
            <button type="button" onClick={() => cambiarCantidadLinea(item, item.cantidad + 1)} aria-label="Más">
              <Plus size={15} />
            </button>
          </div>
        )}
        {esListo && (
          <button type="button" className="pedido-item-entregar" onClick={() => entregar([item])} disabled={ocupado}>
            <Check size={14} /> Entregado
          </button>
        )}
        {puedeAnular && (
          <button type="button" className="pedido-item-anular" onClick={() => quitar(item)} title="Anular">
            <X size={15} />
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="pedido-layout">
      {/* ---------- Carta ---------- */}
      <div className="pedido-carta">
        <div className="pedido-carta-top">
          <button type="button" className="mesas-boton-secundario pedido-volver" onClick={volver}>
            <ArrowLeft size={16} /> Mesas
          </button>
          <input
            className="mesas-input pedido-buscador"
            placeholder="Buscar producto..."
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
          />
        </div>
        {usaCarta && !hayCartaHoy && productos.length > 0 && (
          <div className="pedido-sin-carta">
            <span>Aún no hay carta de hoy.</span>
            {onIrACarta && (
              <button type="button" className="mesas-boton-secundario" onClick={onIrACarta}>
                <ClipboardList size={15} /> Armar carta
              </button>
            )}
          </div>
        )}
        <div className="pedido-categorias">
          <button type="button" className={categoria === TODAS ? 'activo' : ''} onClick={() => setCategoria(TODAS)}>
            Todo
          </button>
          {categorias.map((c) => (
            <button key={c} type="button" className={categoria === c ? 'activo' : ''} onClick={() => setCategoria(c)}>
              {c}
            </button>
          ))}
        </div>
        <div className="pedido-productos">
          {productosVisibles.map((p) => {
            const tieneOpciones = gruposPorProducto.has(p.id);
            const conImagen = p.imagen_url && !imagenesFallidas.has(p.id);
            return (
              <button
                key={p.id}
                type="button"
                className={`pedido-producto${p.agotado ? ' agotado' : ''}`}
                aria-disabled={p.agotado || undefined}
                onClick={() => tocarProducto(p)}
              >
                {conImagen ? (
                  <img
                    src={`${API_URL}${p.imagen_url}`}
                    alt=""
                    onError={() => setImagenesFallidas((s) => new Set(s).add(p.id))}
                  />
                ) : (
                  <span className="pedido-producto-inicial">{p.nombre.charAt(0).toUpperCase()}</span>
                )}
                <span className="pedido-producto-nombre">{p.nombre}</span>
                <span className="pedido-producto-fila">
                  <span className="pedido-producto-precio">S/ {p.precio.toFixed(2)}</span>
                  {p.agotado ? (
                    <span className="pedido-producto-agotado">Agotado</span>
                  ) : (
                    tieneOpciones && <span className="pedido-producto-opciones">opciones</span>
                  )}
                </span>
              </button>
            );
          })}
          {productosVisibles.length === 0 && (
            <p className="mesas-vacio">{productosCargados ? 'No hay productos con ese nombre.' : 'Cargando la carta…'}</p>
          )}
        </div>
      </div>

      {/* Celular: barra para ver la cuenta */}
      <button type="button" className="pedido-barra-movil" onClick={() => setCuentaAbierta(true)}>
        <span className="pedido-barra-titulo">{tituloPedido(detalle)}</span>
        <span className="pedido-barra-detalle">
          {pendientes.length > 0 && <span className="mesa-card-alerta">{pendientes.length} por enviar</span>}
          S/ {total.toFixed(2)} <ChevronRight size={16} />
        </span>
      </button>

      {/* ---------- Cuenta ---------- */}
      <div className={`pedido-cuenta${cuentaAbierta ? ' abierta' : ''}`}>
        <div className="pedido-cuenta-header">
          <div>
            <h2>{tituloPedido(detalle)}</h2>
            <span className="pedido-cuenta-meta">
              #{detalle.id} · {tiempoAbierto(detalle.minutos_abierto)}
              {detalle.mesero ? ` · ${detalle.mesero}` : ''}
              {guardando && <span className="pedido-guardando"> · Guardando…</span>}
            </span>
          </div>
          <button type="button" className="pedido-cerrar-movil" onClick={() => setCuentaAbierta(false)} aria-label="Cerrar">
            <X size={20} />
          </button>
        </div>

        <div className="pedido-cuenta-items">
          {activos.length === 0 && (
            <p className="pedido-vacio">Toca los productos de la carta para agregarlos al pedido.</p>
          )}
          {listos.length > 0 && (
            <div className="pedido-bloque-listo">
              <span className="pedido-seccion pedido-seccion-listo">
                <Bell size={13} /> Listo para entregar
              </span>
              {listos.map(filaItem)}
              {listos.length > 1 && (
                <button type="button" className="pedido-entregar-todo" onClick={() => entregar(listos)} disabled={ocupado}>
                  <CheckCheck size={16} /> Entregar todo lo listo
                </button>
              )}
            </div>
          )}
          {pendientes.length > 0 && (
            <>
              <span className="pedido-seccion pedido-seccion-pendiente">Por enviar a preparar</span>
              {pendientes.map(filaItem)}
            </>
          )}
          {preparando.length > 0 && (
            <>
              <span className="pedido-seccion pedido-seccion-preparando">
                <ChefHat size={13} /> {comandasAuto ? 'En cocina' : 'En preparación'}
              </span>
              {preparando.map(filaItem)}
            </>
          )}
          {entregados.length > 0 && (
            <>
              <span className="pedido-seccion">
                <Check size={13} /> Entregado
              </span>
              {entregados.map(filaItem)}
            </>
          )}
          {anulados.length > 0 && (
            <details className="pedido-anulados">
              <summary>{anulados.length} anulado(s)</summary>
              {anulados.map(filaItem)}
            </details>
          )}
        </div>

        <div className="pedido-cuenta-pie">
          {error && <p className="mesas-error">{error}</p>}
          {aviso && <p className="mesas-aviso">{aviso}</p>}
          <div className="pedido-total">
            <span>
              Total <small>({unidades} {unidades === 1 ? 'producto' : 'productos'})</small>
            </span>
            <strong>S/ {total.toFixed(2)}</strong>
          </div>

          <button
            type="button"
            className="mesas-boton-primario pedido-enviar"
            onClick={enviar}
            disabled={ocupado || pendientes.length === 0}
          >
            <Send size={16} /> Enviar a preparar{pendientes.length > 0 ? ` (${pendientes.length})` : ''}
          </button>

          <div className="pedido-acciones">
            <button type="button" onClick={imprimirPrecuenta} disabled={activos.length === 0}>
              <ReceiptText size={15} /> Precuenta
            </button>
            <button type="button" onClick={reimprimirComanda} disabled={enviados.length === 0}>
              <Printer size={15} /> Comanda
            </button>
            {detalle.tipo === 'MESA' && (
              <button type="button" onClick={() => setMoverAbierto(true)}>
                <ArrowRightLeft size={15} /> Mover
              </button>
            )}
            {!mesero && detalle.tipo === 'MESA' && unidades > 1 && (
              <button type="button" onClick={() => setSepararAbierto(true)} title="Cuentas separadas: cada uno paga lo suyo">
                <Users size={15} /> Dividir
              </button>
            )}
            {!(mesero && enviados.length > 0) && (
              <button type="button" className="peligro" onClick={anularPedido}>
                <Ban size={15} /> Anular
              </button>
            )}
          </div>

          {!mesero && (
            <button
              type="button"
              className="pedido-cobrar"
              onClick={cobrar}
              disabled={ocupado || activos.length === 0}
            >
              Cobrar S/ {total.toFixed(2)}
            </button>
          )}
        </div>
      </div>

      {productoConOpciones && (
        <ModalOpciones
          producto={productoConOpciones}
          grupos={gruposPorProducto.get(productoConOpciones.id) || []}
          onCerrar={() => setProductoConOpciones(null)}
          onAgregar={(item) => agregarConOpciones(productoConOpciones, item)}
        />
      )}

      {moverAbierto && (
        <div className="mesas-modal-velo" onMouseDown={(e) => e.target === e.currentTarget && setMoverAbierto(false)}>
          <div className="mesas-modal mesas-modal-chico">
            <h2>Mover a otra mesa</h2>
            <p className="mesas-modal-mensaje">El pedido completo pasa a la mesa que elijas.</p>
            {mesasLibres.length === 0 ? (
              <p className="mesas-vacio">No hay mesas libres.</p>
            ) : (
              <div className="pedido-mover-grid">
                {mesasLibres.map((m) => (
                  <button key={m.id} type="button" onClick={() => moverA(m)} disabled={ocupado}>
                    {m.nombre}
                    <small>{m.zona}</small>
                  </button>
                ))}
              </div>
            )}
            <div className="mesas-modal-acciones">
              <button type="button" className="mesas-boton-secundario" onClick={() => setMoverAbierto(false)}>
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {separarAbierto && (
        <CuentaSeparada
          items={activos}
          ocupado={ocupado}
          onPrecuenta={precuentaSeparada}
          onCobrar={cobrarSeparado}
          onCerrar={() => setSepararAbierto(false)}
        />
      )}

      {dialogo && <DialogoTexto {...dialogo} onCerrar={() => setDialogo(null)} />}

      {ticket &&
        createPortal(
          <TicketMesa
            key={ticket.clave}
            tipo={ticket.tipo}
            pedido={ticket.pedido}
            items={ticket.items}
            nombreTienda={nombreTienda}
          />,
          document.body
        )}
    </div>
  );
}
