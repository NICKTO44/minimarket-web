import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { urlLogo } from '../../utils/logoNegocio';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { api, API_URL, esSinConexion } from '../../api/api';
import {
  ahoraLima,
  copiaSinConexion,
  descontarStockGuardado,
  encolar,
  folioProvisional,
  guardarTelefono,
  nuevoCodigo,
  programarSincronizacion,
  sumarVentaGuardada,
} from '../../utils/sinConexion';
import './POS.css';
import Recibo from '../../components/Recibo';
import '../../components/Recibo.css';
import EscanerCodigoBarras from '../../components/EscanerCodigoBarras';
import { ChevronRight, ShoppingCart } from 'lucide-react';
import { METODOS_DE_ABONO, METODOS_DE_COBRO, METODOS_OTRO_MIXTO, METODOS_SEGUNDO_MIXTO, nombreMetodo, pagoParaImprimir, textoPago } from '../../utils/metodoPago';
import { tituloPedido } from '../../utils/mesas';
import { abreviaturaUnidad, etiquetaUnidad } from '../../utils/unidades';
import { UNIDAD_PIE_TABLAR, formatoCantidad, formatoPrecio, leerCantidad, seVendeFraccionado, subtotalLinea } from '../../utils/medidas';
import { aplicarDescuentos, textoDescuento } from '../../utils/descuentoVenta';
import { conAutomaticos, conGratis, partirRegalos } from '../../utils/cargosRapidos';
import EditorDescuento from '../../components/DescuentoVenta';
import CalculadoraPieTablar from '../../components/CalculadoraPieTablar';
import CantidadFraccionada from '../../components/CantidadFraccionada';
import ElegirPresentacion from '../../components/ElegirPresentacion';
import { agruparOpciones, detallePresentacion, escalaPara, escalasDe, indicePorCodigo, precioPresentacionPara, precioUnitarioDe } from '../../utils/presentaciones';
import CotizacionImprimible from '../../components/CotizacionImprimible';
import { numeroCotizacion } from '../../utils/formato';
import '../../components/PantallaModulo.css';
import SelectorTalla from '../../components/SelectorTalla';
import { datosA4DeDocumento, datosA4DeNotaVenta, imprimirComprobanteA4 } from '../../utils/facturaA4';
import { datosClasicos } from '../../utils/documentoVenta';
import { comprobanteClasico } from '../../utils/comprobanteClasico';
import { agruparPorModelo } from '../../utils/variantes';
import { esRespaldoLavanderia } from '../../utils/textosEncargos';
import AvisoNotaCredito from '../../components/AvisoNotaCredito';
import { enlaceComprobantePublico } from '../../utils/enlacePublico';
import { imprimirTicket } from '../../utils/imprimirTicket';
import { etiquetaTicket, papelTicket } from '../../utils/papelTicket';
import { alternativasDe, etiquetaCondicion, fichaCoincide, mapaFichas, resumenFicha, textoPlano } from '../../utils/medicamentos';
import AlternativasMedicamento from '../../components/AlternativasMedicamento';
import SelectorPrecio, { PreciosTarjeta } from '../../components/SelectorPrecio';
import { opcionesDePrecio, usePreciosVenta } from '../../utils/tresPrecios';
import VentaTabla, { ResultadosTabla } from './VentaTabla';
import { BotonFueraInventario, EtiquetaFueraInventario, FormularioFueraInventario } from './FueraInventario';
import { esFueraInventario, fueraParaEnviar } from '../../utils/fueraInventario';
import { solesDeFijo, totalEnDolares } from '../../utils/moneda';
import { hoyLima as hoyEnLima } from '../../utils/formato';
import { etiquetaRol } from '../../utils/menu';
import { codigosDeVenta, precioSinIgv } from '../../utils/codigosVenta';
import { MOTIVOS_GRATUITA, nombreMotivoGratuita } from '../../utils/igv';
import { deEditorial, resumenLibro, textoLibro, useFichasLibro, valoresDe } from '../../utils/libros';
import { coincidenTodas, palabrasDeBusqueda } from '../../utils/repuestos';
import EquivalentesRepuesto from '../../components/EquivalentesRepuesto';
import { equivalentesElegidos, useEquivalentes } from '../../utils/equivalentes';
import VehiculoVenta from '../../components/VehiculoVenta';
import ElegirPaquete from '../../components/ElegirPaquete';
import { VEHICULO_VACIO, lineasDePaquete, vehiculoParaEnviar } from '../../utils/vehiculos';
import {
  claveCodigo,
  compatibilidadCoincide,
  compatibleCon,
  equivalentesDe,
  fichaRepuestoCoincide,
  indiceCodigos,
  mapaCompatibilidades,
  mapaPorProducto,
  marcasYModelos,
  resumenRepuesto,
  textoGarantia,
} from '../../utils/repuestos';
import RecetaVenta, { RECETA_VACIA, recetaParaEnviar } from '../../components/RecetaVenta';
import { useAlCambiarDeDia } from '../../utils/cambioDeDia';
import { estiloCategoria } from '../../utils/altoContraste';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

const DEBOUNCE_BUSQUEDA_VIVA_MS = 400;
const DURACION_MENSAJE_ESCANEO_MS = 2500;
// Pistola de código de barras: escribe cada letra en pocos milisegundos y
// termina con Enter. Una persona tarda bastante más entre tecla y tecla.
const PAUSA_MAX_PISTOLA_MS = 50;
const LARGO_MIN_PISTOLA = 4;

const REGLAS_DOCUMENTO = {
  DNI: { maxLength: 8, soloNumeros: true, label: 'DNI (8 dígitos)' },
  CE: { maxLength: 12, soloNumeros: false, label: 'Carnet de Extranjería' },
  PASAPORTE: { maxLength: 12, soloNumeros: false, label: 'Pasaporte' },
  RUC: { maxLength: 11, soloNumeros: true, label: 'RUC (11 dígitos)' },
};

// "26 und", "2.5 kg" -- el stock puede tener decimales (productos por peso).
function etiquetaStock(producto) {
  const cantidad = Number.isInteger(producto.stock)
    ? producto.stock
    : Number(producto.stock.toFixed(2));
  return `${cantidad} ${abreviaturaUnidad(producto.unidad_medida)}`;
}

// Producto que controla stock y no tiene nada: no se puede vender.
const sinStock = (producto) => producto.controla_stock !== false && producto.stock <= 0;

const redondear2 = (n) => Math.round(n * 100) / 100;
const redondear3 = (n) => Math.round(n * 1000) / 1000;

// Identifica una línea del carrito. Un producto normal tiene una sola
// línea (su id); las líneas de un pedido de mesa y las de venta por
// medidas llevan clave propia porque el mismo producto puede repetirse.
const claveDe = (item) => item.clave || item.id;
// Línea agregada con la calculadora de pie tablar: su cantidad son los
// pies calculados, no se cambia con − y +.
const esLineaMedida = (item) => typeof item.clave === 'string' && item.clave.startsWith('medida-');

/**
 * Cantidad del carrito que se puede escribir (módulo "Venta por medidas"):
 * 0.5 kg, 37.5 pies. Se aplica al salir del campo o con Enter; si lo
 * escrito no sirve, vuelve a la cantidad anterior.
 */
function CantidadEditable({ valor, onCambiar, etiqueta }) {
  const [texto, setTexto] = useState(null);
  const aplicar = () => {
    if (texto === null) return;
    const nueva = leerCantidad(texto);
    if (nueva !== null && nueva !== valor) onCambiar(nueva);
    setTexto(null);
  };
  return (
    <input
      className="pos-cantidad-input"
      inputMode="decimal"
      value={texto ?? formatoCantidad(valor)}
      onChange={(e) => setTexto(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={aplicar}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      aria-label={etiqueta}
    />
  );
}

// Precio de una línea del carrito que se puede cambiar SOLO para esta venta
// (módulo "Cambiar precio al vender"). El producto conserva su precio.
// Acepta hasta 6 decimales (320 la docena = 26.666667 c/u): el importe de
// la línea sí va al céntimo (6 × 26.666667 = S/ 160.00 exacto).
function leerPrecio(texto) {
  const precio = Math.round(parseFloat(String(texto).trim().replace(',', '.')) * 1e6) / 1e6;
  return Number.isFinite(precio) && precio > 0 && precio < 10000000 ? precio : null;
}

function PrecioEditable({ valor, onCambiar, etiqueta }) {
  const [texto, setTexto] = useState(null);
  const aplicar = () => {
    if (texto === null) return;
    const nuevo = leerPrecio(texto);
    if (nuevo !== null && nuevo !== valor) onCambiar(nuevo);
    setTexto(null);
  };
  return (
    <input
      className="pos-cantidad-input pos-precio-input"
      inputMode="decimal"
      value={texto ?? formatoPrecio(valor)}
      onChange={(e) => setTexto(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={aplicar}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      aria-label={etiqueta}
    />
  );
}

// Línea del carrito vendida en una presentación (módulo PRESENTACIONES):
// n rollos de 100 m entran como n × 100 m al precio del rollo / 100. Su
// clave es la de la presentación: dos toques suman un rollo más. Desde
// `mayor_desde` presentaciones (3 cajas), cada una a su precio por mayor.
const redondear6 = (n) => Math.round(n * 1e6) / 1e6;
// `porMayor`: el vendedor la eligió "por mayor" (módulo MAYOR_ELEGIBLE): va
// en su propia línea, al precio por mayor desde la primera.
function lineaDePresentacion(producto, presentacion, n, porMayor = false) {
  const precioCaja = precioPresentacionPara(presentacion, n, porMayor);
  return {
    ...producto,
    clave: `pres-${presentacion.id}${porMayor ? '-mayor' : ''}`,
    presentacion,
    cantidadPresentacion: n,
    cantidad: redondear6(presentacion.factor * n),
    precio: precioUnitarioDe(precioCaja, presentacion.factor),
    presentacionPorMayor: precioCaja !== presentacion.precio,
    elegidoPorMayor: porMayor,
    detalle: detallePresentacion(presentacion.nombre, n),
  };
}

// Por unidad "por mayor" elegido por el vendedor (módulo MAYOR_ELEGIBLE):
// línea propia al precio de la escala, aunque no llegue a la cantidad.
function lineaPorMayor(producto, escala) {
  return {
    ...producto,
    clave: `mayor-${producto.id}-${escala.desde}`,
    cantidad: 1,
    precio: escala.precio,
    precioNormal: producto.precio,
    porMayor: true,
    origenPrecio: 'mayor',
    elegidoPorMayor: true,
    descuentoMonto: 0,
  };
}

// Precio por volumen: en las líneas normales del carrito, el precio de la
// escala que alcanza su cantidad (las de "Precio por mayor" y, con
// presentaciones, la del rollo o la caja: 150 m sueltos de un cable con
// "Rollo x 100 m a S/ 85" salen a S/ 0.85 el m). Si baja de la escala, vuelve
// al precio del producto. No toca las líneas con clave propia (presentación,
// pedido de mesa, cotización, medidas) ni las que tienen un precio escrito a mano.
// Módulo "Por mayor mezclando prendas" (modulos.mezclado): el "desde" del
// precio por mayor se cuenta con todas las unidades del carrito que tienen
// precio por mayor (colores, tallas y modelos distintos), no línea por línea.
function conPrecioPorMayor(lineas, opciones, modulos) {
  const sinClave = (l) => !l.clave && l.precioOriginal == null;
  const totalMezclado =
    modulos.mezclado && modulos.mayor
      ? lineas.filter((l) => sinClave(l) && opciones.get(l.id)?.mayor.length).reduce((s, l) => s + (Number(l.cantidad) || 0), 0)
      : null;
  return lineas.map((linea) => {
    if (!sinClave(linea)) return linea;
    const opcion = opciones.get(linea.id);
    if (!opcion) return linea;
    const normal = linea.precioNormal ?? linea.precio;
    const escalas = escalasDe(opcion, normal, modulos);
    let escala = escalaPara(escalas, linea.cantidad);
    if (totalMezclado != null) {
      const mezclada = escalaPara(
        escalas.filter((e) => e.origen === 'mayor'),
        totalMezclado
      );
      if (mezclada && (!escala || mezclada.precio < escala.precio)) escala = mezclada;
    }
    const precio = escala ? escala.precio : normal;
    if (precio === linea.precio && (escala?.origen || null) === (linea.origenPrecio || null)) return linea;
    return { ...linea, precio, precioNormal: escala ? normal : undefined, porMayor: !!escala, origenPrecio: escala?.origen };
  });
}

// Líneas de un pedido de mesa convertidas en carrito del POS. Cada línea
// es independiente (el mismo café puede ir con opciones distintas), por
// eso lleva su propia clave; "detalle" son las opciones elegidas.
function carritoDePedido(pedido) {
  return pedido.items.map((i) => ({
    id: i.producto_id,
    clave: `pedido-${i.id}`,
    nombre: i.nombre_producto,
    precio: i.precio_unitario,
    cantidad: i.cantidad,
    descuentoMonto: 0,
    detalle: i.opciones || null,
  }));
}

// Líneas de una orden de servicio (lubricentro) convertidas en carrito: con
// el precio con que se agregó cada cosa, su descuento (de un paquete) y su
// cantidad fija (clave "medida-...", como las de una cotización).
function carritoDeOrden(orden) {
  return (orden.items || []).map((i, idx) => ({
    id: i.producto_id,
    clave: `medida-ord-${orden.id}-${idx}`,
    nombre: i.nombre,
    precio: i.precio_unitario,
    cantidad: i.cantidad,
    descuentoMonto: i.descuento || 0,
    unidad_medida: i.unidad_medida,
    controla_stock: i.controla_stock,
  }));
}

// Pedido por encargo (pastelería) u orden de lavado (lavandería): lo que
// lleva, con el precio acordado. El detalle ("Terno, lana, azul" o
// "Chocolate, relleno de manjar") va con el nombre en la boleta y el ticket.
function carritoDeEncargo(encargo) {
  return (encargo.items || []).map((i, idx) => ({
    id: i.producto_id,
    clave: `medida-enc-${encargo.id}-${idx}`,
    nombre: i.nombre,
    detalle: i.detalle || null,
    precio: i.precio_unitario,
    cantidad: i.cantidad,
    descuentoMonto: 0,
    unidad_medida: i.unidad_medida,
    controla_stock: i.controla_stock,
  }));
}

// Placa y kilometraje de una orden, como los pide la venta.
function vehiculoDeOrden(orden) {
  return {
    ...VEHICULO_VACIO,
    placa: orden.placa,
    marca: orden.marca || '',
    modelo: orden.modelo || '',
    anio: orden.anio || '',
    km: orden.km != null ? String(orden.km) : '',
    proximo_km: orden.proximo_km != null ? String(orden.proximo_km) : '',
    proxima_fecha: orden.proxima_fecha || '',
    encontrado: { placa: orden.placa, marca: orden.marca, modelo: orden.modelo, anio: orden.anio },
  };
}

// Líneas de una cotización convertidas en carrito: van con el precio que
// se le ofreció al cliente y su cantidad fija (clave "medida-...").
function carritoDeCotizacion(cotizacion) {
  return cotizacion.items.map((i, idx) => ({
    id: i.producto_id,
    clave: `medida-cot-${cotizacion.id}-${idx}`,
    nombre: i.nombre,
    precio: i.precio_unitario,
    cantidad: i.cantidad,
    descuentoMonto: 0,
    detalle: i.detalle || null,
    unidad_medida: i.unidad_medida,
  }));
}

// El servidor rechazó la venta porque el precio de un producto ya no es el
// que tiene el carrito (lo cambiaron mientras esta pantalla estaba abierta).
const esPrecioCambiado = (e) => /^El precio de .* cambió/.test(e?.message || '');

// Plazos que se ofrecen al vender al crédito (días).
const PLAZOS_CREDITO = [7, 15, 30, 45, 60];
const METODOS_ADELANTO = METODOS_DE_ABONO;

// Opciones del selector "Ordenar por" encima de la grilla del POS.
const OPCIONES_ORDEN = [
  { valor: 'nombre', label: 'Nombre (A-Z)' },
  { valor: 'precio-asc', label: 'Precio: menor a mayor' },
  { valor: 'precio-desc', label: 'Precio: mayor a menor' },
];

export default function POS({
  usuario,
  nombreTienda = 'Mi Minimarket',
  direccion,
  telefono,
  ruc,
  identificadorNegocio,
  // Módulo "Venta por medidas": cantidad con decimales y calculadora de
  // pie tablar. Apagado, el punto de venta es el de siempre.
  medidas = false,
  // Módulo "Cotizaciones": botón para guardar el carrito como cotización.
  cotizaciones = false,
  // Módulo "Ventas al crédito": método de pago "Crédito".
  credito = false,
  // Cotización que se abrió desde su pantalla para venderla.
  cotizacionACargar = null,
  onCotizacionUsada,
  // Módulo "Tallas y colores": las tallas de un modelo van en una sola
  // tarjeta y se elige la talla al tocarla. Apagado, la grilla es la de siempre.
  variantes = false,
  // Módulo "Cambiar precio al vender": el precio de cada línea del carrito
  // se puede escribir, solo para esa venta. Apagado, el precio es fijo.
  precioEditable = false,
  // Módulo "Cambio de prenda": plazo de cambio que se imprime en el ticket.
  cambios = false,
  // Módulos "Presentaciones" (rollo, caja, ciento...) y "Precio por mayor".
  // Apagados, el punto de venta es el de siempre (ni se consultan).
  presentaciones = false,
  precioMayor = false,
  // Módulo "Ficha del medicamento" (farmacia): buscar por principio activo y
  // verlo bajo el nombre, con el aviso de receta. Apagado, ni se consulta.
  fichaMedicamento = false,
  // Módulo "Control de recetas" (farmacia): antes de cobrar medicamentos con
  // receta se pide confirmarla (y los datos, si es receta retenida).
  recetas = false,
  // Módulo "Alternativas" (farmacia): mismo principio activo, concentración
  // y forma, para un agotado o para cambiar una línea del carrito.
  alternativas = false,
  // Lubricentro / Repuestos: buscar por marca, n.° de parte o código alterno,
  // equivalentes cuando no hay stock, y búsqueda por vehículo compatible.
  fichaRepuesto = false,
  compatibilidad = false,
  // Módulo "3 precios de venta": en cada línea, P1 / P2 / P3 para elegir.
  tresPrecios = false,
  // Módulo "Venta en tabla" (Lubricentro): buscador con lista y la venta
  // como tabla en vez de tarjetas. Apagado, el punto de venta es el de siempre.
  ventaTabla = false,
  // Módulo "Impresión directa": al cobrar se imprime solo, sin preguntar el
  // formato (boleta y nota de venta en ticket, factura en A4).
  impresionDirecta = false,
  // Librería: buscar por autor, editorial o serie y filtrar por editorial.
  fichaLibro = false,
  // Repuestos: equivalentes elegidos por el dueño. Salen debajo de cada
  // resultado de la búsqueda (venta en tabla) y reemplazan a los equivalentes
  // por código cuando no hay stock.
  equivalentes = false,
  // Módulo "Vender algo que no está en inventario": entra al carrito como una
  // línea más y solo sale en el comprobante. Apagado, no se ve nada.
  fueraInventario = false,
  // Módulo "Venta sin conexión": sin internet la venta se guarda en el equipo
  // y se sube al volver la conexión (utils/sinConexion.js). Apagado, la venta
  // es la de siempre.
  sinConexion = false,
  // Módulo SIN_VUELTO: en efectivo no se pide "con cuánto paga" (se cobra el total exacto).
  sinVuelto = false,
  // Módulo "Descuento en la venta": descuento en % o en soles a un producto
  // del carrito o al total.
  descuentos = false,
  // Módulo "Elegir precio por mayor": la caja (o la unidad) por mayor sale
  // como opción aparte y se cobra desde la primera.
  mayorElegible = false,
  // Módulo "Por mayor mezclando prendas": el "desde" se cuenta con todo el carrito.
  mayorMezclado = false,
  // Módulo "Cargos rápidos": vaso, bolsa, servicio... como botones al cobrar,
  // con los primeros gratis por venta o agregados solos en un horario.
  cargosRapidos = false,
  // Módulo "Venta gratuita": obsequios a clientes o entregas a trabajadores
  // (transferencia gratuita a SUNAT). Apagado, no se ve nada.
  ventaGratuita = false,
  // Módulo "Dólares": la boleta o factura puede salir en US$.
  dolares = false,
  // Lubricentro: placa y kilometraje en la venta, paquetes y el cobro de
  // una orden de servicio (viene de Órdenes de servicio).
  vehiculos = false,
  paquetes = false,
  ordenACargar = null,
  onOrdenUsada,
  // Pastelería: pedido por encargo que se entrega (viene de Pedidos por
  // encargo). Se cobra el total menos lo ya adelantado.
  encargoACargar = null,
  onEncargoUsado,
  // Cambio de prenda en curso (viene de Devoluciones): lo que el cliente
  // devuelve; lo que se agregue al carrito es lo que se lleva.
  cambioEnCurso = null,
  onCambioTerminado,
  // Cafetería / Restaurante: pedido de una mesa que se está cobrando.
  pedidoACobrar = null,
  onCancelarCobroPedido,
  onPedidoCobrado,
  onVolverAMesas,
  // Cuenta separada (cada uno paga lo suyo): al terminar se vuelve a la mesa,
  // que sigue abierta con el resto.
  onVolverAPedido,
  textoVolverAMesas = 'Volver a mesas',
}) {
  const cobrandoPedido = !!pedidoACobrar;
  // Venta en tabla: no al cobrar el pedido de una mesa (ese carrito no se edita).
  const enTabla = ventaTabla && !cobrandoPedido;
  // Venta en tabla: qué resultado del buscador agrega el Enter.
  const [resaltado, setResaltado] = useState(0);
  // producto_id -> { precio_2, precio_3 } (solo con el módulo "3 precios de venta").
  const { mapa: preciosExtra } = usePreciosVenta(tresPrecios);
  // El buscador solo se enfoca solo en desktop -- en celular, hacerlo
  // abre el teclado apenas se entra a la pantalla y tapa la grilla de
  // productos antes de que el usuario haya tocado nada. Se calcula una
  // sola vez al montar (no reactivo a resize), que es lo esperado para
  // un autoFocus: decide el comportamiento inicial de la pantalla.
  const [autoFocoBuscador] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(min-width: 900px)').matches
  );
  const [productos, setProductos] = useState([]);
  // Cargos rápidos (módulo CARGOS_RAPIDOS): la configuración y los que el
  // vendedor quitó en esta venta (el automático no vuelve a entrar).
  const [cargos, setCargos] = useState([]);
  const cargosRef = useRef([]);
  const cargosQuitadosRef = useRef(new Set());
  const productosRef = useRef([]);
  useEffect(() => {
    productosRef.current = productos;
  }, [productos]);
  useEffect(() => {
    if (!cargosRapidos) return;
    api
      .cargosRapidos()
      .then((lista) => {
        cargosRef.current = lista || [];
        setCargos(lista || []);
      })
      .catch(() => {});
  }, [cargosRapidos]);
  // Productos que son cargos rápidos (vaso, bolsa...): solo ellos llevan "🎁 Regalo".
  const idsCargos = useMemo(() => new Set(cargos.map((c) => c.producto_id)), [cargos]);
  const productoPorId = useMemo(() => new Map(productos.map((p) => [p.id, p])), [productos]);
  const [imagenesFallidas, setImagenesFallidas] = useState(() => new Set());
  const [busqueda, setBusqueda] = useState('');
  const [ordenPrecio, setOrdenPrecio] = useState('nombre');
  // Categoría elegida para ver solo sus productos (null = todas).
  const [categoriaFiltro, setCategoriaFiltro] = useState(null);
  const buscadorRef = useRef(null);
  // Formulario "Vender algo que no está en inventario" abierto.
  const [fueraAbierto, setFueraAbierto] = useState(false);
  const [carrito, setCarritoCrudo] = useState(() =>
    pedidoACobrar
      ? carritoDePedido(pedidoACobrar)
      : cotizacionACargar
        ? carritoDeCotizacion(cotizacionACargar)
        : ordenACargar
          ? carritoDeOrden(ordenACargar)
          : encargoACargar
            ? carritoDeEncargo(encargoACargar)
            : []
  );
  // Presentaciones y precios por mayor de cada producto (Map producto_id ->
  // { presentaciones, mayor }). Solo se cargan con alguno de los dos módulos.
  const [opcionesVenta, setOpcionesVenta] = useState(() => new Map());
  const opcionesRef = useRef(opcionesVenta);
  const [productoConPresentaciones, setProductoConPresentaciones] = useState(null);
  // Todo cambio del carrito pasa por aquí: con "Precio por mayor" se ajusta
  // el precio de cada línea a su cantidad. Sin el módulo, es el de siempre.
  // Módulo "Descuento en la venta": descuento al total ({ tipo, valor }).
  // Se reparte entre las líneas cada vez que cambia el carrito.
  const [descTotal, setDescTotalCrudo] = useState(null);
  const descTotalRef = useRef(null);
  // Qué descuento se está editando: la clave de una línea o 'TOTAL'.
  const [editandoDescuento, setEditandoDescuento] = useState(null);
  const setCarrito = useCallback(
    (cambio) =>
      setCarritoCrudo((prev) => {
        const nuevo = typeof cambio === 'function' ? cambio(prev) : cambio;
        const conPrecios =
          precioMayor || presentaciones
            ? conPrecioPorMayor(nuevo, opcionesRef.current, { mayor: precioMayor, presentaciones, mezclado: mayorMezclado })
            : nuevo;
        // Cargos rápidos: el de madrugada se agrega solo y los gratis se descuentan.
        let conMayor = conPrecios;
        if (cargosRef.current.length) {
          if (conPrecios.length === 0) cargosQuitadosRef.current = new Set();
          conMayor = conAutomaticos(conPrecios, cargosRef.current, productosRef.current, ahoraLima().slice(11, 16), cargosQuitadosRef.current);
        }
        // Regalos: los que eligió el vendedor en la línea o los del cargo.
        conMayor = conGratis(conMayor, cargosRef.current);
        if (!descuentos) return conMayor;
        // Carrito vacío (venta cobrada o cancelada): se va el descuento al total.
        if (conMayor.length === 0) descTotalRef.current = null;
        return aplicarDescuentos(conMayor, descTotalRef.current);
      }),
    [precioMayor, presentaciones, descuentos, mayorMezclado]
  );
  const fijarDescuentoTotal = (desc) => {
    descTotalRef.current = desc;
    setDescTotalCrudo(desc);
    setCarrito((prev) => prev);
    setEditandoDescuento(null);
  };
  // Regalo (con "Cargos rápidos"): cuántas unidades de la línea van gratis,
  // de 0 a la cantidad. Lo elige el vendedor en cada venta.
  const fijarRegalo = (clave, n) => {
    setCarrito((prev) =>
      prev.map((i) => (claveDe(i) === clave ? { ...i, regaloElegido: Math.min(Math.max(0, n), i.cantidad) } : i))
    );
  };
  const fijarDescuentoLinea = (clave, desc) => {
    setCarrito((prev) => prev.map((i) => (claveDe(i) === clave ? { ...i, descPropio: desc } : i)));
    setEditandoDescuento(null);
  };
  // El descuento al total vale mientras alguna línea tenga su parte (al
  // vaciarse el carrito se olvida, ver setCarrito).
  const descTotalActivo = carrito.some((i) => i.descTotalParte > 0) ? descTotal : null;
  const recargarOpcionesVenta = useCallback(() => {
    if (!presentaciones && !precioMayor) return;
    api
      .opcionesVenta()
      .then((respuesta) => {
        const mapa = agruparOpciones(respuesta);
        opcionesRef.current = mapa;
        setOpcionesVenta(mapa);
      })
      .catch(() => {});
  }, [presentaciones, precioMayor]);
  useEffect(() => {
    recargarOpcionesVenta();
  }, [recargarOpcionesVenta]);
  // Código de barras propio de cada presentación (el six pack, la caja...).
  const presentacionPorCodigo = useMemo(
    () => (presentaciones ? indicePorCodigo(opcionesVenta) : new Map()),
    [presentaciones, opcionesVenta]
  );
  // Fichas de medicamentos (Map producto_id -> ficha), solo con el módulo.
  const [fichas, setFichas] = useState(() => new Map());
  useEffect(() => {
    if (!fichaMedicamento && !recetas && !alternativas) return;
    api
      .medicamentosFichas()
      .then((lista) => setFichas(mapaFichas(lista)))
      .catch(() => {});
  }, [fichaMedicamento, recetas, alternativas]);
  // Lubricentro: fichas de repuesto y compatibilidades (solo con sus módulos).
  const [repuestos, setRepuestos] = useState(() => new Map());
  // Equivalentes elegidos por el dueño: producto_id -> [ids].
  const [gruposEquivalentes] = useEquivalentes(equivalentes);
  const [compatibilidades, setCompatibilidades] = useState(() => new Map());
  useEffect(() => {
    if (fichaRepuesto) {
      api
        .repuestosFichas()
        .then((lista) => setRepuestos(mapaPorProducto(lista)))
        .catch(() => {});
    }
    if (compatibilidad) {
      api
        .compatibilidades()
        .then((lista) => setCompatibilidades(mapaCompatibilidades(lista)))
        .catch(() => {});
    }
  }, [fichaRepuesto, compatibilidad]);
  // clave de código alterno -> [producto_id], para el lector y el Enter.
  const porCodigoAlterno = useMemo(() => (fichaRepuesto ? indiceCodigos(repuestos) : new Map()), [fichaRepuesto, repuestos]);
  // Búsqueda por vehículo: { marca, modelo, anio } (null = sin filtro) y si la barra está abierta.
  const [vehiculoFiltro, setVehiculoFiltro] = useState(null);
  // Librería: producto_id -> ficha del libro, y la editorial elegida en el filtro ('' = todas).
  const [libros] = useFichasLibro(fichaLibro);
  const [editorialFiltro, setEditorialFiltro] = useState('');
  const editorialesLibro = useMemo(() => valoresDe(libros, 'editorial'), [libros]);
  const [barraVehiculo, setBarraVehiculo] = useState(false);
  const vehiculosConocidos = useMemo(() => (compatibilidad ? marcasYModelos(compatibilidades) : []), [compatibilidad, compatibilidades]);
  // Ventana de alternativas: { producto, motivo: 'SIN_STOCK' | 'CAMBIAR', linea?, tipo? }.
  // tipo 'REPUESTO': equivalentes por código (lubricentro); sin tipo, farmacia.
  const [alternativasAbiertas, setAlternativasAbiertas] = useState(null);
  // Datos de la receta de esta venta y si la ventana está abierta.
  const [recetaDatos, setRecetaDatos] = useState(RECETA_VACIA);
  const [pidiendoReceta, setPidiendoReceta] = useState(false);
  // Cotización que se está vendiendo (al cobrar queda como vendida).
  const [cotizacionEnVenta, setCotizacionEnVenta] = useState(() =>
    !pedidoACobrar && cotizacionACargar ? { id: cotizacionACargar.id, numero: cotizacionACargar.numero } : null
  );
  // Ventana "Guardar cotización" ({ nombre, validez, notas }) y la recién guardada.
  const [nuevaCotizacion, setNuevaCotizacion] = useState(null);
  const [guardandoCotizacion, setGuardandoCotizacion] = useState(false);
  const [cotizacionGuardada, setCotizacionGuardada] = useState(null);
  // Venta al crédito: adelanto de hoy (opcional), con qué lo paga y plazo.
  const [creditoAdelanto, setCreditoAdelanto] = useState('');
  const [creditoAdelantoMetodo, setCreditoAdelantoMetodo] = useState('EFECTIVO');
  const [creditoDias, setCreditoDias] = useState(30);
  const [deudaCliente, setDeudaCliente] = useState(null);
  const [carritoAbierto, setCarritoAbierto] = useState(false);
  const [metodoPago, setMetodoPago] = useState('EFECTIVO');
  // Venta gratuita: código del catálogo 07 (13 = obsequio, 16 = trabajadores).
  const [motivoGratuita, setMotivoGratuita] = useState(MOTIVOS_GRATUITA[0].codigo);
  const [montoRecibido, setMontoRecibido] = useState('');
  // Pago MIXTO = dos medios. El cajero elige el primero y escribe cuánto
  // se pagó por él; el resto se calcula solo y va por el segundo medio:
  // efectivo (como siempre) u otro distinto, p. ej. mitad Yape y mitad Plin.
  const [mixtoOtroMetodo, setMixtoOtroMetodo] = useState('YAPE');
  const [mixtoMontoOtro, setMixtoMontoOtro] = useState('');
  const [mixtoSegundoMetodo, setMixtoSegundoMetodo] = useState('EFECTIVO');
  const [cliente, setCliente] = useState(() =>
    !pedidoACobrar && cotizacionACargar?.cliente_id
      ? {
          id: cotizacionACargar.cliente_id,
          nombre_razon_social: cotizacionACargar.cliente_nombre,
          numero_documento: cotizacionACargar.cliente_documento,
        }
      : !pedidoACobrar && !cotizacionACargar && ordenACargar?.cliente_id
        ? {
            id: ordenACargar.cliente_id,
            nombre_razon_social: ordenACargar.cliente_nombre,
            numero_documento: ordenACargar.cliente_documento,
          }
        : !pedidoACobrar && !cotizacionACargar && !ordenACargar && encargoACargar?.cliente_id
          ? {
              id: encargoACargar.cliente_id,
              nombre_razon_social: encargoACargar.cliente_nombre,
              numero_documento: encargoACargar.cliente_documento,
            }
          : null
  );
  // Pastelería: el pedido por encargo que se está entregando y lo que el
  // cliente ya adelantó (no se vuelve a cobrar).
  const [encargoEnVenta, setEncargoEnVenta] = useState(() =>
    !pedidoACobrar && !cotizacionACargar && !ordenACargar && encargoACargar
      ? {
          id: encargoACargar.id,
          numero: encargoACargar.numero,
          cliente_nombre: encargoACargar.cliente_nombre,
          adelanto: Math.max(0, redondear2((encargoACargar.adelantado || 0) - (encargoACargar.devuelto || 0))),
        }
      : null
  );
  // Lubricentro: la orden que se está cobrando, y la placa y el kilometraje de la venta.
  const [ordenEnVenta, setOrdenEnVenta] = useState(() =>
    !pedidoACobrar && !cotizacionACargar && ordenACargar ? { id: ordenACargar.id, numero: ordenACargar.numero, placa: ordenACargar.placa } : null
  );
  const [vehiculoDatos, setVehiculoDatos] = useState(() =>
    !pedidoACobrar && !cotizacionACargar && ordenACargar ? vehiculoDeOrden(ordenACargar) : VEHICULO_VACIO
  );
  // Paquetes (se leen al abrir la ventana) y si la ventana está abierta.
  const [listaPaquetes, setListaPaquetes] = useState([]);
  // Sube con cada venta: el panel de la placa vuelve a empezar cerrado.
  const [ventasHechas, setVentasHechas] = useState(0);
  const [eligiendoPaquete, setEligiendoPaquete] = useState(false);
  const [mostrarBusquedaCliente, setMostrarBusquedaCliente] = useState(false);
  const [busquedaCliente, setBusquedaCliente] = useState('');
  const [resultadosCliente, setResultadosCliente] = useState([]);
  const [buscandoCliente, setBuscandoCliente] = useState(false);
  const [sinResultadosCliente, setSinResultadosCliente] = useState(false);
  const [tipoComprobante, setTipoComprobante] = useState('BOLETA');
  // Módulo "Dólares": moneda del comprobante y lo que se necesita para
  // venderlo en US$ ({ tc, tcCobro, fijos }), que se trae al elegir dólares.
  const [monedaVenta, setMonedaVenta] = useState('PEN');
  const [dolar, setDolar] = useState(null);
  // Caja en dólares: el cliente paga en efectivo en US$ (vuelto en US$ o S/).
  const [pagoEnDolares, setPagoEnDolares] = useState(false);
  const [recibidoUsd, setRecibidoUsd] = useState('');
  const [vueltoEn, setVueltoEn] = useState('USD');
  useEffect(() => {
    if (!dolares || monedaVenta !== 'USD' || dolar) return;
    let vigente = true;
    Promise.all([api.dolaresTipoCambio(hoyEnLima()), api.dolaresConfiguracion(), api.dolaresPrecios().catch(() => ({}))])
      .then(([tc, cfg, fijos]) => {
        if (!vigente) return;
        const margen = cfg.tc_cobro === 'PROPIO' ? Number(cfg.tc_cobro_margen) || 0 : 0;
        setDolar({
          tc: tc.venta,
          tcCobro: Math.round((tc.venta + margen) * 1000) / 1000,
          fijos: cfg.precio_fijo_usd ? fijos || {} : {},
          cajaDolares: !!cfg.caja_dolares,
        });
      })
      .catch((e) => {
        if (!vigente) return;
        setMonedaVenta('PEN');
        setMensaje({ tipo: 'error', texto: `No se puede vender en dólares ahora: ${e.message}` });
      });
    return () => {
      vigente = false;
    };
  }, [dolares, monedaVenta, dolar]);
  // Precio fijo en US$: en dólares, esa línea se cobra en soles al precio fijo
  // por el T.C. de cobro; al volver a soles, recupera su precio de siempre.
  const lineasEnCarrito = carrito.length;
  useEffect(() => {
    if (!dolares) return;
    setCarrito((prev) => {
      let cambio = false;
      const siguiente = prev.map((i) => {
        const fijo = monedaVenta === 'USD' && dolar && !i.presentacion && !esFueraInventario(i) ? dolar.fijos?.[i.id] : null;
        if (fijo != null) {
          const soles = solesDeFijo(fijo, dolar.tcCobro);
          if (Math.abs(i.precio - soles) < 0.001) return i;
          cambio = true;
          return { ...i, precio: soles, precioSinDolar: i.precioSinDolar ?? i.precio };
        }
        if (i.precioSinDolar != null) {
          cambio = true;
          const { precioSinDolar, ...resto } = i;
          return { ...resto, precio: precioSinDolar };
        }
        return i;
      });
      return cambio ? siguiente : prev;
    });
  }, [dolares, monedaVenta, dolar, lineasEnCarrito, setCarrito]);
  // Producto por pie tablar cuya calculadora está abierta (módulo Medidas).
  const [productoAMedir, setProductoAMedir] = useState(null);
  // Producto por kilos, litros o metros: se pregunta cuánto antes de agregarlo.
  const [productoAPesar, setProductoAPesar] = useState(null);
  // Modelo del que se está eligiendo la talla (módulo "Tallas y colores").
  const [modeloAElegir, setModeloAElegir] = useState(null);
  // Días que el cliente tiene para cambiar (módulo "Cambio de prenda").
  const [diasCambio, setDiasCambio] = useState(0);
  // Detracción del negocio (null = no la usa o aún no carga) y si esta
  // factura la lleva (el cajero puede excluir una venta que no está sujeta).
  const [detraccion, setDetraccion] = useState(null);
  const [conDetraccion, setConDetraccion] = useState(true);
  const [procesando, setProcesando] = useState(false);
  const [mensaje, setMensaje] = useState(null);
  // Aviso de stock sobre la grilla de productos (se ve también en celular,
  // donde el carrito está en otra pantalla). Se borra solo.
  const [avisoStock, setAvisoStock] = useState(null);
  const ultimaRecarga = useRef(0);
  const [ultimaVentaParaImprimir, setUltimaVentaParaImprimir] = useState(null);
  // Impresión directa: folio de la venta que falta imprimir sola (o null).
  const imprimirAlCobrar = useRef(null);
  const [mostrarModalVenta, setMostrarModalVenta] = useState(false);
  const [telefonoWhatsapp, setTelefonoWhatsapp] = useState('');
  // Venta sin conexión: el número del cliente quedó guardado con la venta.
  const [telefonoGuardado, setTelefonoGuardado] = useState(false);
  const [pdfVisible, setPdfVisible] = useState(null);
  const [pdfPaginas, setPdfPaginas] = useState([]);
  const [pdfCargando, setPdfCargando] = useState(false);
  const [pdfError, setPdfError] = useState(null);
  const pdfContenedorRef = useRef(null);

  // Se consulta una sola vez al entrar al POS si FacturaLibre está
  // configurado -- así, si el cajero elige Boleta/Factura sin token
  // configurado, se avisa ANTES de crear la venta, en vez de crearla
  // igual y descubrir la falla recién al intentar emitir el
  // comprobante (lo que antes dejaba la venta ya registrada y el
  // carrito vacío, con riesgo de duplicar la venta si se reintentaba).
  const [facturacionConfigurada, setFacturacionConfigurada] = useState(true);
  // Configuración del negocio: razón social, logo y color para el A4.
  const [cfgEmisor, setCfgEmisor] = useState(null);
  // Logo del negocio para el ticket. Se precarga: el ticket se imprime
  // apenas termina la venta y el logo tiene que estar listo para salir.
  const logoNegocio = urlLogo(cfgEmisor?.logo_path);
  useEffect(() => {
    if (logoNegocio) new Image().src = logoNegocio;
  }, [logoNegocio]);

  useEffect(() => {
    api
      .configuracionObtener()
      .then((cfg) => {
        // Emisión directa a SUNAT: no usa el token de FacturaLibre.
        const listo =
          cfg.facturacion_proveedor === 'SUNAT_DIRECTO' ||
          !!(cfg.facturalibre_token?.trim() && cfg.facturalibre_ruta?.trim());
        setFacturacionConfigurada(listo);
        // Sin facturación electrónica configurada, la Boleta no se puede
        // emitir: el POS empieza en Nota de venta (antes había que cambiarla
        // en cada venta). Con facturación, todo sigue igual (Boleta).
        if (!listo) setTipoComprobante((t) => (t === 'BOLETA' ? 'NINGUNO' : t));
        setCfgEmisor(cfg);
      })
      .catch(() => {
        // Si falla la consulta, se asume que sí está configurado --
        // no se quiere bloquear ventas por un problema de red al
        // cargar la pantalla; el chequeo real de todas formas ocurre
        // en procesarVenta antes de crear la venta.
        setFacturacionConfigurada(true);
      });
  }, []);

  // Solo los negocios con el módulo de detracción la tienen "lista"
  // (encendida y con su cuenta). Si la consulta falla, se sigue sin ella.
  useEffect(() => {
    api
      .detraccion()
      .then((d) => setDetraccion(d?.lista ? d : null))
      .catch(() => setDetraccion(null));
  }, []);

  // Plazo de cambio para el ticket: solo lo pide un negocio con ese módulo.
  useEffect(() => {
    if (!cambios) return;
    api
      .cambiosConfig()
      .then((c) => setDiasCambio(c?.dias || 0))
      .catch(() => {});
  }, [cambios]);

  const [nuevoTipoDocumento, setNuevoTipoDocumento] = useState('DNI');
  const [nuevoDocumento, setNuevoDocumento] = useState('');
  const [nuevoNombre, setNuevoNombre] = useState('');
  const [creandoCliente, setCreandoCliente] = useState(false);
  const [errorCliente, setErrorCliente] = useState('');
  const [consultandoDocumento, setConsultandoDocumento] = useState(false);
  const [nombreAutocompletado, setNombreAutocompletado] = useState(false);
  // Dirección del cliente nuevo: la que trae la consulta del documento
  // (sugerida) o la que escribe el cajero, que manda si la hay.
  const [direccionSugerida, setDireccionSugerida] = useState('');
  const [direccionEscrita, setDireccionEscrita] = useState(null);
  const nuevaDireccion = direccionEscrita ?? direccionSugerida;
  // --- Escáner de código de barras por cámara ---
  const [escanerAbierto, setEscanerAbierto] = useState(false);
  const [ultimoEscaneo, setUltimoEscaneo] = useState(null);

  useEffect(() => {
    api.productos().then(setProductos).catch((e) => setMensaje({ tipo: 'error', texto: e.message }));
  }, []);
  // Restaurante: a las 12:00 a. m. la carta del día de ayer deja de venderse.
  // Si la pantalla quedó abierta, se vuelve a leer la lista de productos.
  useAlCambiarDeDia(() => {
    api.productos().then(setProductos).catch(() => {});
  });
  // Stock al día sin recargar la página: cada 5 minutos (y al volver a esta
  // ventana) se vuelve a leer la lista en segundo plano. Solo cambia la lista
  // de productos; el carrito, la búsqueda y el cliente quedan como estaban.
  // Así una compra recibida en otro equipo se ve sin apretar F5.
  useEffect(() => {
    const refrescar = () => {
      if (document.visibilityState !== 'visible') return;
      const ahora = Date.now();
      // Cada 5 min y, al volver a la ventana, si pasaron 2 min: la lista
      // completa cuesta muchas lecturas en Turso (dic-2026). Lo urgente ya
      // se cubre solo: tras cada venta y al topar con "sin stock".
      if (ahora - ultimaRecarga.current < 120000) return;
      ultimaRecarga.current = ahora;
      api
        .productos()
        .then((lista) => Array.isArray(lista) && setProductos(lista))
        .catch(() => {});
    };
    const intervalo = setInterval(refrescar, 5 * 60000);
    const alVolver = () => document.visibilityState === 'visible' && refrescar();
    document.addEventListener('visibilitychange', alVolver);
    window.addEventListener('focus', refrescar);
    return () => {
      clearInterval(intervalo);
      document.removeEventListener('visibilitychange', alVolver);
      window.removeEventListener('focus', refrescar);
    };
  }, []);

  useEffect(() => {
    const texto = busquedaCliente.trim();
    if (texto.length < 2) {
      setResultadosCliente([]);
      return;
    }
    const timeout = setTimeout(() => {
      api
        .clientesBuscar(texto)
        .then(setResultadosCliente)
        .catch(() => {});
    }, DEBOUNCE_BUSQUEDA_VIVA_MS);
    return () => clearTimeout(timeout);
  }, [busquedaCliente]);

  const confirmarBusquedaCliente = useCallback(
    async (texto) => {
      const limpio0 = texto.trim();
      if (limpio0.length < 2) return;

      setBuscandoCliente(true);
      try {
        const resultados = await api.clientesBuscar(limpio0);
        setResultadosCliente(resultados);
        setSinResultadosCliente(resultados.length === 0);

        if (resultados.length === 0) {
          const soloDigitos = /^\d+$/.test(limpio0);
          let tipoSugerido = 'DNI';
          if (tipoComprobante === 'BOLETA') {
            tipoSugerido = soloDigitos && limpio0.length <= 8 ? 'DNI' : 'CE';
            setNuevoTipoDocumento(tipoSugerido);
          }
          const regla = REGLAS_DOCUMENTO[tipoComprobante === 'FACTURA' ? 'RUC' : tipoSugerido];
          let limpio = limpio0;
          if (regla.soloNumeros) limpio = limpio.replace(/\D/g, '');
          setNuevoDocumento(limpio.slice(0, regla.maxLength));
        }
      } catch {
        // silencioso
      } finally {
        setBuscandoCliente(false);
      }
    },
    [tipoComprobante]
  );

  useEffect(() => {
    setSinResultadosCliente(false);
  }, [busquedaCliente]);

  const manejarEnterBusquedaCliente = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      confirmarBusquedaCliente(busquedaCliente);
    }
  };

  const cambiarTipoComprobante = (tipo) => {
    // Sin boleta ni factura no hay comprobante en dólares.
    if (tipo === 'NINGUNO') setMonedaVenta('PEN');
    setTipoComprobante(tipo);
    setCliente(null);
    setMostrarBusquedaCliente(false);
    setBusquedaCliente('');
    setResultadosCliente([]);
    setSinResultadosCliente(false);
    setNuevoTipoDocumento('DNI');
    setNuevoDocumento('');
    setNuevoNombre('');
    setDireccionEscrita(null);
    setErrorCliente('');
  };

  const seleccionarCliente = (c) => {
    setCliente(c);
    setBusquedaCliente('');
    setResultadosCliente([]);
    setSinResultadosCliente(false);
    setNuevoDocumento('');
    setNuevoNombre('');
    setDireccionEscrita(null);
  };

  const quitarCliente = () => setCliente(null);

  const tipoDocumentoParaNuevo = tipoComprobante === 'FACTURA' ? 'RUC' : nuevoTipoDocumento;
  const reglaDocumento = REGLAS_DOCUMENTO[tipoDocumentoParaNuevo];

  // Autocompleta el nombre real y la dirección (RENIEC/SUNAT) apenas el
  // documento alcanza su largo completo. Nunca bloquea ni marca error si falla
  // -- api.documentoConsultar ya devuelve existe:null en cualquier
  // problema (sin token, timeout, tipo no soportado como CE/PASAPORTE),
  // y aquí simplemente no se autocompleta nada en ese caso.
  useEffect(() => {
    setNombreAutocompletado(false);
    setDireccionSugerida('');

    const documentoCompleto =
      (tipoDocumentoParaNuevo === 'DNI' || tipoDocumentoParaNuevo === 'RUC') &&
      nuevoDocumento.length === reglaDocumento.maxLength;

    if (!documentoCompleto) return;

    let cancelado = false;
    setConsultandoDocumento(true);

    api
      .documentoConsultar(tipoDocumentoParaNuevo, nuevoDocumento)
      .then((resultado) => {
        if (cancelado) return;
        if (resultado.existe === true && resultado.nombre) {
          setNuevoNombre(resultado.nombre);
          setNombreAutocompletado(true);
        }
        if (resultado.existe === true && resultado.direccion) setDireccionSugerida(resultado.direccion);
      })
      .catch(() => {
        // Silencioso a propósito -- ver nota arriba.
      })
      .finally(() => {
        if (!cancelado) setConsultandoDocumento(false);
      });

    return () => {
      cancelado = true;
    };
  }, [nuevoDocumento, tipoDocumentoParaNuevo, reglaDocumento.maxLength]);

  const manejarCambioDocumento = (valor) => {
    let limpio = valor;
    if (reglaDocumento.soloNumeros) limpio = limpio.replace(/\D/g, '');
    setNuevoDocumento(limpio.slice(0, reglaDocumento.maxLength));
  };

  const cambiarTipoDocumentoNuevo = (tipo) => {
    setNuevoTipoDocumento(tipo);
    const regla = REGLAS_DOCUMENTO[tipo];
    let limpio = nuevoDocumento;
    if (regla.soloNumeros) limpio = limpio.replace(/\D/g, '');
    setNuevoDocumento(limpio.slice(0, regla.maxLength));
  };

  const registrarClienteNuevo = async () => {
    setErrorCliente('');
    if (!nuevoDocumento.trim() || !nuevoNombre.trim()) {
      setErrorCliente('Completa documento y nombre.');
      return;
    }
    if (reglaDocumento.soloNumeros && nuevoDocumento.length !== reglaDocumento.maxLength) {
      setErrorCliente(`${reglaDocumento.label} debe tener exactamente ${reglaDocumento.maxLength} dígitos.`);
      return;
    }
    setCreandoCliente(true);
    try {
      const nuevo = await api.clienteCrear({
        tipo_documento: tipoDocumentoParaNuevo,
        numero_documento: nuevoDocumento.trim(),
        nombre_razon_social: nuevoNombre.trim(),
        direccion: nuevaDireccion.trim() || null,
      });
      seleccionarCliente(nuevo);
    } catch (e) {
      if (sinConexion && esSinConexion(e)) {
        // Sin internet: el cliente se crea al subir la venta.
        seleccionarCliente({
          id: null,
          pendiente: true,
          tipo_documento: tipoDocumentoParaNuevo,
          numero_documento: nuevoDocumento.trim(),
          nombre_razon_social: nuevoNombre.trim(),
          direccion: nuevaDireccion.trim() || null,
        });
      } else {
        setErrorCliente(e.message);
      }
    } finally {
      setCreandoCliente(false);
    }
  };

  // Categorías que tienen productos, por nombre. Salen de los mismos
  // productos ya cargados (no se pide nada más al servidor).
  // Lavandería: los servicios de respaldo de las prendas escritas en una
  // orden no se eligen aquí (entran solo con su orden). Otro negocio no los tiene.
  const productosVenta = useMemo(() => productos.filter((p) => !esRespaldoLavanderia(p)), [productos]);
  const categoriasPos = useMemo(() => {
    const porId = new Map();
    for (const p of productosVenta) {
      if (p.categoria_id != null && p.categoria_nombre && !porId.has(p.categoria_id)) {
        porId.set(p.categoria_id, p.categoria_nombre);
      }
    }
    return [...porId].map(([id, nombre]) => ({ id, nombre })).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  }, [productosVenta]);
  // Si la categoría elegida ya no tiene productos, se vuelve a "Todas".
  const categoriaActiva = categoriasPos.some((c) => c.id === categoriaFiltro) ? categoriaFiltro : null;

  const productosFiltrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    const deCategoria = categoriaActiva == null ? productosVenta : productosVenta.filter((p) => p.categoria_id === categoriaActiva);
    const plano = fichaMedicamento || fichaRepuesto || compatibilidad ? textoPlano(q) : '';
    // Lubricentro: con un vehículo elegido, solo lo que le sirve.
    const filtroVehiculo =
      compatibilidad && vehiculoFiltro?.marca
        ? {
            marca: textoPlano(vehiculoFiltro.marca.trim()),
            modelo: textoPlano(vehiculoFiltro.modelo.trim()),
            anio: Number(vehiculoFiltro.anio) || null,
          }
        : null;
    const paraVehiculo = filtroVehiculo
      ? deCategoria.filter((p) => (compatibilidades.get(p.id) || []).some((c) => compatibleCon(c, filtroVehiculo)))
      : deCategoria;
    // Librería: con una editorial elegida, solo sus libros.
    const paraEditorial =
      fichaLibro && editorialFiltro ? paraVehiculo.filter((p) => deEditorial(libros.get(p.id), editorialFiltro)) : paraVehiculo;
    const base = q
      ? paraEditorial.filter(
          (p) =>
            p.nombre.toLowerCase().includes(q) ||
            p.codigo.toLowerCase().includes(q) ||
            // Farmacia: también por principio activo o laboratorio.
            (fichaMedicamento && fichaCoincide(fichas.get(p.id), plano)) ||
            // Lubricentro: por marca, n.° de parte, código alterno o vehículo.
            (fichaRepuesto && fichaRepuestoCoincide(repuestos.get(p.id), plano)) ||
            (compatibilidad && compatibilidadCoincide(compatibilidades.get(p.id), plano)) ||
            // Lubricentro: por palabras ("trapecio aveo", "SAIL.") en nombre, código,
            // descripción (el vehículo), marca o n.° de parte.
            ((fichaRepuesto || compatibilidad) &&
              coincidenTodas(palabrasDeBusqueda(q), p.nombre, p.codigo, p.descripcion, fichaRepuesto && resumenRepuesto(repuestos.get(p.id)))) ||
            // Librería: por palabras ("vargas llosa", "harry potter 3") en título, código (ISBN), autor, editorial o serie.
            (fichaLibro && coincidenTodas(palabrasDeBusqueda(q), p.nombre, p.codigo, textoLibro(libros.get(p.id)))) ||
            // Presentaciones: "six pack cusqueña" o el código de barras del pack.
            (presentaciones &&
              opcionesVenta.get(p.id)?.presentaciones.length > 0 &&
              coincidenTodas(
                palabrasDeBusqueda(q),
                p.nombre,
                opcionesVenta.get(p.id).presentaciones.map((x) => `${x.nombre} ${x.codigo_barras || ''}`).join(' ')
              ))
        )
      : paraEditorial;

    // El orden por nombre ya viene del backend (ORDER BY p.nombre), así
    // que para esa opción no hace falta reordenar en el frontend -- solo
    // se reordena cuando el usuario elige un orden por precio.
    if (ordenPrecio === 'precio-asc') {
      return [...base].sort((a, b) => a.precio - b.precio);
    }
    if (ordenPrecio === 'precio-desc') {
      return [...base].sort((a, b) => b.precio - a.precio);
    }
    // Restaurante: los platos de la carta de hoy van primero.
    if (base.some((p) => p.carta_dia)) {
      return [...base].sort((a, b) => Number(!!b.carta_dia) - Number(!!a.carta_dia));
    }
    return base;
  }, [productosVenta, busqueda, ordenPrecio, categoriaActiva, fichaMedicamento, fichas, fichaRepuesto, repuestos, compatibilidad,
      compatibilidades, vehiculoFiltro, fichaLibro, libros, editorialFiltro, presentaciones, opcionesVenta]);

  // Tallas y colores: una tarjeta por modelo (con las tallas que pasaron el
  // buscador). Sin el módulo, una tarjeta por producto, como siempre.
  const tarjetas = useMemo(
    () => (variantes ? agruparPorModelo(productosFiltrados) : productosFiltrados),
    [variantes, productosFiltrados]
  );

  // Abre el selector con TODAS las tallas del modelo, no solo las buscadas.
  const elegirTallaDe = (grupo) => {
    if (cobrandoPedido) {
      setMensaje({
        tipo: 'error',
        texto: `Estás cobrando ${tituloPedido(pedidoACobrar)}. Para agregar algo, vuelve a la mesa y agrégalo al pedido.`,
      });
      return;
    }
    const completo = agruparPorModelo(productos).find((g) => g.esModelo && g.modelo_id === grupo.modelo_id) || grupo;
    if (completo.variantes.length === 1) agregarAlCarrito(completo.variantes[0]);
    else setModeloAElegir(completo);
  };

  const marcarImagenFallida = (id) => {
    setImagenesFallidas((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  };

  // Cuánto queda por vender de un producto: su stock menos lo que ya está
  // en el carrito (sin contar la línea `salvoClave`). Infinity si no
  // controla stock (servicios, platos) o si no está en la lista.
  const disponibleDe = (id, salvoClave) => {
    const producto = productos.find((p) => p.id === id);
    if (!producto || producto.controla_stock === false) return Infinity;
    const enCarrito = carrito.reduce((suma, i) => (i.id === id && claveDe(i) !== salvoClave ? suma + i.cantidad : suma), 0);
    return redondear3(producto.stock - enCarrito);
  };

  // Farmacia (módulo ALTERNATIVAS): equivalentes con lo que queda para vender.
  const alternativasPara = (id) => alternativasDe(id, fichas, productos, (p) => disponibleDe(p.id));
  // Sin stock (o ya todo en el carrito): si hay otro con el mismo principio
  // activo, concentración y forma, se ofrece en vez de solo avisar.
  // Lubricentro: equivalentes por código con lo que queda para vender.
  // Con el módulo "Equivalentes", los que eligió el dueño (no los por código).
  const equivalentesPara = (id) =>
    equivalentes
      ? equivalentesElegidos(id, gruposEquivalentes, productos, (p) => disponibleDe(p.id)).map((a) => ({ ...a, ficha: repuestos.get(a.producto.id) }))
      : fichaRepuesto
        ? equivalentesDe(id, repuestos, productos, (p) => disponibleDe(p.id))
        : [];
  const ofrecerAlternativas = (producto) => {
    const elegido = productos.find((p) => p.id === producto.id) || producto;
    if (alternativas && alternativasPara(producto.id).some((a) => a.conStock)) {
      setAvisoStock(null);
      setAlternativasAbiertas({ producto: elegido, motivo: 'SIN_STOCK' });
      return true;
    }
    if (fichaRepuesto && equivalentesPara(producto.id).some((a) => a.conStock)) {
      setAvisoStock(null);
      setAlternativasAbiertas({ producto: elegido, motivo: 'SIN_STOCK', tipo: 'REPUESTO' });
      return true;
    }
    return false;
  };
  // Paquetes: qué falta para poder venderlo (null si alcanza todo).
  const faltaParaPaquete = (paquete) => {
    for (const i of paquete.items) {
      const producto = productos.find((p) => p.id === i.producto_id);
      if (!producto || !i.activo) return `${i.nombre || 'Un producto'} ya no está a la venta.`;
      if (disponibleDe(i.producto_id) + 1e-6 < i.cantidad) return `No alcanza el stock de ${producto.nombre}.`;
    }
    return null;
  };
  const abrirPaquetes = () => {
    setEligiendoPaquete(true);
    api
      .paquetes()
      .then(setListaPaquetes)
      .catch((e) => {
        setEligiendoPaquete(false);
        setMensaje({ tipo: 'error', texto: e.message });
      });
  };
  // El paquete entra como sus productos, cada uno con su parte del descuento.
  const agregarPaquete = (paquete) => {
    setEligiendoPaquete(false);
    const falta = faltaParaPaquete(paquete);
    if (falta) {
      setAvisoStock({ texto: falta });
      return;
    }
    const grupo = `${paquete.id}-${Date.now()}`;
    const lineas = lineasDePaquete(paquete).map((l, idx) => {
      const producto = productos.find((p) => p.id === l.producto_id);
      return {
        ...producto,
        clave: `medida-paq-${grupo}-${idx}`,
        cantidad: l.cantidad,
        descuentoMonto: l.descuento,
        paquete: { grupo, nombre: paquete.nombre },
      };
    });
    setCarrito((prev) => [...prev, ...lineas]);
  };
  const quitarPaquete = (grupo) => setCarrito((prev) => prev.filter((i) => i.paquete?.grupo !== grupo));

  // Producto por código alterno o n.° de parte (lubricentro): solo si es uno solo.
  const porCodigoDeRepuesto = (texto) => {
    const ids = porCodigoAlterno.get(claveCodigo(texto)) || [];
    const encontrados = ids.map((id) => productos.find((p) => p.id === id)).filter(Boolean);
    return encontrados.length === 1 ? encontrados[0] : null;
  };

  // Texto de "no hay" o "solo quedan N" para un producto con stock.
  const textoSinStock = (id, nombre, disponible) => {
    const producto = productos.find((p) => p.id === id);
    if (!producto || producto.stock <= 0) return `"${nombre}" no tiene stock.`;
    const unidad = abreviaturaUnidad(producto.unidad_medida);
    return disponible <= 0
      ? `Solo hay ${etiquetaStock(producto)} de "${nombre}" y ya están en el carrito.`
      : `Solo quedan ${formatoCantidad(disponible)} ${unidad} de "${nombre}".`;
  };

  // Por si el stock se repuso desde otro equipo mientras esta pantalla
  // estaba abierta: al topar con "sin stock" se vuelve a leer la lista
  // (como mucho cada 5 s), y el siguiente toque ya usa el dato nuevo.
  const recargarProductos = () => {
    const ahora = Date.now();
    if (ahora - ultimaRecarga.current < 5000) return;
    ultimaRecarga.current = ahora;
    api
      .productos()
      .then(setProductos)
      .catch(() => {});
  };

  // Devuelve true si el producto entró al carrito (o se abrió su calculadora).
  // suelto: elegido "Por metro" en el selector de presentaciones.
  const agregarAlCarrito = (producto, { suelto = false } = {}) => {
    if (cobrandoPedido) {
      setMensaje({
        tipo: 'error',
        texto: `Estás cobrando ${tituloPedido(pedidoACobrar)}. Para agregar algo, vuelve a la mesa y agrégalo al pedido.`,
      });
      return false;
    }
    if (producto.agotado) {
      setMensaje({ tipo: 'error', texto: `"${producto.nombre}" se agotó.` });
      return false;
    }
    // Sin stock, o con todo lo que queda ya en el carrito: no entra (antes
    // entraba y recién al cobrar el servidor decía "stock insuficiente").
    // Con venta por medidas se puede llevar la fracción que queda (0.5 kg).
    const disponible = disponibleDe(producto.id);
    const esMadera = medidas && producto.unidad_medida === UNIDAD_PIE_TABLAR;
    const fraccionado = seVendeFraccionado(producto.unidad_medida);
    const cuanto = medidas ? Math.min(1, disponible) : 1;
    if (disponible <= 0 || (!esMadera && !fraccionado && disponible + 1e-6 < cuanto)) {
      if (ofrecerAlternativas(producto)) return false;
      setAvisoStock({ texto: textoSinStock(producto.id, producto.nombre, disponible) });
      recargarProductos();
      return false;
    }
    setAvisoStock(null);
    // Con presentaciones (rollo, caja...): primero se elige cómo se lleva.
    // Con "Elegir precio por mayor", también si solo tiene precio por mayor.
    const opcionDe = opcionesVenta.get(producto.id);
    if (
      !suelto &&
      ((presentaciones && opcionDe?.presentaciones.length) || (mayorElegible && precioMayor && opcionDe?.mayor.length))
    ) {
      setProductoConPresentaciones(producto);
      return true;
    }
    // Madera por pie tablar: se abre la calculadora de medidas.
    if (esMadera) {
      setProductoAMedir(producto);
      return true;
    }
    // Por kilos, litros o metros: se pregunta cuánto (antes entraba 1 kg
    // directo y había que corregirlo en el carrito).
    if (fraccionado) {
      setProductoAPesar(producto);
      return true;
    }
    setCarrito((prev) => {
      const existe = prev.find((i) => !i.clave && i.id === producto.id);
      if (existe) {
        return prev.map((i) => (i === existe ? { ...i, cantidad: redondear3(i.cantidad + cuanto) } : i));
      }
      return [...prev, { ...producto, cantidad: cuanto, descuentoMonto: 0 }];
    });
    return true;
  };

  // Cantidad elegida para un producto por kilos, litros o metros: se suma a
  // su línea si ya estaba en el carrito.
  const agregarFraccion = (cantidad) => {
    const producto = productoAPesar;
    setProductoAPesar(null);
    if (!producto) return;
    setCarrito((prev) => {
      const existe = prev.find((i) => !i.clave && i.id === producto.id);
      if (existe) {
        return prev.map((i) => (i === existe ? { ...i, cantidad: redondear3(i.cantidad + cantidad) } : i));
      }
      return [...prev, { ...producto, cantidad, descuentoMonto: 0 }];
    });
  };

  // Elegida una presentación: entra (o suma una más) en su propia línea.
  const agregarPresentacion = (presentacion, porMayor = false) => {
    const producto = productoConPresentaciones;
    setProductoConPresentaciones(null);
    if (!producto) return;
    agregarPresentacionDe(producto, presentacion, porMayor);
  };
  // Elegido "por unidad · por mayor": su propia línea (o una más).
  const agregarPorMayor = (escala) => {
    const producto = productoConPresentaciones;
    setProductoConPresentaciones(null);
    if (!producto) return;
    const clave = `mayor-${producto.id}-${escala.desde}`;
    const yaHay = carrito.find((i) => i.clave === clave)?.cantidad || 0;
    if (disponibleDe(producto.id, clave) + 1e-6 < yaHay + 1) {
      if (ofrecerAlternativas(producto)) return;
      setAvisoStock({ texto: textoSinStock(producto.id, producto.nombre, disponibleDe(producto.id)) });
      return;
    }
    setCarrito((prev) =>
      prev.some((i) => i.clave === clave)
        ? prev.map((i) => (i.clave === clave ? { ...i, cantidad: redondear3(i.cantidad + 1) } : i))
        : [...prev, lineaPorMayor(producto, escala)]
    );
  };
  // false si no alcanza el stock (no se agrega).
  const agregarPresentacionDe = (producto, presentacion, porMayor = false) => {
    const clave = `pres-${presentacion.id}${porMayor ? '-mayor' : ''}`;
    const yaHay = carrito.find((i) => i.clave === clave)?.cantidadPresentacion || 0;
    if (disponibleDe(producto.id, clave) + 1e-6 < presentacion.factor * (yaHay + 1)) {
      if (ofrecerAlternativas(producto)) return false;
      setAvisoStock({ texto: textoSinStock(producto.id, producto.nombre, disponibleDe(producto.id)) });
      recargarProductos();
      return false;
    }
    setCarrito((prev) => {
      const existe = prev.find((i) => i.clave === clave);
      if (existe) {
        return prev.map((i) =>
          i === existe
            ? { ...lineaDePresentacion(i, presentacion, existe.cantidadPresentacion + 1, porMayor), descuentoMonto: i.descuentoMonto }
            : i
        );
      }
      return [...prev, { ...lineaDePresentacion(producto, presentacion, 1, porMayor), descuentoMonto: 0 }];
    });
    return true;
  };
  // Escaneado o escrito el código de barras de una presentación (el del six
  // pack): entra directo esa presentación. null si el código no es de una.
  const agregarPorCodigoDePresentacion = (codigo) => {
    const hallado = presentacionPorCodigo.get(String(codigo).trim().toLowerCase());
    if (!hallado) return null;
    const producto = productos.find((p) => p.id === hallado.productoId);
    if (!producto) return null;
    return { agregado: agregarPresentacionDe(producto, hallado.presentacion), nombre: `${producto.nombre} (${hallado.presentacion.nombre})` };
  };

  // La calculadora devolvió pies y medidas: entra como línea propia (la
  // misma madera puede ir varias veces con medidas distintas).
  const agregarMedida = ({ cantidad, detalle }) => {
    const producto = productoAMedir;
    setProductoAMedir(null);
    if (!producto) return;
    setCarrito((prev) => [
      ...prev,
      {
        ...producto,
        clave: `medida-${Date.now()}-${prev.length}`,
        cantidad,
        descuentoMonto: 0,
        detalle,
      },
    ]);
  };

  // Venta en tabla: el panel de cobro (comprobante, cliente, pago) se abre
  // al lado solo al cobrar, como en el celular.
  const abrirCobroTabla = useCallback(() => {
    setMensaje(null);
    setCarritoAbierto(true);
  }, []);
  const cerrarCobroTabla = useCallback(() => setCarritoAbierto(false), []);

  // Venta en tabla: lo que se ve en la lista bajo el buscador.
  // Con "Equivalentes", al final de la lista van los equivalentes de lo
  // encontrado (una sola vez cada uno, y no los que ya salieron como resultado).
  const principalesTabla = enTabla && busqueda.trim() ? productosFiltrados.slice(0, 30) : null;
  const equivalenteDeTabla = new Map();
  const resultadosTabla = (() => {
    if (!principalesTabla || !equivalentes) return principalesTabla;
    const vistos = new Set(principalesTabla.map((p) => p.id));
    const extra = [];
    for (const p of principalesTabla) {
      for (const { producto: e } of equivalentesElegidos(p.id, gruposEquivalentes, productos, (x) => disponibleDe(x.id))) {
        if (vistos.has(e.id)) continue;
        vistos.add(e.id);
        extra.push(e);
        equivalenteDeTabla.set(e.id, p);
      }
    }
    return [...principalesTabla, ...extra];
  })();

  const elegirEnTabla = (producto) => {
    if (agregarAlCarrito(producto)) {
      setBusqueda('');
      setResaltado(0);
    }
    buscadorRef.current?.focus();
  };

  // Venta en tabla: ↑ ↓ eligen en la lista, Enter agrega (un código exacto,
  // como el de un lector de barras, gana) y Esc limpia el buscador.
  const manejarTeclaTabla = (e) => {
    if (!resultadosTabla) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const paso = e.key === 'ArrowDown' ? 1 : -1;
      setResaltado((i) => Math.min(Math.max(0, i + paso), Math.max(0, resultadosTabla.length - 1)));
    } else if (e.key === 'Escape') {
      setBusqueda('');
      setResaltado(0);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const texto = busqueda.trim();
      const exacto =
        productos.find((p) => p.codigo.toLowerCase() === texto.toLowerCase()) || (fichaRepuesto ? porCodigoDeRepuesto(texto) : null);
      if (!exacto && agregarPorCodigoDePresentacion(texto)) {
        setBusqueda('');
        return;
      }
      const elegido = exacto || resultadosTabla[Math.min(resaltado, resultadosTabla.length - 1)];
      if (elegido) elegirEnTabla(elegido);
    }
  };

  const manejarEnterBusquedaProducto = (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const texto = busqueda.trim();
    if (!texto) return;

    const porCodigoExacto =
      productos.find((p) => p.codigo.toLowerCase() === texto.toLowerCase()) || (fichaRepuesto ? porCodigoDeRepuesto(texto) : null);
    if (porCodigoExacto) {
      agregarAlCarrito(porCodigoExacto);
      setBusqueda('');
      return;
    }
    // El código de barras de un six pack o una caja (módulo Presentaciones).
    if (agregarPorCodigoDePresentacion(texto)) {
      setBusqueda('');
      return;
    }

    if (productosFiltrados.length === 1) {
      agregarAlCarrito(productosFiltrados[0]);
      setBusqueda('');
      return;
    }

    // Tallas y colores: lo escrito deja un solo modelo -> se elige su talla.
    if (variantes && tarjetas.length === 1 && tarjetas[0].esModelo) {
      elegirTallaDe(tarjetas[0]);
      setBusqueda('');
      return;
    }

    setMensaje({ tipo: 'error', texto: `No se encontró ningún producto con código o nombre "${texto}"` });
  };

  // Llamado por EscanerCodigoBarras cada vez que la cámara detecta un
  // código nuevo (ya filtrado de repeticiones por el propio escáner).
  // Reusa la misma búsqueda exacta por código que ya usa el buscador de
  // texto, para mantener un solo criterio de "qué cuenta como match".
  // El escáner se queda con la función que recibió al abrirse; por eso
  // esta delega en `alEscanear`, que siempre es la del último dibujado
  // (con el carrito y el stock al día).
  const alEscanear = useRef(null);
  useEffect(() => {
    // `avisar` recibe { tipo, texto }: la cámara lo muestra en su ventana; la
    // pistola, en el aviso del POS (solo los errores).
    alEscanear.current = (codigo, avisar = setUltimoEscaneo) => {
      const producto =
        productos.find((p) => p.codigo.toLowerCase() === codigo.toLowerCase()) || (fichaRepuesto ? porCodigoDeRepuesto(codigo) : null);
      const deCaja = producto ? null : agregarPorCodigoDePresentacion(codigo);
      if (deCaja) {
        avisar(
          deCaja.agregado ? { tipo: 'ok', texto: `${deCaja.nombre} agregado` } : { tipo: 'error', texto: `${deCaja.nombre}: sin stock, no se agregó` }
        );
      } else if (!producto) {
        avisar({ tipo: 'error', texto: `Código "${codigo}" no encontrado` });
      } else if (agregarAlCarrito(producto)) {
        avisar({ tipo: 'ok', texto: `${producto.nombre} agregado` });
      } else {
        avisar({ tipo: 'error', texto: `${producto.nombre}: sin stock, no se agregó` });
      }
    };
  });
  const manejarCodigoEscaneado = useCallback((codigo) => alEscanear.current?.(codigo), []);

  // Pistola de código de barras en cualquier parte del POS, sin tener que
  // hacer clic en el buscador: si el cursor quedó en una tarjeta, el carrito,
  // un botón u otro campo, el código se perdía. Se reconoce la ráfaga de la
  // pistola (letras muy seguidas + Enter) y se agrega igual que con la
  // cámara. En el buscador sigue su propio Enter (manejarEnterBusquedaProducto
  // o manejarTeclaTabla). Lo que escribe una persona no se toca.
  useEffect(() => {
    if (escanerAbierto) return undefined; // la cámara ya agrega lo que lee
    let codigo = '';
    let ultimaTecla = 0;
    let destino = null;
    let valorAntes = null;
    const esCampo = (el) =>
      !!el &&
      (el.tagName === 'TEXTAREA' ||
        el.isContentEditable ||
        (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'file', 'range', 'color'].includes(el.type)));
    // Devuelve el campo a como estaba antes de la ráfaga (un campo de React
    // necesita el evento "input" para enterarse).
    const restaurar = (el, valor) => {
      const ponerValor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
      if (!ponerValor) return;
      ponerValor.call(el, valor);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const alTeclear = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const ahora = performance.now();
      if (e.key.length === 1) {
        if (ahora - ultimaTecla > PAUSA_MAX_PISTOLA_MS) {
          codigo = '';
          destino = e.target;
          valorAntes = esCampo(e.target) ? e.target.value : null;
        }
        codigo += e.key;
        ultimaTecla = ahora;
        return;
      }
      if (e.key === 'Shift') return; // la pistola lo usa para las mayúsculas
      const leido = codigo.trim();
      codigo = '';
      if (e.key !== 'Enter') return;
      const esPistola = leido.length >= LARGO_MIN_PISTOLA && ahora - ultimaTecla <= PAUSA_MAX_PISTOLA_MS;
      if (!esPistola || e.target === buscadorRef.current) return;
      // El Enter de la pistola no debe apretar el botón que tenga el foco
      // (por ejemplo "Cobrar").
      e.preventDefault();
      e.stopPropagation();
      if (destino && valorAntes !== null && esCampo(destino) && destino.value !== valorAntes) restaurar(destino, valorAntes);
      alEscanear.current?.(leido, (r) => r.tipo === 'error' && setMensaje(r));
    };
    window.addEventListener('keydown', alTeclear, true);
    return () => window.removeEventListener('keydown', alTeclear, true);
  }, [escanerAbierto]);

  // El mensaje de "producto agregado / no encontrado" se borra solo tras
  // un par de segundos, para no acumular texto viejo mientras se sigue
  // escaneando.
  useEffect(() => {
    if (!ultimoEscaneo) return;
    const timeout = setTimeout(() => setUltimoEscaneo(null), DURACION_MENSAJE_ESCANEO_MS);
    return () => clearTimeout(timeout);
  }, [ultimoEscaneo]);

  // El aviso de stock también se borra solo.
  useEffect(() => {
    if (!avisoStock) return;
    const timeout = setTimeout(() => setAvisoStock(null), 4000);
    return () => clearTimeout(timeout);
  }, [avisoStock]);

  // − y +: de uno en uno. Con cantidades con decimales (0.5 kg) el − no
  // baja de lo que hay si quedaría en cero o menos.
  const cambiarCantidad = (clave, delta) => {
    // En presentación, − y + cambian cuántos rollos (o cajas) se lleva.
    const enPresentacion = carrito.find((i) => claveDe(i) === clave && i.presentacion);
    if (enPresentacion) {
      const n = enPresentacion.cantidadPresentacion + delta;
      if (n < 1) return;
      if (delta > 0 && disponibleDe(enPresentacion.id, clave) + 1e-6 < enPresentacion.presentacion.factor * n) {
        if (ofrecerAlternativas(enPresentacion)) return;
        setMensaje({ tipo: 'error', texto: textoSinStock(enPresentacion.id, enPresentacion.nombre, 0) });
        recargarProductos();
        return;
      }
      setCarrito((prev) =>
        prev.map((i) =>
          claveDe(i) === clave ? { ...lineaDePresentacion(i, i.presentacion, n, i.elegidoPorMayor), descuentoMonto: i.descuentoMonto } : i
        )
      );
      return;
    }
    // El + no pasa de lo que hay en stock.
    const linea = delta > 0 ? carrito.find((i) => claveDe(i) === clave) : null;
    if (linea) {
      const tope = disponibleDe(linea.id, clave);
      if (linea.cantidad + delta > tope + 1e-6) {
        if (ofrecerAlternativas(linea)) return;
        setMensaje({ tipo: 'error', texto: textoSinStock(linea.id, linea.nombre, 0) });
        recargarProductos();
        return;
      }
    }
    setCarrito((prev) =>
      prev.map((i) => {
        if (claveDe(i) !== clave) return i;
        const nueva = redondear3(i.cantidad + delta);
        return { ...i, cantidad: nueva > 0 ? nueva : Math.min(i.cantidad, 1) };
      })
    );
  };

  // Cantidad escrita a mano (módulo "Venta por medidas").
  const fijarCantidad = (clave, cantidad) => {
    // Lo escrito tampoco pasa del stock: la cantidad se queda como estaba.
    const linea = carrito.find((i) => claveDe(i) === clave);
    if (linea) {
      const tope = disponibleDe(linea.id, clave);
      if (cantidad > tope + 1e-6) {
        setMensaje({ tipo: 'error', texto: textoSinStock(linea.id, linea.nombre, tope) });
        recargarProductos();
        return;
      }
    }
    setCarrito((prev) => prev.map((i) => (claveDe(i) === clave ? { ...i, cantidad } : i)));
  };

  // Precio escrito a mano para esta venta (módulo "Cambiar precio al
  // vender"). Se recuerda el precio del producto para mostrarlo y poder
  // volver a él; al producto no se le cambia nada.
  const fijarPrecio = (clave, precio) => {
    setCarrito((prev) =>
      prev.map((i) => {
        if (claveDe(i) !== clave) return i;
        const original = i.precioOriginal ?? i.precio;
        return { ...i, precio, precioOriginal: precio === original ? undefined : original };
      })
    );
  };

  // Venta en tabla: descuento en soles de una línea (0 lo quita). No pasa
  // del importe de la línea; el servidor lo vuelve a revisar.
  const fijarDescuento = (clave, monto) => {
    setCarrito((prev) =>
      prev.map((i) =>
        claveDe(i) === clave ? { ...i, descuentoMonto: Math.min(Math.max(0, monto), subtotalLinea(i.precio, i.cantidad)) } : i
      )
    );
  };

  // Módulo "3 precios de venta": desde la tarjeta, agrega el producto y deja
  // su línea con el precio tocado (P1, P2 o P3).
  const agregarConPrecio = (producto, precio) => {
    if (agregarAlCarrito(producto)) fijarPrecio(producto.id, precio);
  };

  // Botones de cargos rápidos (los que tienen producto activo; el automático
  // también, por si se quiere agregar fuera de horario).
  const botonesCargos = useMemo(
    () =>
      cargos
        .map((cargo) => ({ cargo, producto: productos.find((p) => p.id === cargo.producto_id) }))
        .filter((c) => c.producto),
    [cargos, productos]
  );
  const quitarDelCarrito = (clave) =>
    setCarrito((prev) => {
      // Un cargo automático quitado a mano no vuelve en esta venta.
      const quitada = prev.find((i) => claveDe(i) === clave);
      if (quitada?.cargoAutomatico) cargosQuitadosRef.current.add(quitada.id);
      return prev.filter((i) => claveDe(i) !== clave);
    });

  // Alternativa elegida: si venía de una línea del carrito, la reemplaza con
  // la misma cantidad (hasta donde alcance el stock); si no, se agrega.
  const elegirAlternativa = (producto) => {
    const abiertas = alternativasAbiertas;
    setAlternativasAbiertas(null);
    if (!abiertas?.linea) {
      agregarAlCarrito(producto);
      return;
    }
    const linea = abiertas.linea;
    const sencillo =
      !seVendeFraccionado(producto.unidad_medida) && !(presentaciones && opcionesVenta.get(producto.id)?.presentaciones.length);
    if (!sencillo) {
      quitarDelCarrito(claveDe(linea));
      agregarAlCarrito(producto);
      return;
    }
    const enCarrito = carrito.filter((i) => i.id === producto.id).reduce((s, i) => s + i.cantidad, 0);
    const disponible = producto.controla_stock === false ? Infinity : producto.stock - enCarrito;
    const cantidad = Math.min(linea.cantidad, Math.floor(disponible));
    if (!(cantidad >= 1)) {
      setAvisoStock({ texto: textoSinStock(producto.id, producto.nombre, disponible) });
      return;
    }
    setCarrito((prev) => {
      const sinLinea = prev.filter((i) => claveDe(i) !== claveDe(linea));
      const existe = sinLinea.find((i) => !i.clave && i.id === producto.id);
      if (existe) return sinLinea.map((i) => (i === existe ? { ...i, cantidad: redondear3(i.cantidad + cantidad) } : i));
      return [...sinLinea, { ...producto, cantidad, descuentoMonto: 0 }];
    });
    if (cantidad < linea.cantidad) {
      setMensaje({ tipo: 'error', texto: `Solo había ${cantidad} de "${producto.nombre}": revisa la cantidad.` });
    }
  };

  // Módulo "Dólares": total en US$ del comprobante (el cobro sigue en soles).
  const totalUsd = useMemo(
    () =>
      monedaVenta === 'USD' && dolar
        ? totalEnDolares(
            carrito.map((i) => ({ id: i.id, precio: i.precio, cantidad: i.cantidad, descuentoMonto: i.descuentoMonto || 0, fuera: esFueraInventario(i) })),
            dolar
          )
        : 0,
    [carrito, monedaVenta, dolar]
  );

  // Cada línea se redondea al céntimo (igual que el servidor): con
  // cantidades enteras da lo mismo que antes; con decimales evita totales
  // como 144.9855.
  const total = useMemo(
    () => redondear2(carrito.reduce((sum, i) => sum + subtotalLinea(i.precio, i.cantidad) - (i.descuentoMonto || 0), 0)),
    [carrito]
  );
  // Descuentos de la venta (sin contar los de paquetes, que ya vienen en su precio).
  const descuentoVenta = useMemo(
    () => redondear2(carrito.reduce((sum, i) => sum + (i.paquete ? 0 : i.descuentoMonto || 0), 0)),
    [carrito]
  );
  // Lo que queda para el descuento al total (ya restados los de cada producto).
  const subtotalSinDescuentoTotal = useMemo(
    () =>
      redondear2(
        carrito.reduce(
          (sum, i) =>
            i.paquete ? sum : sum + subtotalLinea(i.precio, i.cantidad) - (i.descuentoMonto || 0) + (i.descTotalParte || 0),
          0
        )
      ),
    [carrito]
  );

  // Factura sujeta a detracción: negocio con el módulo listo y total mayor
  // al mínimo. La boleta nunca la lleva.
  const detraccionAplicable = !!detraccion && tipoComprobante === 'FACTURA' && total > detraccion.minimo;
  const montoDetraccion = detraccionAplicable ? redondear2((total * detraccion.porcentaje) / 100) : 0;

  // Cambio de prenda: lo devuelto va a favor del cliente y solo se cobra (o
  // se devuelve) la diferencia. Sin cambio en curso, se cobra el total.
  const enCambio = !!cambioEnCurso && !cobrandoPedido;
  const aFavor = enCambio ? cambioEnCurso.valor : 0;
  // Entrega de un pedido por encargo: se cobra el total menos el adelanto.
  const adelantoEncargo = encargoEnVenta && !enCambio ? encargoEnVenta.adelanto : 0;
  const totalMenorQueAdelanto = adelantoEncargo > 0 && total + 0.005 < adelantoEncargo;
  const aCobrar = enCambio
    ? redondear2(Math.max(0, total - aFavor))
    : adelantoEncargo > 0
      ? redondear2(Math.max(0, total - adelantoEncargo))
      : total;
  const aDevolver = enCambio ? redondear2(Math.max(0, aFavor - total)) : 0;

  // "Vender algo que no está en inventario": solo en una venta normal (no al
  // cobrar una mesa, un cambio, una cotización, una orden ni un encargo).
  const puedeVenderFuera =
    fueraInventario && !cobrandoPedido && !enCambio && !cotizacionEnVenta && !ordenEnVenta && !encargoEnVenta;

  const esMixto = metodoPago === 'MIXTO';
  const esCredito = metodoPago === 'CREDITO';
  // Venta gratuita (módulo): una venta normal o el cobro de una mesa, sin
  // descuentos ni cosas de afuera, en soles y con boleta o factura (es lo que
  // se declara a SUNAT). Un delivery no (el servidor también lo revisa).
  const puedeVentaGratuita =
    ventaGratuita && !enCambio && !cotizacionEnVenta && !ordenEnVenta && !encargoEnVenta && pedidoACobrar?.tipo !== 'DELIVERY';
  const esGratuita = puedeVentaGratuita && metodoPago === 'GRATUITA';
  // Si la venta deja de poder ser gratuita (se cargó una mesa, un cambio...),
  // vuelve a Efectivo para no mandar un método que no existe.
  useEffect(() => {
    if (metodoPago === 'GRATUITA' && !puedeVentaGratuita) setMetodoPago('EFECTIVO');
  }, [metodoPago, puedeVentaGratuita]);
  const problemaGratuita = !esGratuita
    ? null
    : tipoComprobante === 'NINGUNO'
      ? 'La venta gratuita sale con boleta o factura: elige una arriba.'
      : monedaVenta === 'USD'
        ? 'La venta gratuita va en soles.'
        : carrito.some(esFueraInventario)
          ? 'Quita lo que no está en inventario: la venta gratuita solo lleva productos del inventario.'
          : carrito.some((i) => i.descuentoMonto > 0)
            ? 'Quita los descuentos: en la venta gratuita se declara el precio normal de cada producto.'
            : null;
  const adelantoNum = redondear2(parseFloat(String(creditoAdelanto).replace(',', '.')) || 0);
  // Encargo al crédito: lo que ya adelantó en el pedido también cuenta.
  const adelantoValido = adelantoNum >= 0 && redondear2(adelantoNum + adelantoEncargo) < total;
  const quedaDebiendo = redondear2(Math.max(0, total - adelantoEncargo - adelantoNum));

  // Cuánto debe ya ese cliente, para verlo antes de darle otro crédito.
  const clienteIdCredito = esCredito ? cliente?.id : null;
  useEffect(() => {
    if (!clienteIdCredito) return;
    api
      .creditoDeudaCliente(clienteIdCredito)
      .then(setDeudaCliente)
      .catch(() => setDeudaCliente(null));
  }, [clienteIdCredito]);
  const deudaActual = esCredito && cliente && deudaCliente?.cliente_id === cliente.id ? deudaCliente : null;
  const mixtoOtro = redondear2(parseFloat(mixtoMontoOtro) || 0);
  // La parte del segundo medio (se llama "efectivo" porque antes siempre lo era).
  const mixtoEfectivo = redondear2(Math.max(0, total - mixtoOtro));
  // Sin vuelto: el efectivo del pago mixto se toma exacto.
  const recibidoNum = sinVuelto ? mixtoEfectivo : parseFloat(montoRecibido) || 0;
  const segundoEsEfectivo = mixtoSegundoMetodo === 'EFECTIVO';
  const mixtoConEfectivo = esMixto && segundoEsEfectivo;

  const cambio = useMemo(() => {
    const recibido = parseFloat(montoRecibido) || 0;
    if (metodoPago === 'EFECTIVO') return Math.max(0, recibido - aCobrar);
    if (metodoPago === 'MIXTO' && segundoEsEfectivo) return redondear2(Math.max(0, recibido - mixtoEfectivo));
    return 0;
  }, [montoRecibido, aCobrar, metodoPago, mixtoEfectivo, segundoEsEfectivo]);

  // Estado del pago mixto: null = listo para cobrar; si no, un texto
  // que explica qué falta (solo se muestra como error cuando ya hay
  // algo escrito, para no regañar antes de tiempo).
  const estadoMixto = (() => {
    if (!esMixto) return { listo: true, error: null };
    const nombreOtro = nombreMetodo(mixtoOtroMetodo);
    if (mixtoOtro <= 0) return { listo: false, error: null };
    if (mixtoOtro >= total) {
      return { listo: false, error: `El monto por ${nombreOtro} debe ser menor al total. Si pagó todo por ${nombreOtro}, usa ese botón.` };
    }
    if (mixtoSegundoMetodo === mixtoOtroMetodo) {
      return { listo: false, error: 'Elige dos medios distintos.' };
    }
    // Sin efectivo (p. ej. Yape + Plin) no hay efectivo que recibir ni vuelto.
    if (!segundoEsEfectivo) return { listo: true, error: null };
    if (montoRecibido === '' && !sinVuelto) return { listo: false, error: null };
    if (recibidoNum + 0.005 < mixtoEfectivo) {
      return { listo: false, error: `Faltan S/ ${(mixtoEfectivo - recibidoNum).toFixed(2)} en efectivo para completar el pago.` };
    }
    return { listo: true, error: null };
  })();

  // Al crédito siempre hace falta saber quién debe, aunque sea nota simple.
  // Boleta de menos de S/ 700: SUNAT no exige identificar al comprador; sin
  // cliente sale a nombre de "CLIENTES VARIOS" (sin documento). Desde S/ 700
  // hace falta su DNI.
  const LIMITE_BOLETA_SIN_DNI = 700;
  const boletaSinClientePermitida = tipoComprobante === 'BOLETA' && !esCredito && total < LIMITE_BOLETA_SIN_DNI;
  const clienteEsObligatorio =
    (tipoComprobante === 'BOLETA' && !boletaSinClientePermitida) || tipoComprobante === 'FACTURA' || esCredito;
  const clienteEsOpcionalVisible = tipoComprobante === 'NINGUNO' && !esCredito;

  // Módulo "Dólares" con caja en dólares: pago en efectivo en US$.
  const puedePagarEnDolares = monedaVenta === 'USD' && !!dolar?.cajaDolares && metodoPago === 'EFECTIVO' && !esCredito && !enCambio;
  const conPagoDolares = puedePagarEnDolares && pagoEnDolares;
  // Comprobante en dólares (con el T.C. ya traído): los montos se muestran en US$.
  const enDolares = monedaVenta === 'USD' && !!dolar && tipoComprobante !== 'NINGUNO' && !enCambio;
  const recibidoUsdNum = parseFloat(recibidoUsd) || 0;
  const vueltoUsd = Math.round((recibidoUsdNum - totalUsd) * 100) / 100;

  const puedeCobrar =
    carrito.length > 0 &&
    !procesando &&
    (!clienteEsObligatorio || cliente) &&
    (conPagoDolares
      ? recibidoUsdNum > 0 && vueltoUsd >= -0.005
      : metodoPago !== 'EFECTIVO' || sinVuelto || ((enCambio || adelantoEncargo > 0) && aCobrar === 0) || parseFloat(montoRecibido) >= aCobrar) &&
    !totalMenorQueAdelanto &&
    !problemaGratuita &&
    (!encargoEnVenta || !esMixto) &&
    (!esCredito || adelantoValido) &&
    estadoMixto.listo;

  // Guarda lo que hay en el carrito como cotización (no toca stock ni caja).
  const guardarCotizacion = async () => {
    setGuardandoCotizacion(true);
    setMensaje(null);
    try {
      const guardada = await api.cotizacionCrear({
        cliente_id: cliente?.id || null,
        cliente_nombre: cliente ? null : nuevaCotizacion.nombre.trim() || null,
        validez_dias: nuevaCotizacion.validez,
        notas: nuevaCotizacion.notas.trim() || null,
        items: carrito.map((i) => ({ id: i.id, cantidad: i.cantidad, precio: i.precio, detalle: i.detalle || null })),
      });
      setNuevaCotizacion(null);
      setCotizacionGuardada(guardada);
      setCarrito([]);
      setCliente(null);
      setMostrarBusquedaCliente(false);
      setBusquedaCliente('');
      setCarritoAbierto(false);
    } catch (e) {
      setNuevaCotizacion(null);
      setMensaje({ tipo: 'error', texto: e.message });
      if (esPrecioCambiado(e)) api.productos().then(setProductos).catch(() => {});
    } finally {
      setGuardandoCotizacion(false);
    }
  };

  // Deja de vender la cotización cargada (sigue pendiente en su pantalla).
  const quitarCotizacion = () => {
    setCotizacionEnVenta(null);
    setCarrito([]);
    setCliente(null);
    onCotizacionUsada?.();
  };

  // Medicamentos del carrito que piden receta (una vez por producto).
  const medicamentosConReceta = useMemo(() => {
    if (!recetas) return [];
    const vistos = new Map();
    for (const i of carrito) {
      const condicion = fichas.get(i.id)?.condicion_venta;
      if (condicion && condicion !== 'SIN_RECETA' && !vistos.has(i.id)) vistos.set(i.id, { id: i.id, nombre: i.nombre, condicion });
    }
    return [...vistos.values()];
  }, [recetas, carrito, fichas]);

  // "Cobrar": si lleva medicamentos con receta, primero la ventana de receta.
  const intentarCobrar = () => {
    if (medicamentosConReceta.length > 0) {
      setPidiendoReceta(true);
      return;
    }
    procesarVenta(null);
  };

  // Módulo "Venta sin conexión": guarda la venta en este equipo para subirla
  // al volver el internet. Devuelve lo mismo que POST /ventas (con un folio
  // provisional) para que el resto del cobro siga igual.
  const guardarVentaSinConexion = async (cuerpo, clienteVenta) => {
    const caja = await copiaSinConexion('/cajas/abierta');
    if (!caja) {
      throw new Error('Sin internet: no hay una caja abierta en este equipo. Ábrela en Caja (también se puede sin internet) y vuelve a cobrar.');
    }
    const folio = folioProvisional();
    const emite = tipoComprobante !== 'NINGUNO';
    const datos = {
      venta: cuerpo,
      comprobante: emite
        ? {
            tipo: tipoComprobante,
            cliente_documento: clienteVenta?.numero_documento || null,
            cliente_nombre: clienteVenta?.nombre_razon_social || null,
            ...(detraccionAplicable ? { detraccion: conDetraccion } : {}),
          }
        : null,
      cliente_nuevo: clienteVenta?.pendiente
        ? {
            tipo_documento: clienteVenta.tipo_documento,
            numero_documento: clienteVenta.numero_documento,
            nombre_razon_social: clienteVenta.nombre_razon_social,
            direccion: clienteVenta.direccion || null,
          }
        : null,
    };
    await encolar(
      'VENTA',
      datos,
      {
        folio_provisional: folio,
        total,
        comprobante: emite ? (tipoComprobante === 'FACTURA' ? 'Factura' : 'Boleta') : null,
        cliente: clienteVenta?.nombre_razon_social || null,
        fecha: ahoraLima(),
      },
      cuerpo.uuid_local
    );
    // Lo vendido baja del stock y la caja que se ven en este equipo.
    await descontarStockGuardado(cuerpo.productos);
    const efectivo =
      cuerpo.metodo_pago === 'EFECTIVO'
        ? cuerpo.total
        : cuerpo.metodo_pago === 'MIXTO' && (cuerpo.pago_efectivo_metodo || 'EFECTIVO') === 'EFECTIVO'
          ? cuerpo.pago_efectivo || 0
          : 0;
    await sumarVentaGuardada(total, efectivo);
    programarSincronizacion(3000);
    return { venta_id: null, folio, provisional: true, uuid: cuerpo.uuid_local };
  };

  const procesarVenta = async (receta) => {
    // Lubricentro: la placa y el kilometraje se revisan antes de cobrar.
    const placaVenta = vehiculos ? vehiculoParaEnviar(vehiculoDatos) : null;
    if (placaVenta?.error) {
      setMensaje({ tipo: 'error', texto: placaVenta.error });
      return;
    }
    if (tipoComprobante !== 'NINGUNO' && !facturacionConfigurada) {
      setMensaje({
        tipo: 'error',
        texto: 'Este negocio todavía no tiene activada la facturación electrónica, así que no puede emitir Boleta ni Factura. Cambia a "Nota simple" para continuar con esta venta.',
      });
      return; // no se crea la venta -- el carrito queda intacto
    }
    if (monedaVenta === 'USD' && !dolar) {
      setMensaje({ tipo: 'error', texto: 'Espera a que cargue el tipo de cambio para vender en dólares.' });
      return;
    }
    setProcesando(true);
    setMensaje(null);
    try {
      // Módulo "Venta sin conexión": solo una venta normal se puede guardar
      // sin internet (no al crédito, ni una cotización, un cambio, una mesa,
      // un encargo o una orden: esas necesitan datos al día del servidor).
      const sePuedeSinConexion =
        sinConexion && !esCredito && !esGratuita && !cotizacionEnVenta && !enCambio && !cobrandoPedido && !encargoEnVenta && !ordenEnVenta &&
        // En dólares necesita el tipo de cambio del servidor: no se guarda sin internet.
        monedaVenta !== 'USD';
      // Cliente registrado sin internet: si ya hay conexión, se crea ahora.
      let clienteVenta = cliente;
      if (sinConexion && clienteVenta?.pendiente) {
        try {
          clienteVenta = await api.clienteCrear({
            tipo_documento: clienteVenta.tipo_documento,
            numero_documento: clienteVenta.numero_documento,
            nombre_razon_social: clienteVenta.nombre_razon_social,
            direccion: clienteVenta.direccion || null,
          });
          setCliente(clienteVenta);
        } catch (e) {
          if (!esSinConexion(e)) throw e;
        }
      }
      const cuerpoVenta = {
        // Una línea con parte de regalo va partida: lo cobrado y lo regalado.
        productos: partirRegalos(
          carrito.filter((i) => !esFueraInventario(i)).map((i) => ({
            id: i.id,
            nombre: i.nombre,
            precio: i.precio,
            cantidad: i.cantidad,
            descuentoMonto: i.descuentoMonto || 0,
            detalle: i.detalle || null,
            // Vendido en rollo, caja...: el servidor revisa su precio y su cantidad.
            ...(i.presentacion ? { presentacion_id: i.presentacion.id } : {}),
            ...(i.descPropio?.gratis > 0 && !esGratuita ? { regalo: Math.min(i.descPropio.gratis, i.cantidad) } : {}),
          }))
        ),
        total,
        // Al crédito el servidor ignora el método: el pago queda pendiente.
        // En una venta gratuita no se paga nada (el servidor la guarda en 0).
        metodo_pago: esCredito || esGratuita ? 'EFECTIVO' : metodoPago,
        ...(esGratuita ? { gratuita: motivoGratuita } : {}),
        credito: esCredito ? { adelanto: adelantoNum, adelanto_metodo: creditoAdelantoMetodo, dias: creditoDias } : null,
        cotizacion_id: cotizacionEnVenta?.id || null,
        // Cambio de prenda: lo que el cliente devuelve de su venta anterior.
        ...(enCambio
          ? {
              cambio_prenda: {
                venta_id: cambioEnCurso.venta_id,
                productos: cambioEnCurso.items.map((i) => ({ detalle_id: i.detalle_id, cantidad: i.cantidad, con_falla: !!i.con_falla })),
                motivo: cambioEnCurso.motivo || null,
                emitir_nota_credito: !!cambioEnCurso.emitir_nota_credito,
              },
            }
          : {}),
        monto_recibido: conPagoDolares
          ? aCobrar
          : metodoPago === 'EFECTIVO'
            ? sinVuelto
              ? aCobrar
              : parseFloat(montoRecibido) || aCobrar
            : mixtoConEfectivo
              ? recibidoNum
              : null,
        cambio: conPagoDolares ? 0 : metodoPago === 'EFECTIVO' || mixtoConEfectivo ? cambio : null,
        // Pagado en efectivo en dólares: el servidor lo pasa a la caja en dólares.
        ...(conPagoDolares ? { pago_dolares: { recibido: recibidoUsdNum, vuelto_en: vueltoEn } } : {}),
        usuario_id: usuario.id,
        cliente_id: clienteVenta?.id || null,
        pago_efectivo: esMixto ? mixtoEfectivo : null,
        pago_otro: esMixto ? mixtoOtro : null,
        pago_otro_metodo: esMixto ? mixtoOtroMetodo : null,
        pago_efectivo_metodo: esMixto ? mixtoSegundoMetodo : null,
        pedido_id: pedidoACobrar?.id || null,
        ...(pedidoACobrar?.parcial ? { pedido_items: pedidoACobrar.parcial } : {}),
        ...(receta ? { receta } : {}),
        // Solo con placa o al cobrar una orden: si no, la venta va como siempre.
        ...(placaVenta?.vehiculo ? { vehiculo: placaVenta.vehiculo } : {}),
        ...(ordenEnVenta ? { orden_servicio_id: ordenEnVenta.id } : {}),
        ...(encargoEnVenta ? { encargo_id: encargoEnVenta.id } : {}),
        // Lo que no está en inventario: solo si hay (si no, la venta va como siempre).
        ...(carrito.some(esFueraInventario) ? { fuera_inventario: fueraParaEnviar(carrito) } : {}),
        // Módulo "Dólares": boleta o factura en US$ (el cobro sigue en soles).
        ...(monedaVenta === 'USD' ? { moneda: 'USD' } : {}),
        // Código de la venta: si se corta la respuesta y se guarda para subirla
        // después, el servidor reconoce que ya había entrado.
        ...(sePuedeSinConexion ? { uuid_local: nuevoCodigo() } : {}),
      };
      let resultado;
      try {
        resultado = await api.ventaCrear(cuerpoVenta);
      } catch (e) {
        if (!(sinConexion && esSinConexion(e))) throw e;
        if (!sePuedeSinConexion) {
          throw new Error(
            'Sin internet solo se cobra una venta normal (no al crédito, ni cotizaciones, cambios, mesas, encargos u órdenes). Espera que vuelva la conexión.',
            { cause: e }
          );
        }
        resultado = await guardarVentaSinConexion(cuerpoVenta, clienteVenta);
      }
      // La receta era de esta venta: la siguiente empieza en blanco.
      setRecetaDatos(RECETA_VACIA);

      // La venta ya quedó registrada: se muestra de inmediato para seguir
      // con el siguiente cliente. La boleta o factura se emite en segundo
      // plano (SUNAT puede tardar unos segundos) y, cuando llega, se agrega
      // a esta venta para poder imprimirla.
      // Guardada sin internet: la boleta o factura se emite al subirla.
      const emiteComprobante = tipoComprobante !== 'NINGUNO' && !resultado.provisional;
      if (emiteComprobante) {
        const folio = resultado.folio;
        const paraEstaVenta = (cambios) => (actual) => (actual?.venta.folio === folio ? { ...actual, ...cambios } : actual);
        api
          .comprobanteEmitir({
            venta_id: resultado.venta_id,
            tipo: tipoComprobante,
            cliente_documento: cliente?.numero_documento || null,
            cliente_nombre: cliente?.nombre_razon_social || null,
            // Solo se manda cuando la factura podía llevar detracción: el
            // cajero la dejó marcada o la excluyó para esta venta.
            ...(detraccionAplicable ? { detraccion: conDetraccion } : {}),
          })
          .then((comprobante) => setUltimaVentaParaImprimir(paraEstaVenta({ comprobante, comprobantePendiente: false })))
          .catch((e) => {
            setUltimaVentaParaImprimir(paraEstaVenta({ comprobantePendiente: false, errorComprobante: e.message }));
            setMensaje({ tipo: 'error', texto: `Venta ${folio} registrada, pero falló el comprobante: ${e.message}` });
          });
      }

      const datosVenta = {
        venta: {
          folio: resultado.folio,
          // Venta gratuita: el cliente no paga (los precios son el valor referencial).
          total: esGratuita ? 0 : total,
          ...(esGratuita ? { gratuita: motivoGratuita } : {}),
          // Comprobante en dólares: el total en US$ y el T.C. (el total de arriba es en soles).
          ...(enDolares ? { dolares: { total: totalUsd, tc: dolar.tc } } : {}),
          montoRecibido: conPagoDolares
            ? null
            : metodoPago === 'EFECTIVO'
              ? sinVuelto
                ? aCobrar
                : parseFloat(montoRecibido) || aCobrar
              : mixtoConEfectivo
                ? recibidoNum
                : null,
          cambio: conPagoDolares ? null : metodoPago === 'EFECTIVO' || mixtoConEfectivo ? cambio : null,
          // Pagado en dólares: lo recibido y el vuelto (en US$ o en soles) para el ticket.
          ...(conPagoDolares
            ? {
                pagoDolares: {
                  recibido: recibidoUsdNum,
                  vuelto: Math.max(0, vueltoUsd),
                  vueltoEn,
                  vueltoSoles: Math.round(Math.max(0, vueltoUsd) * dolar.tcCobro * 100) / 100,
                },
              }
            : {}),
          metodoPago,
          // Cambio de prenda: lo devuelto, lo que valía y la diferencia.
          cambioPrenda: enCambio
            ? {
                folioOriginal: cambioEnCurso.folio,
                items: cambioEnCurso.items,
                valor: aFavor,
                aCobrar,
                aDevolver,
                folioDevolucion: resultado.cambio_prenda?.folio_devolucion || null,
                notaCredito: resultado.cambio_prenda?.nota_credito || null,
              }
            : null,
          // Pedido por encargo con adelanto: el ticket muestra lo ya
          // adelantado y el saldo (así lo guarda el servidor).
          ...(adelantoEncargo > 0 && !esCredito
            ? {
                metodoPago: 'MIXTO',
                pagoOtro: adelantoEncargo,
                pagoOtroMetodo: 'ADELANTO',
                pagoSegundo: aCobrar,
                pagoSegundoMetodo: metodoPago,
                encargo: { numero: encargoEnVenta.numero, adelanto: adelantoEncargo, saldo: aCobrar },
              }
            : {
                pagoOtro: esMixto ? mixtoOtro : null,
                pagoOtroMetodo: esMixto ? mixtoOtroMetodo : null,
                pagoSegundo: esMixto ? mixtoEfectivo : null,
                pagoSegundoMetodo: esMixto ? mixtoSegundoMetodo : null,
              }),
          credito: esCredito
            ? {
                adelanto: adelantoNum,
                adelantoMetodo: creditoAdelantoMetodo,
                adelantoPedido: adelantoEncargo,
                saldo: quedaDebiendo,
                dias: creditoDias,
              }
            : null,
        },
        items: carrito.map((i) => ({
          nombre: i.detalle ? `${i.nombre} (${i.detalle})` : i.nombre,
          cantidad: i.cantidad,
          precio: i.precio,
          // Lo de afuera va al final del comprobante (para los montos en US$).
          ...(esFueraInventario(i) ? { fuera: true } : {}),
          // Solo las líneas con descuento (p. ej. de un paquete) lo muestran.
          ...(i.descuentoMonto > 0 ? { descuento: i.descuentoMonto, motivoDescuento: i.paquete ? `Desc. ${i.paquete.nombre}` : i.descPropio?.gratis ? `${i.descPropio.gratis} de regalo` : i.descPropio ? `Desc. ${textoDescuento(i.descPropio)}` : null } : {}),
          // Venta en tabla: código interno y precio sin IGV (de lo cobrado) en el ticket y la hoja.
          ...(ventaTabla
            ? {
                codigo: (esFueraInventario(i) ? i.codigo : productoPorId.get(i.id)?.codigo) || '',
                sinIgv: precioSinIgv(
                  i.cantidad > 0 ? (i.precio * i.cantidad - (i.descuentoMonto || 0)) / i.cantidad : i.precio,
                  productoPorId.get(i.id)?.afectacion_igv
                ),
                unidad: etiquetaUnidad(productoPorId.get(i.id)?.unidad_medida || i.unidad_medida),
              }
            : {}),
        })),
        // Lubricentro: garantía de cada repuesto que la tiene (una vez por producto).
        garantias: fichaRepuesto
          ? [...new Map(carrito.filter((i) => repuestos.get(i.id)?.garantia_dias > 0).map((i) => [i.id, i])).values()].map((i) => ({
              nombre: i.nombre,
              texto: textoGarantia(repuestos.get(i.id).garantia_dias),
            }))
          : [],
        // Lubricentro: placa, kilometraje y próximo servicio para el ticket.
        vehiculo: placaVenta?.vehiculo || null,
        comprobante: null,
        // true mientras la boleta/factura se está emitiendo en segundo plano.
        comprobantePendiente: emiteComprobante,
        tipoComprobante,
        errorComprobante: null,
        // Venta guardada sin internet: el ticket dice que es provisional.
        provisional: resultado.provisional ? { uuid: resultado.uuid, tipo: tipoComprobante } : null,
        cliente,
        deMesa: cobrandoPedido,
        // Cuenta separada: la mesa sigue abierta con el resto.
        pedidoParcial: cobrandoPedido && pedidoACobrar?.parcial ? pedidoACobrar.id : null,
      };

      // El cambio quedó hecho: la pantalla vuelve a ser una venta normal.
      if (enCambio) onCambioTerminado?.();

      // El pedido quedó cobrado y su mesa libre.
      if (cobrandoPedido) onPedidoCobrado?.();

      // Impresión directa: esta venta se imprime sola apenas esté lista.
      // Con hoja A5 ("Venta en tabla") nunca: ahí siempre se pregunta el formato.
      imprimirAlCobrar.current = impresionDirecta && !ventaTabla ? resultado.folio : null;
      setUltimaVentaParaImprimir(datosVenta);
      setMostrarModalVenta(true);
      setCarritoAbierto(false);

      setCarrito([]);
      setMontoRecibido('');
      // Un pago mixto es excepcional: la siguiente venta vuelve a Efectivo
      // para que nadie cobre en mixto por accidente.
      setMixtoMontoOtro('');
      setMixtoSegundoMetodo('EFECTIVO');
      // Lo mismo con el crédito.
      setMetodoPago((actual) => (actual === 'MIXTO' || actual === 'CREDITO' || actual === 'GRATUITA' ? 'EFECTIVO' : actual));
      setCreditoAdelanto('');
      setCreditoAdelantoMetodo('EFECTIVO');
      setCreditoDias(30);
      if (cotizacionEnVenta) {
        setCotizacionEnVenta(null);
        onCotizacionUsada?.();
      }
      // La orden quedó cobrada; la placa era de esta venta.
      if (ordenEnVenta) {
        setOrdenEnVenta(null);
        onOrdenUsada?.();
      }
      // El pedido quedó entregado.
      if (encargoEnVenta) {
        setEncargoEnVenta(null);
        onEncargoUsado?.();
      }
      setVehiculoDatos(VEHICULO_VACIO);
      setVentasHechas((n) => n + 1);
      setCliente(null);
      setMostrarBusquedaCliente(false);
      setBusquedaCliente('');
      setTipoComprobante(facturacionConfigurada ? 'BOLETA' : 'NINGUNO');
      // La siguiente venta vuelve a soles (el dólar se elige venta por venta).
      setMonedaVenta('PEN');
      setPagoEnDolares(false);
      setRecibidoUsd('');
      setConDetraccion(true);
      setTelefonoWhatsapp('');
      setTelefonoGuardado(false);
      // La lista recién leída cuenta como la última recarga (no se repite al toque).
      ultimaRecarga.current = Date.now();
      // Solo se releen los productos vendidos (stock nuevo), no todo el
      // catálogo: cada fila leída cuenta en Turso. Si algo falla, o la venta
      // era especial (cambio, pedido, orden, encargo, cotización), la lista
      // completa como siempre.
      const vendidos = [...new Set(carrito.filter((i) => !esFueraInventario(i)).map((i) => i.id))].filter(
        (id) => Number.isInteger(id) && id > 0
      );
      const ventaSimple = !enCambio && !cobrandoPedido && !ordenEnVenta && !encargoEnVenta && !cotizacionEnVenta;
      if (ventaSimple && vendidos.length > 0 && vendidos.length <= 300) {
        api
          .productosActualizados(vendidos)
          .then((nuevos) => {
            if (!Array.isArray(nuevos)) throw new Error('respuesta inesperada');
            const porId = new Map(nuevos.map((p) => [p.id, p]));
            setProductos((lista) => lista.map((p) => porId.get(p.id) || p));
          })
          .catch(() => api.productos().then(setProductos).catch(() => {}));
      } else {
        api.productos().then(setProductos);
      }
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
      // El servidor cobra el precio actual del producto: si cambió mientras
      // esta pantalla estaba abierta, se vuelve a leer la lista para que al
      // agregarlo de nuevo entre con el precio nuevo.
      if (esPrecioCambiado(e)) api.productos().then(setProductos).catch(() => {});
      // Una presentación o un precio por mayor que cambiaron: se releen también.
      if (esPrecioCambiado(e) || /presentaci[oó]n/i.test(e?.message || '')) recargarOpcionesVenta();
    } finally {
      setProcesando(false);
    }
  };

  const placeholderBusqueda =
    tipoComprobante === 'FACTURA'
      ? 'RUC o razón social... (Enter si no aparece)'
      : 'Documento o nombre... (Enter si no aparece)';

  // Las boletas se imprimen SIEMPRE con nuestro propio ticket (Recibo,
  // formato angosto pensado para impresora térmica) — FacturaLibre solo
  // entrega un formato genérico A4, no apto para ticket. La factura se
  // puede imprimir de las dos formas: en ticket de 80 mm (el mismo Recibo)
  // o en A4 (el PDF real de FacturaLibre); se elige con dos botones.
  // Emisión directa: el A4 es nuestro diseño (utils/facturaA4.js), armado
  // con el documento que se envió a SUNAT; solo si SUNAT lo aceptó. Ahí la
  // boleta también se puede imprimir en ticket o en A4, igual que la factura.
  // Venta en tabla: la nota de venta también sale en hoja A4 / A5.
  const notaConA4 =
    ventaTabla &&
    !!ultimaVentaParaImprimir &&
    ultimaVentaParaImprimir.tipoComprobante === 'NINGUNO' &&
    !ultimaVentaParaImprimir.comprobante &&
    !ultimaVentaParaImprimir.comprobantePendiente;
  const facturaConA4 = (() => {
    if (notaConA4) return true;
    const comp = ultimaVentaParaImprimir?.comprobante;
    if (!comp?.comprobante_id) return false;
    if (comp.tipo === 'FACTURA') return !!comp.enlace_pdf || comp.estado === 'ACEPTADO';
    return (
      comp.tipo === 'BOLETA' && !comp.enlace_pdf && comp.estado === 'ACEPTADO' && cfgEmisor?.facturacion_proveedor === 'SUNAT_DIRECTO'
    );
  })();
  const nombreUltimoComprobante = notaConA4
    ? 'nota de venta'
    : ultimaVentaParaImprimir?.comprobante?.tipo === 'FACTURA'
      ? 'factura'
      : 'boleta';

  // Nota de venta en hoja A4 / A5 (Venta en tabla): con lo mismo del ticket.
  const imprimirNotaA4 = (papel = 'A4') => {
    const v = ultimaVentaParaImprimir;
    const datos = datosA4DeNotaVenta(
      {
        ...v,
        venta: { ...v.venta, pagoTexto: textoPago(pagoParaImprimir(v.venta)) || null },
        fecha: new Date().toLocaleString('es-PE'),
        // Formato clásico: quién hizo la venta.
        ...(comprobanteClasico() ? { vendedor: usuario.nombre } : {}),
      },
      {
        nombreComercial: nombreTienda,
        razonSocial: cfgEmisor?.razon_social,
        ruc: cfgEmisor?.ruc || ruc,
        direccion: cfgEmisor?.direccion || direccion,
        telefono: cfgEmisor?.telefono || telefono,
        email: cfgEmisor?.email,
        logo: urlLogo(cfgEmisor?.logo_path),
        color: cfgEmisor?.color_acento,
      }
    );
    imprimirComprobanteA4(datos, { papel });
  };

  // papel: 'A4' o 'A5' (media hoja, módulo "Venta en tabla").
  const imprimirA4Propio = async (comp, papel = 'A4') => {
    try {
      const documento = await api.comprobanteDocumento(comp.comprobante_id);
      const datos = await datosA4DeDocumento(documento, {
        hash: comp.hash,
        pago: textoPago(pagoParaImprimir(ultimaVentaParaImprimir?.venta)) || null,
        telefono: cfgEmisor?.telefono || telefono,
        email: cfgEmisor?.email,
        logo: urlLogo(cfgEmisor?.logo_path),
        color: cfgEmisor?.color_acento,
        // Venta en tabla: código interno y precio sin IGV en la factura A4.
        ...(ventaTabla ? { columnasRepuesto: true, codigos: await codigosDeVenta(ultimaVentaParaImprimir?.venta?.folio) } : {}),
        ...(await datosClasicos(ultimaVentaParaImprimir?.venta?.folio)),
      });
      imprimirComprobanteA4(datos, { papel });
    } catch (e) {
      setMensaje({ tipo: 'error', texto: `No se pudo preparar la hoja A4: ${e.message}` });
    }
  };

  // formato: 'A4' abre el PDF de la factura (o nuestro A4); cualquier otro, el ticket.
  const imprimirComprobante = (formato) => {
    const comp = ultimaVentaParaImprimir?.comprobante;
    if ((formato === 'A4' || formato === 'A5') && notaConA4) {
      imprimirNotaA4(formato);
    } else if (formato === 'A4' && facturaConA4 && comp.enlace_pdf) {
      setPdfVisible(api.comprobantePdfUrl(comp.comprobante_id));
    } else if (formato === 'A4' && facturaConA4) {
      imprimirA4Propio(comp);
    } else if (formato === 'A5' && facturaConA4 && !comp.enlace_pdf) {
      imprimirA4Propio(comp, 'A5');
    } else {
      imprimirTicket();
    }
  };

  // Módulo "Impresión directa": la venta recién cobrada se imprime sola,
  // sin preguntar el formato. Nota de venta: ticket enseguida. Boleta:
  // ticket apenas llega su número de SUNAT (lleva el QR). Factura: hoja A4 si
  // SUNAT ya la aceptó; si no, ticket. Si el comprobante falló no se imprime
  // nada (ya sale el aviso del error). Una sola vez por venta. Si el negocio
  // imprime también en hoja A5 ("Venta en tabla"), no aplica: siempre pregunta.
  useEffect(() => {
    const v = ultimaVentaParaImprimir;
    if (!v || imprimirAlCobrar.current !== v.venta.folio || v.comprobantePendiente) return;
    imprimirAlCobrar.current = null;
    if (v.errorComprobante) return;
    const esFactura = (v.comprobante?.tipo || v.tipoComprobante) === 'FACTURA';
    // Un momento para que el ticket (y su logo) quede dibujado.
    setTimeout(() => imprimirComprobante(esFactura && facturaConA4 ? 'A4' : 'TICKET'), 300);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ultimaVentaParaImprimir]);

  // Renderiza cada página del PDF como imagen dentro del modal — igual
  // que en Comprobantes.jsx. No depende del visor nativo del navegador,
  // así que funciona igual en Android, iPhone y desktop.
  const renderizarPdf = async (url) => {
    setPdfCargando(true);
    setPdfError(null);
    setPdfPaginas([]);
    try {
      const documento = await pdfjsLib.getDocument({ url }).promise;
      const anchoContenedor = pdfContenedorRef.current?.clientWidth || 380;
      const paginasRenderizadas = [];

      for (let numPagina = 1; numPagina <= documento.numPages; numPagina++) {
        const pagina = await documento.getPage(numPagina);
        const viewportBase = pagina.getViewport({ scale: 1 });
        const escala = (anchoContenedor / viewportBase.width) * 2;
        const viewport = pagina.getViewport({ scale: escala });

        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const contexto = canvas.getContext('2d');
        await pagina.render({ canvasContext: contexto, viewport }).promise;

        paginasRenderizadas.push(canvas.toDataURL('image/png'));
      }

      setPdfPaginas(paginasRenderizadas);
    } catch (e) {
      console.error('Error renderizando PDF:', e);
      setPdfError('No se pudo cargar la vista previa del comprobante.');
    } finally {
      setPdfCargando(false);
    }
  };

  useEffect(() => {
    if (pdfVisible) {
      renderizarPdf(pdfVisible);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfVisible]);

  const cerrarPdf = () => {
    setPdfVisible(null);
    setPdfPaginas([]);
    setPdfError(null);
  };

  // Imprime solo las páginas renderizadas — no abre pestaña ni ventana
  // nueva. Requiere la misma regla @media print que ya tiene
  // Comprobantes.css (ver nota más abajo sobre POS.css).
  const imprimirPdfEmbebido = () => {
    window.print();
  };

  // Manda el comprobante (o un resumen, si es nota simple) por WhatsApp.
  // Usa SIEMPRE comp.enlace_pdf (el link público real de FacturaLibre) —
  // nunca api.comprobantePdfUrl(), que lleva el token de sesión en la
  // URL y no debe salir de la app.
  const enviarPorWhatsapp = () => {
    if (!ultimaVentaParaImprimir) return;
    const numero = telefonoWhatsapp.replace(/\D/g, '');
    if (numero.length < 9) {
      setMensaje({ tipo: 'error', texto: 'Ingresa un número de WhatsApp válido (9 dígitos).' });
      return;
    }
    const numeroConPais = numero.length === 9 ? `51${numero}` : numero;

    const comp = ultimaVentaParaImprimir.comprobante;
    const enUsd = ultimaVentaParaImprimir.venta.dolares;
    // "S/ 12.00" o "US$ 3.45": la moneda del comprobante.
    const total = enUsd ? enUsd.total.toFixed(2) : ultimaVentaParaImprimir.venta.total.toFixed(2);
    const mon = enUsd ? 'US$' : 'S/';

    let texto;
    if (comp?.tipo === 'FACTURA' && comp?.comprobante_id && identificadorNegocio) {
      // Factura: nuestra página pública en formato ticket (80 mm), como la
      // boleta, y debajo el A4 oficial de FacturaLibre si existe.
      const numeroDoc = `${comp.serie}-${String(comp.numero).padStart(6, '0')}`;
      const urlPublica = enlaceComprobantePublico(identificadorNegocio, comp.comprobante_id, comp.clave_publica);
      const lineaA4 = comp.enlace_pdf ? `\n\nVersión A4 (PDF): ${comp.enlace_pdf}` : '';
      texto = `Hola! Aquí tienes tu factura ${numeroDoc} por ${mon} ${total}.\n\nPuedes verla aquí: ${urlPublica}${lineaA4}\n\n¡Gracias por tu compra!`;
    } else if (comp?.tipo === 'FACTURA' && comp?.enlace_pdf) {
      // Sin página pública disponible: el A4 oficial real de FacturaLibre.
      const numeroDoc = `${comp.serie}-${String(comp.numero).padStart(6, '0')}`;
      texto = `Hola! Aquí tienes tu factura ${numeroDoc} por ${mon} ${total}.\n\nPuedes verla aquí: ${comp.enlace_pdf}\n\n¡Gracias por tu compra!`;
    } else if (comp?.tipo === 'BOLETA' && comp?.comprobante_id && identificadorNegocio) {
      // Boleta: nuestra propia página pública, en formato ticket (no el
      // A4 genérico de FacturaLibre) — mismo QR real, otro formato.
      const numeroDoc = `${comp.serie}-${String(comp.numero).padStart(6, '0')}`;
      const urlPublica = enlaceComprobantePublico(identificadorNegocio, comp.comprobante_id, comp.clave_publica);
      texto = `Hola! Aquí tienes tu boleta ${numeroDoc} por ${mon} ${total}.\n\nPuedes verla aquí: ${urlPublica}\n\n¡Gracias por tu compra!`;
    } else {
      texto = `Hola! Gracias por tu compra. Total: ${mon} ${total} — Venta ${ultimaVentaParaImprimir.venta.folio}.`;
    }

    window.open(`https://wa.me/${numeroConPais}?text=${encodeURIComponent(texto)}`, '_blank');
  };

  // Venta guardada sin internet: el número queda con la venta para enviarle
  // su boleta o factura cuando se emita (desde el aviso "Venta sin conexión").
  const guardarWhatsappProvisional = async () => {
    const uuid = ultimaVentaParaImprimir?.provisional?.uuid;
    const numero = telefonoWhatsapp.replace(/\D/g, '');
    if (!uuid) return;
    if (numero.length < 9) {
      setMensaje({ tipo: 'error', texto: 'Ingresa un número de WhatsApp válido (9 dígitos).' });
      return;
    }
    await guardarTelefono(uuid, telefonoWhatsapp);
    setTelefonoGuardado(true);
  };

  const mostrarFormularioNuevo = sinResultadosCliente && !buscandoCliente;
  const mostrarSeccionCliente = clienteEsObligatorio || tipoComprobante === 'BOLETA' || mostrarBusquedaCliente || cliente;

  return (
    <div className={`pos-layout${enTabla ? ' pos-layout-tabla' : ''}`}>
      <div className="pos-productos">
        <div className={`pos-buscador-fila${(paquetes && !cobrandoPedido) || compatibilidad ? ' pos-buscador-fila-extras' : ''}`}>
          <input
            ref={buscadorRef}
            className={`pos-buscador${enTabla ? ' pos-buscador-compacto' : ''}`}
            type="text"
            placeholder={
              enTabla
                ? 'Buscar por nombre, código, aplicación o N.° de parte...'
                : fichaLibro
                  ? 'Escanea el ISBN o busca por título, autor o editorial...'
                  : 'Escanea o busca por nombre / código...'
            }
            value={busqueda}
            onChange={(e) => {
              setBusqueda(e.target.value);
              setResaltado(0);
              // Al escribir se busca en todo el negocio, no solo en la
              // categoría que estaba elegida.
              if (e.target.value.trim()) setCategoriaFiltro(null);
            }}
            onKeyDown={enTabla ? manejarTeclaTabla : manejarEnterBusquedaProducto}
            autoFocus={autoFocoBuscador}
          />
          <button
            type="button"
            className="pos-boton-escanear"
            onClick={() => {
              setMensaje(null);
              setUltimoEscaneo(null);
              setEscanerAbierto(true);
            }}
            aria-label="Escanear código de barras"
          >
            📷
          </button>
          {paquetes && !cobrandoPedido && (
            <button type="button" className="pos-boton-escanear" onClick={abrirPaquetes} aria-label="Paquetes" title="Paquetes">
              📦
            </button>
          )}
          {compatibilidad && (
            <button
              type="button"
              className={`pos-boton-escanear${vehiculoFiltro?.marca ? ' pos-boton-vehiculo-activo' : ''}`}
              onClick={() => setBarraVehiculo((v) => !v)}
              aria-label="Buscar por vehículo"
              title="Buscar por vehículo"
            >
              🚗
            </button>
          )}
        </div>
        {compatibilidad && (barraVehiculo || vehiculoFiltro?.marca) && (
          <div className="pos-vehiculo-barra" role="group" aria-label="Buscar por vehículo">
            <select
              value={vehiculoFiltro?.marca || ''}
              onChange={(e) =>
                setVehiculoFiltro(e.target.value ? { marca: e.target.value, modelo: '', anio: vehiculoFiltro?.anio || '' } : null)
              }
              aria-label="Marca del vehículo"
            >
              <option value="">Marca del vehículo…</option>
              {vehiculosConocidos.map((v) => (
                <option key={v.marca} value={v.marca}>
                  {v.marca}
                </option>
              ))}
            </select>
            <select
              value={vehiculoFiltro?.modelo || ''}
              disabled={!vehiculoFiltro?.marca}
              onChange={(e) => setVehiculoFiltro((f) => ({ ...f, modelo: e.target.value }))}
              aria-label="Modelo"
            >
              <option value="">Todos los modelos</option>
              {(vehiculosConocidos.find((v) => v.marca === vehiculoFiltro?.marca)?.modelos || []).map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <input
              type="number"
              inputMode="numeric"
              placeholder="Año"
              value={vehiculoFiltro?.anio || ''}
              disabled={!vehiculoFiltro?.marca}
              onChange={(e) => setVehiculoFiltro((f) => ({ ...f, anio: e.target.value }))}
              aria-label="Año del vehículo"
            />
            {vehiculoFiltro?.marca && (
              <button
                type="button"
                className="pos-vehiculo-quitar"
                onClick={() => {
                  setVehiculoFiltro(null);
                  setBarraVehiculo(false);
                }}
              >
                Quitar filtro
              </button>
            )}
          </div>
        )}
        {fichaLibro && editorialesLibro.length > 0 && (
          // Librería: filtrar por editorial (la búsqueda por autor va en el buscador).
          <div className="pos-vehiculo-barra" role="group" aria-label="Filtrar por editorial">
            <select value={editorialFiltro} onChange={(e) => setEditorialFiltro(e.target.value)} aria-label="Editorial">
              <option value="">Todas las editoriales</option>
              {editorialesLibro.map((ed) => (
                <option key={ed} value={ed}>
                  {ed}
                </option>
              ))}
            </select>
            {editorialFiltro && (
              <button type="button" className="pos-vehiculo-quitar" onClick={() => setEditorialFiltro('')}>
                Quitar filtro
              </button>
            )}
          </div>
        )}
        {enTabla && (
          <div className="vt-zona">
            <ResultadosTabla
              resultados={resultadosTabla}
              total={productosFiltrados.length}
              resaltado={resaltado}
              onResaltar={setResaltado}
              onElegir={elegirEnTabla}
              disponibleDe={(id) => disponibleDe(id)}
              preciosExtra={tresPrecios ? preciosExtra : null}
              marcaDe={(p) => (fichaRepuesto ? repuestos.get(p.id)?.marca : null)}
              medidaDe={(p) => (fichaRepuesto ? repuestos.get(p.id)?.medida : null)}
              equivalenteDe={equivalenteDeTabla}
            />
            <VentaTabla
              carrito={carrito}
              claveDe={claveDe}
              marcaDe={(p) => (fichaRepuesto ? repuestos.get(p.id)?.marca : null)}
              preciosExtra={preciosExtra}
              tresPrecios={tresPrecios}
              precioEditable={precioEditable}
              esFija={esLineaMedida}
              productoDe={(id) => productoPorId.get(id)}
              onCantidad={fijarCantidad}
              onSumar={cambiarCantidad}
              onPrecio={fijarPrecio}
              onDescuento={fijarDescuento}
              onQuitar={(item) => (item.paquete ? quitarPaquete(item.paquete.grupo) : quitarDelCarrito(claveDe(item)))}
              onCobrar={abrirCobroTabla}
              extraBarra={puedeVenderFuera ? <BotonFueraInventario compacto onClick={() => setFueraAbierto(true)} disabled={procesando} /> : null}
              cobroAbierto={carritoAbierto}
              onCerrarCobro={cerrarCobroTabla}
            />
          </div>
        )}
        {!enTabla && (
        <div className={`pos-orden-fila${categoriasPos.length > 1 ? ' pos-orden-fila-categorias' : ''}`}>
          {/* Filtro por categoría: solo si el negocio tiene más de una. */}
          {categoriasPos.length > 1 && (
            <div className="pos-categorias" role="group" aria-label="Filtrar por categoría">
              <button
                type="button"
                className={`pos-categoria${categoriaActiva == null ? ' activo' : ''}`}
                aria-pressed={categoriaActiva == null}
                onClick={() => setCategoriaFiltro(null)}
              >
                Todas
              </button>
              {categoriasPos.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`pos-categoria${categoriaActiva === c.id ? ' activo' : ''}`}
                  aria-pressed={categoriaActiva === c.id}
                  style={estiloCategoria(c.nombre)}
                  onClick={() => {
                    setCategoriaFiltro(c.id);
                    setBusqueda('');
                  }}
                >
                  {c.nombre}
                </button>
              ))}
            </div>
          )}
          <div className="pos-orden-grupo">
            <label htmlFor="pos-orden-select" className="pos-orden-label">
              Ordenar por
            </label>
            <select
              id="pos-orden-select"
              className="pos-orden-select"
              value={ordenPrecio}
              onChange={(e) => setOrdenPrecio(e.target.value)}
            >
              {OPCIONES_ORDEN.map((op) => (
                <option key={op.valor} value={op.valor}>
                  {op.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        )}
        {avisoStock && (
          <p className="pos-aviso-stock" role="status">
            {avisoStock.texto}
          </p>
        )}
        {!enTabla && (
        <div className="pos-grid">
          {tarjetas.map((p) =>
            p.esModelo ? (
              <button
                key={p.id}
                className="pos-producto-card pos-producto-modelo"
                style={estiloCategoria(p.categoria_nombre)}
                data-categoria={p.categoria_nombre || undefined}
                onClick={() => elegirTallaDe(p)}
              >
                {p.imagen_url && !imagenesFallidas.has(p.id) ? (
                  <img
                    className="pos-producto-imagen"
                    src={`${API_URL}${p.imagen_url}`}
                    alt={p.nombre}
                    onError={() => marcarImagenFallida(p.id)}
                  />
                ) : (
                  <div className="pos-producto-imagen pos-producto-imagen-vacia">👕</div>
                )}
                <span className={`pos-modelo-etiqueta${p.stockTotal <= 0 ? ' agotado' : ''}`}>
                  {p.stockTotal <= 0
                    ? 'Agotado'
                    : `${p.variantes.length} ${p.tallas.length > 0 ? 'tallas' : 'colores'}`}
                </span>
                <span className="pos-producto-nombre">{p.nombre}</span>
                <span className="pos-producto-fila">
                  <span className="pos-producto-precio">
                    {p.precioMin !== p.precioMax && <small>desde </small>}S/ {p.precioMin.toFixed(2)}
                  </span>
                </span>
              </button>
            ) : (
              <button
                key={p.id}
                className={`pos-producto-card${p.agotado || sinStock(p) ? ' pos-producto-agotado' : ''}${
                  tresPrecios && preciosExtra.has(p.id) ? ' pos-producto-con-precios' : ''
                }`}
                aria-disabled={p.agotado || sinStock(p) || undefined}
                style={estiloCategoria(p.categoria_nombre)}
                data-categoria={p.categoria_nombre || undefined}
                onClick={() => agregarAlCarrito(p)}
              >
                {p.imagen_url && !imagenesFallidas.has(p.id) ? (
                  <img
                    className="pos-producto-imagen"
                    src={`${API_URL}${p.imagen_url}`}
                    alt={p.nombre}
                    onError={() => marcarImagenFallida(p.id)}
                  />
                ) : (
                  <div className="pos-producto-imagen pos-producto-imagen-vacia">📦</div>
                )}
                <span className="pos-producto-nombre">{p.nombre}</span>
                {fichaMedicamento && fichas.has(p.id) && (
                  <span className="pos-producto-ficha" title={resumenFicha(fichas.get(p.id))}>
                    {etiquetaCondicion(fichas.get(p.id).condicion_venta) && (
                      <span className={`pos-receta pos-receta-${fichas.get(p.id).condicion_venta.toLowerCase()}`}>
                        {etiquetaCondicion(fichas.get(p.id).condicion_venta)}
                      </span>
                    )}
                    {resumenFicha(fichas.get(p.id))}
                  </span>
                )}
                {fichaRepuesto && repuestos.has(p.id) && resumenRepuesto(repuestos.get(p.id)) && (
                  <span className="pos-producto-ficha" title={resumenRepuesto(repuestos.get(p.id))}>
                    {resumenRepuesto(repuestos.get(p.id))}
                  </span>
                )}
                {fichaLibro && libros.has(p.id) && (
                  <span className="pos-producto-ficha" title={resumenLibro(libros.get(p.id))}>
                    {resumenLibro(libros.get(p.id))}
                  </span>
                )}
                {tresPrecios && preciosExtra.has(p.id) && (
                  <PreciosTarjeta
                    nombre={p.nombre}
                    opciones={opcionesDePrecio(p.precio, preciosExtra.get(p.id))}
                    onElegir={(precio) => agregarConPrecio(p, precio)}
                  />
                )}
                <span className="pos-producto-fila">
                  {!(tresPrecios && preciosExtra.has(p.id)) && (
                    <span className="pos-producto-precio">S/ {p.precio.toFixed(2)}</span>
                  )}
                  {p.agotado && <span className="pos-producto-stock pos-producto-stock-bajo">Agotado</span>}
                  {/* Rojo con el mismo criterio que el reporte de stock bajo
                      (stock <= stock_minimo, ver productos.rs). */}
                  {p.controla_stock !== false && (
                    <span
                      className={`pos-producto-stock${p.stock <= p.stock_minimo ? ' pos-producto-stock-bajo' : ''}`}
                      title={`Stock: ${p.stock}`}
                    >
                      {sinStock(p) ? 'Sin stock' : etiquetaStock(p)}
                    </span>
                  )}
                </span>
              </button>
            )
          )}
          {tarjetas.length === 0 && (
            <p className="pos-sin-resultados">No se encontraron productos</p>
          )}
        </div>
        )}
      </div>

      {/* Solo en celular: barra del carrito encima de la navegación inferior.
          Aparece cuando hay productos; al tocarla se abre la pantalla de cobro. */}
      {carrito.length > 0 && (
        <button
          type="button"
          className="pos-fab-carrito"
          onClick={() => {
            setMensaje(null);
            setCarritoAbierto(true);
          }}
          aria-label="Abrir carrito para cobrar"
        >
          <ShoppingCart size={18} strokeWidth={2} />
          <span className="pos-fab-carrito-badge">{carrito.length}</span>
          <span className="pos-fab-carrito-texto">{carrito.length === 1 ? 'producto' : 'productos'}</span>
          <span className="pos-fab-carrito-total">
            S/ {total.toFixed(2)} · Cobrar
            <ChevronRight size={16} strokeWidth={2.5} />
          </span>
        </button>
      )}

      <div className={`pos-carrito${carritoAbierto ? ' pos-carrito-abierto' : ''}`}>
        <div className="pos-carrito-header-movil">
          <h2>Cobrar</h2>
          <button
            type="button"
            className="pos-carrito-cerrar"
            onClick={() => {
              setMensaje(null);
              setCarritoAbierto(false);
            }}
            aria-label="Cerrar carrito"
          >
            ×
          </button>
        </div>

        {cotizacionEnVenta && !cobrandoPedido && (
          <div className="pos-cobro-pedido">
            <div>
              <span className="pos-cobro-pedido-etiqueta">Vendiendo</span>
              <strong>Cotización N° {numeroCotizacion(cotizacionEnVenta.numero)}</strong>
            </div>
            <button type="button" onClick={quitarCotizacion}>
              Quitar
            </button>
          </div>
        )}

        {encargoEnVenta && !cobrandoPedido && (
          <div className="pos-cobro-pedido">
            <div>
              <span className="pos-cobro-pedido-etiqueta">Entregando</span>
              <strong>
                Pedido N° {encargoEnVenta.numero} · {encargoEnVenta.cliente_nombre}
              </strong>
            </div>
            <button
              type="button"
              onClick={() => {
                setEncargoEnVenta(null);
                setCarrito([]);
                setCliente(null);
                onEncargoUsado?.();
              }}
            >
              Quitar
            </button>
          </div>
        )}

        {ordenEnVenta && !cobrandoPedido && (
          <div className="pos-cobro-pedido">
            <div>
              <span className="pos-cobro-pedido-etiqueta">Cobrando</span>
              <strong>
                Orden N° {ordenEnVenta.numero} · {ordenEnVenta.placa}
              </strong>
            </div>
            <button
              type="button"
              onClick={() => {
                setOrdenEnVenta(null);
                setCarrito([]);
                setCliente(null);
                setVehiculoDatos(VEHICULO_VACIO);
                onOrdenUsada?.();
              }}
            >
              Quitar
            </button>
          </div>
        )}

        {cobrandoPedido && (
          <div className="pos-cobro-pedido">
            <div>
              <span className="pos-cobro-pedido-etiqueta">Cobrando</span>
              <strong>
                {tituloPedido(pedidoACobrar)}
                {pedidoACobrar.parcial ? ' · cuenta separada' : ''}
              </strong>
            </div>
            <button type="button" onClick={onCancelarCobroPedido}>
              Volver a la mesa
            </button>
          </div>
        )}

        <div className="pos-comprobante">
          <span className="pos-comprobante-label">Comprobante</span>
          <div className="pos-comprobante-opciones">
            <button
              className={tipoComprobante === 'BOLETA' ? 'activo' : ''}
              onClick={() => cambiarTipoComprobante('BOLETA')}
            >
              Boleta
            </button>
            <button
              className={tipoComprobante === 'FACTURA' ? 'activo' : ''}
              onClick={() => cambiarTipoComprobante('FACTURA')}
            >
              Factura
            </button>
            <button
              className={tipoComprobante === 'NINGUNO' ? 'activo' : ''}
              onClick={() => cambiarTipoComprobante('NINGUNO')}
            >
              Nota simple
            </button>
          </div>
          {detraccionAplicable && (
            <label className={`pos-detraccion${conDetraccion ? '' : ' pos-detraccion-apagada'}`}>
              <input type="checkbox" checked={conDetraccion} onChange={(e) => setConDetraccion(e.target.checked)} />
              <span>
                <strong>
                  Sujeta a detracción ({formatoCantidad(detraccion.porcentaje)} %): S/ {montoDetraccion.toFixed(2)}
                </strong>
                {conDetraccion
                  ? ` El cliente deposita ese monto en tu cuenta del Banco de la Nación (${detraccion.cuenta}) y te paga S/ ${(total - montoDetraccion).toFixed(2)}.`
                  : ' Desmarcada: esta factura saldrá sin detracción.'}
              </span>
            </label>
          )}
          {dolares && tipoComprobante !== 'NINGUNO' && (
            <div className="pos-moneda">
              <span className="pos-comprobante-label">Moneda</span>
              <div className="pos-comprobante-opciones">
                <button className={monedaVenta === 'PEN' ? 'activo' : ''} onClick={() => setMonedaVenta('PEN')}>
                  Soles (S/)
                </button>
                <button className={monedaVenta === 'USD' ? 'activo' : ''} onClick={() => setMonedaVenta('USD')}>
                  Dólares (US$)
                </button>
              </div>
              {monedaVenta === 'USD' && (
                <p className="pos-aviso-dolares">
                  {dolar
                    ? `${tipoComprobante === 'FACTURA' ? 'Factura' : 'Boleta'} en US$ · T.C. ${dolar.tc.toFixed(3)} · equivale a S/ ${total.toFixed(2)}`
                    : 'Trayendo el tipo de cambio de hoy…'}
                </p>
              )}
            </div>
          )}
          {tipoComprobante === 'NINGUNO' && (
            <p className="pos-aviso-nota-simple">
              ⚠️ Sin comprobante tributario. Emitir ventas reales sin boleta/factura puede constituir
              infracción ante SUNAT (evasión). El uso de esta opción es responsabilidad exclusiva del
              negocio.
            </p>
          )}
        </div>

        {clienteEsOpcionalVisible && !mostrarSeccionCliente && (
          <button className="pos-cliente-opcional" onClick={() => setMostrarBusquedaCliente(true)}>
            + Agregar cliente (opcional)
          </button>
        )}

        {tipoComprobante === 'BOLETA' && !cliente && !esCredito && (
          <p className="pos-cliente-boleta-aviso">
            {boletaSinClientePermitida
              ? 'Sin DNI: la boleta sale a nombre de CLIENTES VARIOS (permitido en ventas menores a S/ 700).'
              : 'Desde S/ 700 la boleta necesita el DNI o documento del cliente.'}
          </p>
        )}

        {mostrarSeccionCliente && (
          <div className="pos-cliente">
            {cliente ? (
              <div className="pos-cliente-seleccionado">
                <span>
                  {cliente.nombre_razon_social}
                  {cliente.numero_documento ? ` — ${cliente.numero_documento}` : ''}
                </span>
                <button onClick={quitarCliente}>×</button>
              </div>
            ) : (
              <>
                <input
                  type="text"
                  placeholder={placeholderBusqueda}
                  value={busquedaCliente}
                  onChange={(e) => setBusquedaCliente(e.target.value)}
                  onKeyDown={manejarEnterBusquedaCliente}
                  autoFocus
                />
                {resultadosCliente.length > 0 && (
                  <div className="pos-cliente-resultados">
                    {resultadosCliente.map((c) => (
                      <button key={c.id} onClick={() => seleccionarCliente(c)}>
                        {c.nombre_razon_social} {c.numero_documento ? `— ${c.numero_documento}` : ''}
                      </button>
                    ))}
                  </div>
                )}

                {mostrarFormularioNuevo && (
                  <div className="pos-cliente-nuevo">
                    <p className="pos-cliente-nuevo-aviso">No se encontró. Solo falta el nombre:</p>

                    {tipoComprobante === 'BOLETA' && (
                      <div className="pos-tipo-documento-opciones">
                        {['DNI', 'CE', 'PASAPORTE'].map((tipo) => (
                          <button
                            key={tipo}
                            className={nuevoTipoDocumento === tipo ? 'activo' : ''}
                            onClick={() => cambiarTipoDocumentoNuevo(tipo)}
                          >
                            {tipo === 'PASAPORTE' ? 'Pasaporte' : tipo}
                          </button>
                        ))}
                      </div>
                    )}

                    <input
                      type="text"
                      inputMode={reglaDocumento.soloNumeros ? 'numeric' : 'text'}
                      placeholder={reglaDocumento.label}
                      value={nuevoDocumento}
                      onChange={(e) => manejarCambioDocumento(e.target.value)}
                    />
                    <input
                      type="text"
                      placeholder={
                        consultandoDocumento
                          ? 'Buscando nombre...'
                          : tipoComprobante === 'FACTURA'
                            ? 'Razón social'
                            : 'Nombre completo'
                      }
                      value={nuevoNombre}
                      onChange={(e) => {
                        setNuevoNombre(e.target.value);
                        setNombreAutocompletado(false);
                      }}
                      autoFocus
                    />
                    <input
                      type="text"
                      placeholder={
                        consultandoDocumento
                          ? 'Buscando dirección...'
                          : tipoComprobante === 'FACTURA'
                            ? 'Dirección fiscal (opcional)'
                            : 'Dirección (opcional)'
                      }
                      value={nuevaDireccion}
                      onChange={(e) => setDireccionEscrita(e.target.value)}
                    />
                    {nombreAutocompletado && (
                      <p className="pos-cliente-nuevo-autocompletado">
                        {direccionSugerida && direccionEscrita === null
                          ? '✓ Nombre y dirección obtenidos de RENIEC/SUNAT'
                          : '✓ Nombre obtenido de RENIEC/SUNAT'}
                      </p>
                    )}
                    {errorCliente && <p className="pos-cliente-nuevo-error">{errorCliente}</p>}
                    <button
                      className="pos-cliente-nuevo-guardar"
                      onClick={registrarClienteNuevo}
                      disabled={creandoCliente}
                    >
                      {creandoCliente ? 'Guardando...' : 'Registrar y usar'}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {enCambio && (
          <div className="pos-cambio-aviso">
            <div className="pos-cambio-aviso-cabecera">
              <strong>Cambio de prenda · {cambioEnCurso.folio}</strong>
              <button type="button" onClick={() => onCambioTerminado?.()} disabled={procesando}>
                Cancelar cambio
              </button>
            </div>
            {cambioEnCurso.items.map((i) => (
              <div key={i.detalle_id} className="pos-cambio-aviso-linea">
                <span>
                  Devuelve: {formatoCantidad(i.cantidad)} × {i.nombre}
                  {i.con_falla ? ' (con falla)' : ''}
                </span>
                <span>S/ {(i.valor_unitario * i.cantidad).toFixed(2)}</span>
              </div>
            ))}
            <p>Agrega abajo lo que el cliente se lleva.</p>
          </div>
        )}

        {vehiculos && !cobrandoPedido && !enCambio && (
          <VehiculoVenta
            // Una venta nueva (o una orden cargada) arma el panel de cero.
            key={ordenEnVenta ? `orden-${ordenEnVenta.id}` : `venta-${ventasHechas}`}
            datos={vehiculoDatos}
            onCambiar={setVehiculoDatos}
            onDueno={(dueno) => setCliente((actual) => actual || dueno)}
            fija={!!ordenEnVenta}
          />
        )}

        {/* Venta en tabla: las líneas ya están en la tabla; aquí queda el cobro. */}
        <div className="pos-carrito-items" hidden={enTabla}>
          {puedeVenderFuera && <BotonFueraInventario onClick={() => setFueraAbierto(true)} disabled={procesando} />}
          {carrito.length === 0 && <p className="pos-carrito-vacio">{enCambio ? 'Elige la prenda nueva' : 'Carrito vacío'}</p>}
          {carrito.map((item) => (
            <div key={claveDe(item)} className="pos-carrito-item">
              <div className="pos-carrito-item-info">
                <span className="pos-carrito-item-nombre">{item.nombre}</span>
                {esFueraInventario(item) && <EtiquetaFueraInventario />}
                {item.detalle && <span className="pos-carrito-item-detalle">{item.detalle}</span>}
                {item.descuentoMonto > 0 && (
                  <span className="pos-carrito-item-detalle">
                    {item.paquete
                      ? `Paquete ${item.paquete.nombre}`
                      : item.descPropio?.gratis
                        ? `${formatoCantidad(item.descPropio.gratis)} de regalo`
                      : item.descPropio
                        ? `Descuento ${textoDescuento(item.descPropio)}${item.descTotalParte > 0 ? ' + al total' : ''}`
                        : item.descTotalParte > 0 && item.descuentoMonto === item.descTotalParte
                          ? 'Descuento al total'
                          : 'Descuento'}{' '}
                    · −S/ {item.descuentoMonto.toFixed(2)}
                  </span>
                )}
                {cargosRapidos &&
                  idsCargos.has(item.id) &&
                  !item.paquete &&
                  !item.presentacion &&
                  !esFueraInventario(item) &&
                  !enCambio &&
                  !esGratuita &&
                  (!item.descPropio || item.descPropio.gratis) && (
                    <span className="pos-regalo" role="group" aria-label={`Regalo de ${item.nombre}`}>
                      🎁 Regalo
                      <button
                        type="button"
                        aria-label="Uno menos de regalo"
                        disabled={!(item.descPropio?.gratis > 0)}
                        onClick={() => fijarRegalo(claveDe(item), (item.descPropio?.gratis || 0) - 1)}
                      >
                        −
                      </button>
                      <strong>{formatoCantidad(item.descPropio?.gratis || 0)}</strong>
                      <button
                        type="button"
                        aria-label="Uno más de regalo"
                        disabled={(item.descPropio?.gratis || 0) >= item.cantidad}
                        onClick={() => fijarRegalo(claveDe(item), (item.descPropio?.gratis || 0) + 1)}
                      >
                        +
                      </button>
                    </span>
                  )}
                {descuentos && !item.paquete && !item.descPropio?.gratis && !enCambio && !cobrandoPedido && editandoDescuento !== claveDe(item) && (
                  <button type="button" className="pos-descuento-boton" onClick={() => setEditandoDescuento(claveDe(item))}>
                    🏷 {item.descPropio ? 'Cambiar descuento' : 'Descuento'}
                  </button>
                )}
                {alternativas &&
                  !esFueraInventario(item) &&
                  !item.presentacion &&
                  !cobrandoPedido &&
                  alternativasPara(item.id).some((a) => a.conStock) && (
                    <button
                      type="button"
                      className="pos-ver-alternativas"
                      onClick={() => setAlternativasAbiertas({ producto: item, motivo: 'CAMBIAR', linea: item })}
                    >
                      Ver alternativas
                    </button>
                  )}
                {fichaRepuesto &&
                  !esFueraInventario(item) &&
                  !item.presentacion &&
                  !esLineaMedida(item) &&
                  !cobrandoPedido &&
                  equivalentesPara(item.id).some((a) => a.conStock) && (
                    <button
                      type="button"
                      className="pos-ver-alternativas"
                      onClick={() => setAlternativasAbiertas({ producto: item, motivo: 'CAMBIAR', linea: item, tipo: 'REPUESTO' })}
                    >
                      Ver equivalentes
                    </button>
                  )}
                {tresPrecios && !item.clave && !item.presentacion && !cobrandoPedido && preciosExtra.has(item.id) && (
                  <SelectorPrecio
                    nombre={item.nombre}
                    opciones={opcionesDePrecio(item.precioNormal ?? item.precioOriginal ?? item.precio, preciosExtra.get(item.id))}
                    actual={item.precio}
                    onElegir={(precio) => fijarPrecio(claveDe(item), precio)}
                  />
                )}
                {item.porMayor && (
                  <span className="pos-carrito-item-detalle">
                    {item.origenPrecio === 'mayor' ? 'Precio por mayor' : `Al precio de ${item.origenPrecio}`} · normal S/{' '}
                    {formatoPrecio(item.precioNormal)}
                  </span>
                )}
                {item.presentacion ? (
                  // Rollo, caja...: su precio fijo y cuánto es en la unidad del producto.
                  <span className="pos-carrito-item-precio">
                    S/ {Number(precioPresentacionPara(item.presentacion, item.cantidadPresentacion, item.elegidoPorMayor)).toFixed(2)} c/u
                    {item.presentacionPorMayor && ' (por mayor)'} · {formatoCantidad(item.cantidad)}{' '}
                    {abreviaturaUnidad(item.unidad_medida)} · S/ {subtotalLinea(item.precio, item.cantidad).toFixed(2)}
                  </span>
                ) : precioEditable && !cobrandoPedido ? (
                  <span className="pos-carrito-item-precio pos-precio-editable">
                    S/{' '}
                    <PrecioEditable
                      valor={item.precio}
                      onCambiar={(precio) => fijarPrecio(claveDe(item), precio)}
                      etiqueta={`Precio de ${item.nombre} para esta venta`}
                    />{' '}
                    c/u
                    {(medidas || seVendeFraccionado(item.unidad_medida)) &&
                      ` · S/ ${subtotalLinea(item.precio, item.cantidad).toFixed(2)}`}
                    {item.precioOriginal != null && (
                      <button
                        type="button"
                        className="pos-precio-original"
                        onClick={() => fijarPrecio(claveDe(item), item.precioOriginal)}
                        title="Volver al precio del producto"
                      >
                        antes S/ {item.precioOriginal.toFixed(2)} ↺
                      </button>
                    )}
                  </span>
                ) : (
                  <span className="pos-carrito-item-precio">
                    {cobrandoPedido ? `${item.cantidad} × ` : ''}S/ {formatoPrecio(item.precio)} c/u
                    {(medidas || seVendeFraccionado(item.unidad_medida)) &&
                      !cobrandoPedido &&
                      ` · S/ ${subtotalLinea(item.precio, item.cantidad).toFixed(2)}`}
                  </span>
                )}
              </div>
              {!cobrandoPedido &&
                (item.presentacion ? (
                  <div className="pos-carrito-item-controles">
                    <button onClick={() => cambiarCantidad(claveDe(item), -1)}>−</button>
                    <span>{item.cantidadPresentacion}</span>
                    <button onClick={() => cambiarCantidad(claveDe(item), 1)}>+</button>
                    <button className="pos-quitar" onClick={() => quitarDelCarrito(claveDe(item))}>🗑</button>
                  </div>
                ) : esLineaMedida(item) ? (
                  <div className="pos-carrito-item-controles pos-carrito-item-medida">
                    <span>
                      {formatoCantidad(item.cantidad)} {abreviaturaUnidad(item.unidad_medida)}
                    </span>
                    {/* Una línea de paquete se quita con todo su paquete (el descuento es del conjunto). */}
                    <button
                      className="pos-quitar"
                      onClick={() => (item.paquete ? quitarPaquete(item.paquete.grupo) : quitarDelCarrito(claveDe(item)))}
                      title={item.paquete ? 'Quitar el paquete completo' : undefined}
                    >
                      🗑
                    </button>
                  </div>
                ) : (
                  <div
                    className={`pos-carrito-item-controles${
                      medidas || seVendeFraccionado(item.unidad_medida) ? ' pos-carrito-item-editable' : ''
                    }`}
                  >
                    <button onClick={() => cambiarCantidad(claveDe(item), -1)}>−</button>
                    {/* Por kilos, litros o metros la cantidad se escribe (0.75) aunque el negocio no tenga el módulo de medidas. */}
                    {medidas || seVendeFraccionado(item.unidad_medida) ? (
                      <CantidadEditable
                        valor={item.cantidad}
                        onCambiar={(cantidad) => fijarCantidad(claveDe(item), cantidad)}
                        etiqueta={`Cantidad de ${item.nombre}`}
                      />
                    ) : (
                      <span>{item.cantidad}</span>
                    )}
                    <button onClick={() => cambiarCantidad(claveDe(item), 1)}>+</button>
                    <button className="pos-quitar" onClick={() => quitarDelCarrito(claveDe(item))}>🗑</button>
                  </div>
                ))}
              {/* El editor del descuento va a todo lo ancho, debajo del producto. */}
              {descuentos && editandoDescuento === claveDe(item) && (
                <div className="pos-carrito-item-descuento">
                  <EditorDescuento
                    actual={item.descPropio}
                    maximo={subtotalLinea(item.precio, item.cantidad)}
                    onAplicar={(d) => fijarDescuentoLinea(claveDe(item), d)}
                    onQuitar={() => fijarDescuentoLinea(claveDe(item), null)}
                    onCerrar={() => setEditandoDescuento(null)}
                  />
                </div>
              )}
            </div>
          ))}
        </div>

        <div className={`pos-resumen${esMixto ? ' pos-resumen-mixto' : ''}`}>
          {enCambio ? (
            <div className="pos-cambio-totales">
              <div>
                <span>Lo que se lleva</span>
                <span>S/ {total.toFixed(2)}</span>
              </div>
              <div>
                <span>A favor por lo devuelto</span>
                <span>− S/ {aFavor.toFixed(2)}</span>
              </div>
              {carrito.length > 0 && (
                <div className="pos-total-row">
                  <span>{aDevolver > 0 ? 'Se devuelve al cliente' : 'Diferencia a cobrar'}</span>
                  <span className="pos-total-monto">S/ {(aDevolver > 0 ? aDevolver : aCobrar).toFixed(2)}</span>
                </div>
              )}
            </div>
          ) : adelantoEncargo > 0 ? (
            <div className="pos-cambio-totales">
              <div>
                <span>Total del pedido</span>
                <span>S/ {total.toFixed(2)}</span>
              </div>
              <div>
                <span>Adelanto ya pagado</span>
                <span>− S/ {adelantoEncargo.toFixed(2)}</span>
              </div>
              <div className="pos-total-row">
                <span>Saldo a cobrar</span>
                <span className="pos-total-monto">S/ {aCobrar.toFixed(2)}</span>
              </div>
              {totalMenorQueAdelanto && (
                <p className="pos-mixto-error">El total no puede ser menor que lo que el cliente ya adelantó.</p>
              )}
            </div>
          ) : (
            <>
              {cargosRapidos && botonesCargos.length > 0 && !cobrandoPedido && !enCambio && (
                <div className="pos-cargos" aria-label="Cargos rápidos">
                  {botonesCargos.map(({ cargo, producto }) => (
                    <button
                      key={producto.id}
                      type="button"
                      className="pos-cargo"
                      onClick={() => agregarAlCarrito(producto, { suelto: true })}
                      title={cargo.gratis_por_venta > 0 ? `Los primeros ${cargo.gratis_por_venta} de cada venta van gratis` : undefined}
                    >
                      + {producto.nombre}
                      <small>
                        S/ {formatoPrecio(producto.precio)}
                        {cargo.gratis_por_venta > 0 && ` · ${formatoCantidad(cargo.gratis_por_venta)} gratis`}
                      </small>
                    </button>
                  ))}
                </div>
              )}
              {descuentos && carrito.length > 0 && !cobrandoPedido && (
                <div className="pos-descuento-total">
                  {editandoDescuento === 'TOTAL' ? (
                    <EditorDescuento
                      actual={descTotalActivo}
                      maximo={subtotalSinDescuentoTotal}
                      onAplicar={fijarDescuentoTotal}
                      onQuitar={() => fijarDescuentoTotal(null)}
                      onCerrar={() => setEditandoDescuento(null)}
                    />
                  ) : (
                    <button type="button" className="pos-descuento-boton" onClick={() => setEditandoDescuento('TOTAL')}>
                      🏷 {descTotalActivo ? 'Cambiar descuento al total' : 'Descuento al total'}
                    </button>
                  )}
                </div>
              )}
              {descuentos && descuentoVenta > 0 && (
                <>
                  <div className="pos-desglose">
                    <span>Subtotal</span>
                    <span>S/ {(total + descuentoVenta).toFixed(2)}</span>
                  </div>
                  <div className="pos-desglose pos-desglose-desc">
                    <span>Descuento{descTotalActivo ? ` (incluye ${textoDescuento(descTotalActivo)} al total)` : ''}</span>
                    <span>− S/ {descuentoVenta.toFixed(2)}</span>
                  </div>
                </>
              )}
              <div className="pos-total-row">
                <span>Total</span>
                <span className="pos-total-monto">{enDolares ? `US$ ${totalUsd.toFixed(2)}` : `S/ ${total.toFixed(2)}`}</span>
              </div>
              {enDolares && (
                <div className="pos-total-equivale">
                  {conPagoDolares ? 'Paga en efectivo en dólares' : `Se cobra en soles: S/ ${total.toFixed(2)}`}
                </div>
              )}
            </>
          )}

          <div className="pos-metodo-pago">
            {METODOS_DE_COBRO.map((m) => (
              <button
                key={m}
                className={metodoPago === m ? 'activo' : ''}
                data-metodo={m}
                onClick={() => setMetodoPago(m)}
              >
                {m.replace('_', '/')}
              </button>
            ))}
            {!enCambio && !encargoEnVenta && (
              <button
                className={`pos-metodo-mixto${esMixto ? ' activo' : ''}`}
                onClick={() => setMetodoPago('MIXTO')}
              >
                {esMixto ? 'MIXTO · DOS MEDIOS' : '+ MIXTO · DOS MEDIOS'}
              </button>
            )}
            {credito && !enCambio && (
              <button className={`pos-metodo-mixto${esCredito ? ' activo' : ''}`} onClick={() => setMetodoPago('CREDITO')}>
                {esCredito ? 'CRÉDITO · PAGA DESPUÉS' : '+ CRÉDITO · PAGA DESPUÉS'}
              </button>
            )}
            {puedeVentaGratuita && (
              <button className={`pos-metodo-mixto${esGratuita ? ' activo' : ''}`} onClick={() => setMetodoPago('GRATUITA')}>
                {esGratuita ? 'GRATUITA · NO PAGA' : '+ GRATUITA · NO PAGA'}
              </button>
            )}
          </div>

          {esGratuita && (
            <div className="pos-mixto">
              <span className="pos-mixto-titulo">Venta gratuita (transferencia gratuita)</span>
              <div className="pos-mixto-paso">
                <span className="pos-mixto-label">Motivo</span>
                <div className="pos-mixto-chips">
                  {MOTIVOS_GRATUITA.map((m) => (
                    <button
                      key={m.codigo}
                      type="button"
                      className={motivoGratuita === m.codigo ? 'activo' : ''}
                      onClick={() => setMotivoGratuita(m.codigo)}
                      title={m.detalle}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="pos-mixto-calculado">
                <span>Valor de lo que se entrega</span>
                <strong>S/ {total.toFixed(2)}</strong>
              </div>
              <div className="pos-mixto-calculado">
                <span>Paga el cliente</span>
                <strong>S/ 0.00</strong>
              </div>
              <p className="pos-credito-deuda">
                Sale del stock y la {tipoComprobante === 'FACTURA' ? 'factura' : 'boleta'} va a SUNAT como transferencia gratuita con el valor de cada producto. No entra dinero a la caja.
              </p>
              {problemaGratuita && <p className="pos-mixto-error">{problemaGratuita}</p>}
            </div>
          )}

          {esCredito && (
            <div className="pos-mixto">
              <span className="pos-mixto-titulo">Venta al crédito</span>
              {!cliente && <p className="pos-mixto-error">Elige arriba al cliente que va a deber.</p>}
              {deudaActual && deudaActual.saldo > 0 && (
                <p className="pos-credito-deuda">
                  Este cliente ya debe S/ {deudaActual.saldo.toFixed(2)}
                  {deudaActual.vencido > 0 ? ` (S/ ${deudaActual.vencido.toFixed(2)} vencido)` : ''}.
                </p>
              )}

              <div className="pos-mixto-paso">
                <span className="pos-mixto-label">1. ¿Deja un adelanto hoy? (opcional)</span>
                <div className={`pos-mixto-campo${creditoAdelanto !== '' && !adelantoValido ? ' error' : ''}`}>
                  <span>S/</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={creditoAdelanto}
                    onChange={(e) => setCreditoAdelanto(e.target.value)}
                    aria-label="Adelanto"
                  />
                </div>
                {adelantoNum > 0 && (
                  <div className="pos-mixto-chips">
                    {METODOS_ADELANTO.map((m) => (
                      <button key={m} type="button" className={creditoAdelantoMetodo === m ? 'activo' : ''} onClick={() => setCreditoAdelantoMetodo(m)}>
                        {nombreMetodo(m)}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="pos-mixto-paso">
                <span className="pos-mixto-label">2. Plazo para pagar</span>
                <div className="pos-mixto-chips">
                  {PLAZOS_CREDITO.map((d) => (
                    <button key={d} type="button" className={creditoDias === d ? 'activo' : ''} onClick={() => setCreditoDias(d)}>
                      {d} días
                    </button>
                  ))}
                </div>
              </div>

              {adelantoEncargo > 0 && (
                <div className="pos-mixto-calculado">
                  <span>Ya adelantó en el pedido</span>
                  <strong>S/ {adelantoEncargo.toFixed(2)}</strong>
                </div>
              )}
              <div className="pos-mixto-calculado">
                <span>Queda debiendo</span>
                <strong>S/ {quedaDebiendo.toFixed(2)}</strong>
              </div>
              {(creditoAdelanto !== '' || adelantoEncargo > 0) && !adelantoValido && (
                <p className="pos-mixto-error">
                  {adelantoEncargo > 0
                    ? 'Con lo ya adelantado no queda saldo para dejar a cuenta. Entrégalo cobrando con otro método.'
                    : 'El adelanto debe ser menor al total. Si paga todo hoy, usa otro método.'}
                </p>
              )}
            </div>
          )}

          {esMixto && (
            <div className="pos-mixto">
              <span className="pos-mixto-titulo">Pago mixto</span>

              <div className="pos-mixto-paso">
                <span className="pos-mixto-label">1. ¿Con qué pagó una parte?</span>
                <div className="pos-mixto-chips">
                  {METODOS_OTRO_MIXTO.map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={mixtoOtroMetodo === m ? 'activo' : ''}
                      onClick={() => {
                        setMixtoOtroMetodo(m);
                        // Los dos medios deben ser distintos.
                        if (m === mixtoSegundoMetodo) setMixtoSegundoMetodo('EFECTIVO');
                      }}
                    >
                      {nombreMetodo(m)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pos-mixto-paso">
                <span className="pos-mixto-label">
                  <span>2. Monto por {nombreMetodo(mixtoOtroMetodo)}</span>
                  <button
                    type="button"
                    className="pos-mixto-rapido"
                    onClick={() => setMixtoMontoOtro((Math.round(total * 50) / 100).toFixed(2))}
                  >
                    Mitad
                  </button>
                </span>
                <div className={`pos-mixto-campo${mixtoOtro >= total && mixtoOtro > 0 ? ' error' : ''}`}>
                  <span>S/</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={mixtoMontoOtro}
                    onChange={(e) => setMixtoMontoOtro(e.target.value)}
                  />
                </div>
              </div>

              <div className="pos-mixto-paso">
                <span className="pos-mixto-label">3. ¿Y el resto con qué?</span>
                <div className="pos-mixto-chips">
                  {METODOS_SEGUNDO_MIXTO.filter((m) => m !== mixtoOtroMetodo).map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={mixtoSegundoMetodo === m ? 'activo' : ''}
                      onClick={() => setMixtoSegundoMetodo(m)}
                    >
                      {nombreMetodo(m)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pos-mixto-calculado">
                <span>
                  Parte por {nombreMetodo(mixtoSegundoMetodo)} <small>(automático)</small>
                </span>
                <strong>S/ {mixtoEfectivo.toFixed(2)}</strong>
              </div>

              {segundoEsEfectivo && !sinVuelto && (
                <div className="pos-mixto-paso">
                  <span className="pos-mixto-label">
                    <span>4. Efectivo que entregó el cliente</span>
                    <button
                      type="button"
                      className="pos-mixto-rapido"
                      onClick={() => setMontoRecibido(mixtoEfectivo.toFixed(2))}
                      disabled={mixtoOtro <= 0 || mixtoOtro >= total}
                    >
                      Exacto
                    </button>
                  </span>
                  <div
                    className={`pos-mixto-campo${
                      montoRecibido !== '' && recibidoNum + 0.005 < mixtoEfectivo ? ' error' : ''
                    }`}
                  >
                    <span>S/</span>
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={montoRecibido}
                      onChange={(e) => setMontoRecibido(e.target.value)}
                    />
                  </div>
                </div>
              )}

              {cambio > 0 && <span className="pos-cambio">Cambio: S/ {cambio.toFixed(2)}</span>}

              {total > 0 && mixtoOtro > 0 && mixtoOtro < total && (
                <>
                  <div className="pos-mixto-barra">
                    <div className="pos-mixto-barra-otro" style={{ width: `${(mixtoOtro / total) * 100}%` }} />
                    <div
                      className="pos-mixto-barra-efectivo"
                      style={{ width: `${((segundoEsEfectivo ? Math.min(recibidoNum, mixtoEfectivo) : mixtoEfectivo) / total) * 100}%` }}
                    />
                  </div>
                  <div className="pos-mixto-leyenda">
                    <span>
                      <i className="pos-mixto-punto-otro" />
                      {nombreMetodo(mixtoOtroMetodo)} S/ {mixtoOtro.toFixed(2)}
                    </span>
                    <span>
                      <i className="pos-mixto-punto-efectivo" />
                      {nombreMetodo(mixtoSegundoMetodo)} S/ {mixtoEfectivo.toFixed(2)}
                    </span>
                  </div>
                </>
              )}

              {estadoMixto.error && <p className="pos-mixto-error">{estadoMixto.error}</p>}
              {estadoMixto.listo && <p className="pos-mixto-ok">✓ Cuadra con el total</p>}
            </div>
          )}

          {puedePagarEnDolares && (
            <div className="pos-pago-dolares">
              <label>
                <input type="checkbox" checked={pagoEnDolares} onChange={(e) => setPagoEnDolares(e.target.checked)} /> El cliente paga
                en efectivo en dólares
              </label>
              {pagoEnDolares && (
                <div className="pos-efectivo">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder={`Recibe US$ (total US$ ${totalUsd.toFixed(2)})`}
                    value={recibidoUsd}
                    onChange={(e) => setRecibidoUsd(e.target.value)}
                  />
                  <select value={vueltoEn} onChange={(e) => setVueltoEn(e.target.value)} aria-label="Vuelto en">
                    <option value="USD">Vuelto en dólares</option>
                    <option value="PEN">Vuelto en soles</option>
                  </select>
                  <span className="pos-cambio">
                    Vuelto:{' '}
                    {vueltoUsd < 0
                      ? `faltan US$ ${(-vueltoUsd).toFixed(2)}`
                      : vueltoEn === 'PEN'
                        ? `S/ ${(Math.round(vueltoUsd * dolar.tcCobro * 100) / 100).toFixed(2)}`
                        : `US$ ${vueltoUsd.toFixed(2)}`}
                  </span>
                </div>
              )}
            </div>
          )}
          {metodoPago === 'EFECTIVO' && !conPagoDolares && !sinVuelto && !(enCambio && (aCobrar === 0 || carrito.length === 0)) && !(adelantoEncargo > 0 && aCobrar === 0) && (
            <div className="pos-efectivo">
              <input
                type="number"
                placeholder="Monto recibido"
                value={montoRecibido}
                onChange={(e) => setMontoRecibido(e.target.value)}
              />
              <span className="pos-cambio">{enCambio ? 'Vuelto' : 'Cambio'}: S/ {cambio.toFixed(2)}</span>
            </div>
          )}
          {enCambio && carrito.length > 0 && aDevolver > 0 && (
            <p className="pos-cambio-nota">
              Lo nuevo vale menos: entrega S/ {aDevolver.toFixed(2)} al cliente por {nombreMetodo(metodoPago)}.
            </p>
          )}

          {mensaje && <p className={`pos-mensaje pos-mensaje-${mensaje.tipo}`}>{mensaje.texto}</p>}

          {ultimaVentaParaImprimir && !mostrarModalVenta && !facturaConA4 && (
            <button
              className="pos-imprimir"
              onClick={() => imprimirComprobante()}
              disabled={ultimaVentaParaImprimir.comprobantePendiente}
            >
              {ultimaVentaParaImprimir.comprobantePendiente
                ? `Emitiendo comprobante · ${ultimaVentaParaImprimir.venta.folio}`
                : `Imprimir última ${
                    (ultimaVentaParaImprimir.comprobante?.tipo || ultimaVentaParaImprimir.tipoComprobante) === 'FACTURA'
                      ? 'factura'
                      : (ultimaVentaParaImprimir.comprobante?.tipo || ultimaVentaParaImprimir.tipoComprobante) === 'BOLETA'
                        ? 'boleta'
                        : 'nota de venta'
                  } · ${ultimaVentaParaImprimir.venta.folio}`}
            </button>
          )}
          {/* Última venta con factura o boleta aceptada: ticket de 80 mm o A4. */}
          {ultimaVentaParaImprimir && !mostrarModalVenta && facturaConA4 && (
            <div className="pos-imprimir-factura">
              <span>Imprimir última {nombreUltimoComprobante} · {ultimaVentaParaImprimir.venta.folio}</span>
              <div className="pos-imprimir-dos">
                <button className="pos-imprimir" onClick={() => imprimirComprobante('TICKET')}>
                  🖨 {etiquetaTicket()}
                </button>
                <button className="pos-imprimir" onClick={() => imprimirComprobante('A4')}>
                  📄 Hoja A4
                </button>
                {ventaTabla && !ultimaVentaParaImprimir.comprobante?.enlace_pdf && (
                  <button className="pos-imprimir" onClick={() => imprimirComprobante('A5')}>
                    📄 Hoja A5
                  </button>
                )}
              </div>
            </div>
          )}

          {cotizaciones && carrito.length > 0 && !cobrandoPedido && !cotizacionEnVenta && !enCambio && !encargoEnVenta && !carrito.some(esFueraInventario) && (
            <button
              type="button"
              className="pos-cotizar"
              onClick={() => setNuevaCotizacion({ nombre: '', validez: 7, notas: '' })}
              disabled={procesando}
            >
              Guardar como cotización
            </button>
          )}

          <button className="pos-cobrar" disabled={!puedeCobrar} onClick={intentarCobrar}>
            {procesando
              ? 'Procesando...'
              : enCambio
                ? carrito.length === 0
                  ? 'Elige lo que se lleva'
                  : aDevolver > 0
                  ? `Hacer el cambio · devolver S/ ${aDevolver.toFixed(2)}`
                  : aCobrar > 0
                    ? `Hacer el cambio · cobrar S/ ${aCobrar.toFixed(2)}`
                    : 'Hacer el cambio'
                : esGratuita
                  ? `Registrar venta gratuita · ${nombreMotivoGratuita(motivoGratuita)}`
                : esCredito
                  ? encargoEnVenta
                    ? `Entregar a cuenta · debe S/ ${quedaDebiendo.toFixed(2)}`
                    : `Registrar crédito S/ ${total.toFixed(2)}`
                  : adelantoEncargo > 0
                    ? aCobrar > 0
                      ? `Entregar · cobrar saldo S/ ${aCobrar.toFixed(2)}`
                      : 'Entregar pedido (ya pagado)'
                    : enDolares
                      ? conPagoDolares
                        ? `Cobrar US$ ${totalUsd.toFixed(2)}`
                        : `Cobrar S/ ${total.toFixed(2)} · US$ ${totalUsd.toFixed(2)}`
                      : `Cobrar S/ ${total.toFixed(2)}`}
          </button>
        </div>
      </div>

      {fueraAbierto && (
        <FormularioFueraInventario
          onCerrar={() => setFueraAbierto(false)}
          onAgregar={(linea) => {
            setCarrito((prev) => [...prev, linea]);
            setFueraAbierto(false);
          }}
        />
      )}

      {nuevaCotizacion && (
        <div className="pm-velo" onMouseDown={(e) => e.target === e.currentTarget && !guardandoCotizacion && setNuevaCotizacion(null)}>
          <div className="pm-modal pm-modal-chico" role="dialog" aria-modal="true" aria-label="Guardar cotización">
            <div className="pm-modal-cabecera">
              <h2>Guardar cotización</h2>
              <p>
                {carrito.length} {carrito.length === 1 ? 'línea' : 'líneas'} · S/ {total.toFixed(2)}. No descuenta stock ni entra a caja.
              </p>
            </div>
            <div className="pm-modal-cuerpo">
              <div className="pm-campos">
                <label className="pm-campo pm-campo-ancho">
                  <span>Cliente</span>
                  {cliente ? (
                    <input value={cliente.nombre_razon_social} readOnly />
                  ) : (
                    <input
                      autoFocus
                      placeholder="Nombre del cliente (opcional)"
                      maxLength={120}
                      value={nuevaCotizacion.nombre}
                      onChange={(e) => setNuevaCotizacion({ ...nuevaCotizacion, nombre: e.target.value })}
                    />
                  )}
                </label>
                <div className="pm-campo pm-campo-ancho">
                  <span>Válida por</span>
                  <div className="pm-opciones">
                    {[7, 15, 30].map((d) => (
                      <button
                        key={d}
                        type="button"
                        className={nuevaCotizacion.validez === d ? 'activo' : ''}
                        onClick={() => setNuevaCotizacion({ ...nuevaCotizacion, validez: d })}
                      >
                        {d} días
                      </button>
                    ))}
                  </div>
                </div>
                <label className="pm-campo pm-campo-ancho">
                  <span>Nota (opcional)</span>
                  <input
                    placeholder="Incluye corte, entrega en obra..."
                    maxLength={500}
                    value={nuevaCotizacion.notas}
                    onChange={(e) => setNuevaCotizacion({ ...nuevaCotizacion, notas: e.target.value })}
                  />
                </label>
              </div>
            </div>
            <div className="pm-modal-pie">
              <button className="pm-boton-secundario" onClick={() => setNuevaCotizacion(null)} disabled={guardandoCotizacion}>
                Cancelar
              </button>
              <button className="pm-boton" onClick={guardarCotizacion} disabled={guardandoCotizacion}>
                {guardandoCotizacion ? 'Guardando...' : 'Guardar cotización'}
              </button>
            </div>
          </div>
        </div>
      )}

      {cotizacionGuardada && (
        <div className="pos-venta-modal-overlay">
          <div className="pos-venta-modal">
            <div className="pos-venta-modal-check">✓</div>
            <h2>Cotización guardada</h2>
            <p className="pos-venta-modal-folio">N° {numeroCotizacion(cotizacionGuardada.numero)}</p>
            <p className="pos-venta-modal-tipo">{cotizacionGuardada.cliente_nombre || 'Sin cliente'}</p>
            <div className="pos-venta-modal-linea">
              <span>Total</span>
              <strong>S/ {cotizacionGuardada.total.toFixed(2)}</strong>
            </div>
            <div className="pos-venta-modal-linea">
              <span>Válida por</span>
              <strong>{cotizacionGuardada.validez_dias} días</strong>
            </div>
            <div className="pos-venta-modal-acciones">
              <button className="pos-venta-modal-imprimir" onClick={() => window.print()}>
                Imprimir cotización
              </button>
              <button className="pos-venta-modal-cerrar" onClick={() => setCotizacionGuardada(null)}>
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {productoAPesar && (
        <CantidadFraccionada
          producto={productoAPesar}
          yaEnCarrito={carrito.filter((i) => i.id === productoAPesar.id).reduce((s, i) => s + i.cantidad, 0)}
          escalas={
            precioMayor || presentaciones
              ? escalasDe(opcionesVenta.get(productoAPesar.id), productoAPesar.precio, { mayor: precioMayor, presentaciones })
              : []
          }
          yaSuelto={carrito.find((i) => !i.clave && i.id === productoAPesar.id)?.cantidad || 0}
          onAgregar={agregarFraccion}
          onCerrar={() => setProductoAPesar(null)}
        />
      )}

      {eligiendoPaquete && (
        <ElegirPaquete
          paquetes={listaPaquetes}
          faltante={faltaParaPaquete}
          onElegir={agregarPaquete}
          onCerrar={() => setEligiendoPaquete(false)}
        />
      )}

      {alternativasAbiertas?.tipo === 'REPUESTO' && (
        <EquivalentesRepuesto
          producto={alternativasAbiertas.producto}
          ficha={repuestos.get(alternativasAbiertas.producto.id)}
          equivalentes={equivalentesPara(alternativasAbiertas.producto.id)}
          motivo={alternativasAbiertas.motivo}
          onElegir={elegirAlternativa}
          onCerrar={() => setAlternativasAbiertas(null)}
        />
      )}

      {alternativasAbiertas && alternativasAbiertas.tipo !== 'REPUESTO' && (
        <AlternativasMedicamento
          producto={alternativasAbiertas.producto}
          ficha={fichas.get(alternativasAbiertas.producto.id)}
          alternativas={alternativasPara(alternativasAbiertas.producto.id)}
          motivo={alternativasAbiertas.motivo}
          onElegir={elegirAlternativa}
          onCerrar={() => setAlternativasAbiertas(null)}
        />
      )}

      {pidiendoReceta && (
        <RecetaVenta
          medicamentos={medicamentosConReceta}
          datosIniciales={recetaDatos}
          onCerrar={(datos) => {
            setRecetaDatos(datos);
            setPidiendoReceta(false);
          }}
          onConfirmar={(datos) => {
            setRecetaDatos(datos);
            setPidiendoReceta(false);
            procesarVenta(recetaParaEnviar(datos));
          }}
        />
      )}

      {productoConPresentaciones && (
        <ElegirPresentacion
          producto={productoConPresentaciones}
          presentaciones={(presentaciones && opcionesVenta.get(productoConPresentaciones.id)?.presentaciones) || []}
          escalas={escalasDe(opcionesVenta.get(productoConPresentaciones.id), productoConPresentaciones.precio, {
            mayor: precioMayor,
            presentaciones,
          })}
          disponible={disponibleDe(productoConPresentaciones.id)}
          onSuelto={() => {
            const producto = productoConPresentaciones;
            setProductoConPresentaciones(null);
            agregarAlCarrito(producto, { suelto: true });
          }}
          onPresentacion={agregarPresentacion}
          mayorElegible={mayorElegible}
          onPorMayor={agregarPorMayor}
          onCerrar={() => setProductoConPresentaciones(null)}
        />
      )}

      {productoAMedir && (
        <CalculadoraPieTablar
          producto={productoAMedir}
          yaEnCarrito={carrito.filter((i) => i.id === productoAMedir.id).reduce((s, i) => s + i.cantidad, 0)}
          onAgregar={agregarMedida}
          onCerrar={() => setProductoAMedir(null)}
        />
      )}

      {modeloAElegir && (
        <SelectorTalla
          grupo={modeloAElegir}
          enCarrito={Object.fromEntries(
            modeloAElegir.variantes.map((v) => [
              v.id,
              carrito.filter((i) => i.id === v.id).reduce((suma, i) => suma + i.cantidad, 0),
            ])
          )}
          onElegir={(variante) => {
            agregarAlCarrito(variante);
            setModeloAElegir(null);
          }}
          onCerrar={() => setModeloAElegir(null)}
        />
      )}

      {escanerAbierto && (
        <EscanerCodigoBarras
          onCodigoDetectado={manejarCodigoEscaneado}
          onCerrar={() => setEscanerAbierto(false)}
          ultimoResultado={ultimoEscaneo}
        />
      )}

      {mostrarModalVenta && ultimaVentaParaImprimir && (
        <div className="pos-venta-modal-overlay">
          <div className="pos-venta-modal">
            <div className="pos-venta-modal-check">✓</div>
            <h2>
              {ultimaVentaParaImprimir.provisional
                ? 'Venta guardada sin internet'
                : ultimaVentaParaImprimir.venta.cambioPrenda
                  ? 'Cambio registrado'
                  : 'Venta registrada'}
            </h2>
            <p className="pos-venta-modal-folio">{ultimaVentaParaImprimir.venta.folio}</p>

            <p className="pos-venta-modal-tipo">
              {ultimaVentaParaImprimir.provisional
                ? ultimaVentaParaImprimir.provisional.tipo === 'NINGUNO'
                  ? 'Nota de venta'
                  : `${ultimaVentaParaImprimir.provisional.tipo === 'FACTURA' ? 'Factura' : 'Boleta'}: se emitirá al volver el internet`
                : ultimaVentaParaImprimir.comprobante
                ? `${ultimaVentaParaImprimir.comprobante.tipo === 'FACTURA' ? 'Factura' : 'Boleta'} ${ultimaVentaParaImprimir.comprobante.serie}-${String(ultimaVentaParaImprimir.comprobante.numero).padStart(6, '0')}`
                : ultimaVentaParaImprimir.comprobantePendiente
                  ? `Emitiendo ${ultimaVentaParaImprimir.tipoComprobante === 'FACTURA' ? 'factura' : 'boleta'}…`
                  : ultimaVentaParaImprimir.errorComprobante
                    ? 'Sin comprobante'
                    : 'Nota de venta'}
            </p>
            {ultimaVentaParaImprimir.provisional && (
              <p className="pos-venta-modal-provisional">
                Imprime el comprobante provisional para el cliente. Cuando vuelva la conexión, la venta se sube sola
                {ultimaVentaParaImprimir.provisional.tipo !== 'NINGUNO' ? ' y se emite su comprobante con la fecha de hoy' : ''}.
              </p>
            )}
            {ultimaVentaParaImprimir.errorComprobante && (
              <p className="pos-venta-modal-error">
                La venta quedó registrada, pero no se pudo emitir el comprobante: {ultimaVentaParaImprimir.errorComprobante}
              </p>
            )}

            <div className="pos-venta-modal-linea">
              <span>{ultimaVentaParaImprimir.venta.cambioPrenda ? 'Lo que se lleva' : 'Total'}</span>
              <strong>
                {ultimaVentaParaImprimir.venta.dolares
                  ? `US$ ${ultimaVentaParaImprimir.venta.dolares.total.toFixed(2)}`
                  : `S/ ${ultimaVentaParaImprimir.venta.total.toFixed(2)}`}
              </strong>
            </div>
            {ultimaVentaParaImprimir.venta.dolares && (
              <>
                <div className="pos-venta-modal-linea pos-venta-modal-sub">
                  <span>Equivale a (T.C. {ultimaVentaParaImprimir.venta.dolares.tc.toFixed(3)})</span>
                  <span>S/ {ultimaVentaParaImprimir.venta.total.toFixed(2)}</span>
                </div>
                {ultimaVentaParaImprimir.venta.pagoDolares && (
                  <>
                    <div className="pos-venta-modal-linea pos-venta-modal-sub">
                      <span>Recibido</span>
                      <span>US$ {ultimaVentaParaImprimir.venta.pagoDolares.recibido.toFixed(2)}</span>
                    </div>
                    <div className="pos-venta-modal-linea pos-venta-modal-sub">
                      <span>Vuelto</span>
                      <span>
                        {ultimaVentaParaImprimir.venta.pagoDolares.vueltoEn === 'PEN'
                          ? `S/ ${ultimaVentaParaImprimir.venta.pagoDolares.vueltoSoles.toFixed(2)}`
                          : `US$ ${ultimaVentaParaImprimir.venta.pagoDolares.vuelto.toFixed(2)}`}
                      </span>
                    </div>
                  </>
                )}
              </>
            )}
            {ultimaVentaParaImprimir.venta.cambioPrenda && (
              <>
                <div className="pos-venta-modal-linea">
                  <span>A favor por lo devuelto</span>
                  <strong>− S/ {ultimaVentaParaImprimir.venta.cambioPrenda.valor.toFixed(2)}</strong>
                </div>
                <div className="pos-venta-modal-linea">
                  <span>{ultimaVentaParaImprimir.venta.cambioPrenda.aDevolver > 0 ? 'Devuelto al cliente' : 'Diferencia cobrada'}</span>
                  <strong>
                    S/{' '}
                    {(ultimaVentaParaImprimir.venta.cambioPrenda.aDevolver > 0
                      ? ultimaVentaParaImprimir.venta.cambioPrenda.aDevolver
                      : ultimaVentaParaImprimir.venta.cambioPrenda.aCobrar
                    ).toFixed(2)}
                  </strong>
                </div>
                {ultimaVentaParaImprimir.venta.cambioPrenda.notaCredito && (
                  <AvisoNotaCredito resultado={ultimaVentaParaImprimir.venta.cambioPrenda.notaCredito} />
                )}
              </>
            )}
            {ultimaVentaParaImprimir.venta.cambio != null && (
              <div className="pos-venta-modal-linea">
                <span>{ultimaVentaParaImprimir.venta.cambioPrenda ? 'Vuelto' : 'Cambio'}</span>
                <strong>S/ {ultimaVentaParaImprimir.venta.cambio.toFixed(2)}</strong>
              </div>
            )}
            {ultimaVentaParaImprimir.venta.credito && (
              <div className="pos-venta-modal-linea">
                <span>Al crédito · queda debiendo</span>
                <strong>S/ {ultimaVentaParaImprimir.venta.credito.saldo.toFixed(2)}</strong>
              </div>
            )}

            <div className="pos-venta-modal-whatsapp">
              <input
                type="tel"
                placeholder="WhatsApp del cliente (opcional)"
                value={telefonoWhatsapp}
                onChange={(e) => setTelefonoWhatsapp(e.target.value)}
              />
              {ultimaVentaParaImprimir.provisional ? (
                // Sin internet: se guarda el número y la boleta se le envía
                // desde "Venta sin conexión" cuando ya esté emitida.
                <button className="pos-venta-modal-whatsapp-boton" onClick={guardarWhatsappProvisional}>
                  {telefonoGuardado ? '✓ Número guardado' : '📲 Guardar número'}
                </button>
              ) : (
                <button
                  className="pos-venta-modal-whatsapp-boton"
                  onClick={enviarPorWhatsapp}
                  disabled={ultimaVentaParaImprimir.comprobantePendiente}
                >
                  📲 Enviar por WhatsApp
                </button>
              )}
            </div>

            <div className="pos-venta-modal-acciones">
              {facturaConA4 ? (
                // Factura o boleta: se elige el papel con un toque.
                <div className="pos-venta-modal-formatos">
                  <span className="pos-venta-modal-formatos-titulo">Imprimir {nombreUltimoComprobante} en</span>
                  <div className="pos-imprimir-dos">
                    <button className="pos-venta-modal-imprimir" onClick={() => imprimirComprobante('TICKET')}>
                      🖨 Ticket
                      <small>{papelTicket()} mm</small>
                    </button>
                    <button
                      className="pos-venta-modal-imprimir pos-venta-modal-imprimir-claro"
                      onClick={() => imprimirComprobante('A4')}
                    >
                      📄 Hoja A4
                      <small>PDF</small>
                    </button>
                    {ventaTabla && !ultimaVentaParaImprimir.comprobante?.enlace_pdf && (
                      <button
                        className="pos-venta-modal-imprimir pos-venta-modal-imprimir-claro"
                        onClick={() => imprimirComprobante('A5')}
                      >
                        📄 Hoja A5
                        <small>Media hoja</small>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <button
                  className="pos-venta-modal-imprimir"
                  onClick={() => imprimirComprobante()}
                  disabled={ultimaVentaParaImprimir.comprobantePendiente}
                >
                  {ultimaVentaParaImprimir.comprobantePendiente ? 'Emitiendo comprobante…' : '🖨 Imprimir'}
                </button>
              )}
              <button
                className="pos-venta-modal-cerrar"
                onClick={() => {
                  setMostrarModalVenta(false);
                  setCarritoAbierto(false);
                  if (ultimaVentaParaImprimir.pedidoParcial && onVolverAPedido) {
                    onVolverAPedido(ultimaVentaParaImprimir.pedidoParcial);
                    return;
                  }
                  if (ultimaVentaParaImprimir.deMesa && onVolverAMesas) {
                    onVolverAMesas();
                    return;
                  }
                  buscadorRef.current?.focus();
                }}
              >
                {ultimaVentaParaImprimir.pedidoParcial && onVolverAPedido
                  ? 'Volver a la mesa (siguiente cuenta)'
                  : ultimaVentaParaImprimir.deMesa && onVolverAMesas
                    ? textoVolverAMesas
                    : 'Nueva venta'}
              </button>
            </div>
          </div>
        </div>
      )}

      {pdfVisible && (
        <div className="pos-pdf-modal-overlay">
          <div className="pos-pdf-modal">
            <div className="pos-pdf-modal-header pos-no-imprimir">
              <h2>Comprobante</h2>
              <button
                type="button"
                className="pos-carrito-cerrar"
                onClick={cerrarPdf}
                aria-label="Cerrar"
              >
                ×
              </button>
            </div>

            <div className="pos-pdf-paginas" ref={pdfContenedorRef}>
              {pdfCargando && <p className="pos-pdf-cargando pos-no-imprimir">Cargando vista previa...</p>}

              {pdfError && (
                <div className="pos-pdf-error pos-no-imprimir">
                  <p>{pdfError}</p>
                  <a href={pdfVisible} target="_blank" rel="noopener noreferrer">
                    Abrir el comprobante en una pestaña aparte
                  </a>
                </div>
              )}

              {!pdfCargando &&
                !pdfError &&
                pdfPaginas.map((imagenPagina, indice) => (
                  <img
                    key={indice}
                    src={imagenPagina}
                    alt={`Página ${indice + 1} del comprobante`}
                    className="pos-pdf-pagina-img"
                  />
                ))}
            </div>

            <div className="pos-pdf-modal-acciones pos-no-imprimir">
              <button className="pos-pdf-modal-cerrar" onClick={cerrarPdf}>
                Cerrar
              </button>
              <button
                className="pos-pdf-modal-imprimir"
                onClick={imprimirPdfEmbebido}
                disabled={pdfCargando || !!pdfError || pdfPaginas.length === 0}
              >
                🖨 Imprimir
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mientras se muestra una cotización recién guardada, lo que se
          imprime es la cotización y no el ticket de la última venta. */}
      {cotizacionGuardada && (
        <CotizacionImprimible cotizacion={cotizacionGuardada} nombreTienda={nombreTienda} direccion={direccion} telefono={telefono} ruc={ruc} />
      )}

      {ultimaVentaParaImprimir && !cotizacionGuardada && (
        <Recibo
          venta={ultimaVentaParaImprimir.venta}
          items={ultimaVentaParaImprimir.items}
          comprobante={ultimaVentaParaImprimir.comprobante}
          cliente={ultimaVentaParaImprimir.cliente}
          nombreTienda={nombreTienda}
          razonSocial={cfgEmisor?.razon_social}
          direccion={direccion}
          telefono={telefono}
          ruc={ruc}
          cajero={usuario.nombre}
          etiquetaCajero={etiquetaRol(usuario)}
          diasCambio={cambios ? diasCambio : 0}
          logo={logoNegocio}
          garantias={ultimaVentaParaImprimir.garantias || []}
          vehiculo={ultimaVentaParaImprimir.vehiculo || null}
          provisional={ultimaVentaParaImprimir.provisional || null}
        />
      )}
    </div>
  );
}