import { useState, useEffect, useMemo } from 'react';
import { sinCategoriaCarta } from '../../utils/categoriaCarta';
import { api, API_URL } from '../../api/api';
import './Inventario.css';
import EscanerCodigoBarras from '../../components/EscanerCodigoBarras';
import { confirmar } from '../../utils/confirmar';
import { comprimirImagen } from '../../utils/comprimirImagen';
import { etiquetaUnidad, opcionesUnidad } from '../../utils/unidades';
import { AFECTACIONES, etiquetaAfectacion } from '../../utils/igv';
import CategoriasIgv from './CategoriasIgv';
import FormularioModelo, { ConvertirEnModelo } from './FormularioModelo';
import ImportarProductos from './ImportarProductos';
import ImportarPresentaciones from './ImportarPresentaciones';
import IngresoRapido from './IngresoRapido';
import CargarImagenes from './CargarImagenes';
import { TIPO_XLSX, escribirXlsx } from '../../utils/hojas';
import { descargarArchivo } from '../../utils/pdfTicket';
import { fechaCorta, hoyLima } from '../../utils/formato';
import { agruparPorModelo, etiquetaVariante, rangoPrecio } from '../../utils/variantes';
import OpcionesDeVenta from '../../components/OpcionesDeVenta';
import { OPCIONES_VACIAS, formularioAOpciones, opcionesAFormulario } from '../../utils/presentaciones';
import FichaMedicamento from './FichaMedicamento';
import { libroPlantilla } from '../../utils/plantillaExcel';
import { estiloCategoria } from '../../utils/altoContraste';
import { filasParaExportar, plantillaProductos } from '../../utils/plantillasProductos';
import {
  FICHA_VACIA,
  etiquetaCondicion,
  fichaAFormulario,
  fichaCoincide,
  formularioAFicha,
  mapaFichas,
  resumenFicha,
  textoPlano,
} from '../../utils/medicamentos';
import FichaRepuesto from './FichaRepuesto';
import { esRespaldoLavanderia } from '../../utils/textosEncargos';
import PreciosVentaCampos, { PreciosCelda } from './PreciosVentaCampos';
import { useFormPreciosVenta } from '../../utils/tresPrecios';
import FichaLibro from './FichaLibro';
import EquivalentesCampo from './EquivalentesCampo';
import { anchosRepuestos, columnasExtra, filaRepuesto, titulosRepuestos } from '../../utils/excelRepuestos';
import { codigosEquivalentes, equivalentesElegidos, textoCodigosEquivalentes, useFormEquivalentes } from '../../utils/equivalentes';
import { resumenLibro, textoLibro, useFormLibro, valoresDe } from '../../utils/libros';
import { coincidenTodas, palabrasDeBusqueda } from '../../utils/repuestos';
import {
  FICHA_REPUESTO_VACIA,
  compatibilidadCoincide,
  compatibilidadesAFormulario,
  fichaRepuestoCoincide,
  formularioACompatibilidades,
  formularioARepuesto,
  mapaCompatibilidades,
  mapaPorProducto,
  marcasYModelos,
  repuestoAFormulario,
  resumenRepuesto,
  textoCompatibilidad,
} from '../../utils/repuestos';

const FORM_VACIO = {
  codigo: '',
  nombre: '',
  descripcion: '',
  precio: '',
  stock: '',
  stock_minimo: '5',
  unidad_medida: 'UNIDAD',
  categoria_id: '',
  lleva_vencimiento: false,
  precio_compra: '',
  controla_stock: true,
  // 'HEREDAR' = el IGV de su categoría; o GRAVADO / EXONERADO / INAFECTO.
  afectacion_igv: 'HEREDAR',
};

// Stock bajo solo aplica a productos que controlan stock (un café
// preparado al momento no tiene stock que reponer).
const tieneStockBajo = (p) => p.controla_stock !== false && p.stock <= p.stock_minimo;
// Para el reporte de ganancias: productos con stock que no dicen cuánto costaron.
const sinPrecioCompra = (p) => p.controla_stock !== false && !(p.precio_compra > 0);

// Un modelo (módulo "Tallas y colores"): una fila con el resumen y, al
// desplegarla, una fila por cada talla y color con su código, precio y stock.
function FilasModelo({ grupo, abierto, onAlternar, onEditar }) {
  return (
    <>
      <tr className="inv-fila-modelo">
        <td>
          {grupo.imagen_url ? (
            <img className="inv-miniatura" src={`${API_URL}${grupo.imagen_url}`} alt={grupo.nombre} />
          ) : (
            <div className="inv-miniatura inv-miniatura-vacia">👕</div>
          )}
        </td>
        <td>{grupo.variantes.length === 1 ? grupo.variantes[0].codigo : `${grupo.variantes.length} códigos`}</td>
        <td>
          <span className="inv-modelo-nombre">{grupo.nombre}</span>
          <div className="inv-modelo-tallas">
            {grupo.variantes.map((v) => (
              <span key={v.id} className={`inv-modelo-talla${v.stock <= 0 ? ' agotada' : ''}`} title={`Stock: ${v.stock}`}>
                {etiquetaVariante(v)}
              </span>
            ))}
          </div>
          <button type="button" className="inv-modelo-ver" onClick={onAlternar} aria-expanded={abierto}>
            {abierto ? 'Ocultar tallas ▴' : 'Ver precio y stock por talla ▾'}
          </button>
        </td>
        <td><span className="cat-color" style={estiloCategoria(grupo.categoria_nombre)}>{grupo.categoria_nombre || '—'}</span></td>
        <td>{rangoPrecio(grupo)}</td>
        <td className={grupo.conStockBajo > 0 ? 'inv-stock-bajo' : ''}>
          {grupo.stockTotal} {grupo.conStockBajo > 0 && '⚠'}
        </td>
        <td>{etiquetaUnidad(grupo.unidad_medida)}</td>
        <td>
          <button className="inv-boton-editar" onClick={onEditar}>
            Editar
          </button>
        </td>
      </tr>
      {abierto &&
        grupo.variantes.map((v) => (
          <tr key={v.id} className={`inv-fila-variante${tieneStockBajo(v) ? ' inv-fila-alerta' : ''}`}>
            <td />
            <td>{v.codigo}</td>
            <td>{etiquetaVariante(v)}</td>
            <td />
            <td>S/ {v.precio.toFixed(2)}</td>
            <td className={tieneStockBajo(v) ? 'inv-stock-bajo' : ''}>
              {v.stock} {tieneStockBajo(v) && '⚠'}
            </td>
            <td />
            <td />
          </tr>
        ))}
    </>
  );
}

// Las unidades que se ofrecen son las que el negocio activó en
// Configuración → Unidades (el catálogo completo está en utils/unidades.js).

// servicios: el negocio tiene el módulo "Servicios y venta sin stock".
// etiquetas: nombres propios del rubro ("Carta" en un restaurante).
// esAdmin: solo el administrador cambia el IGV de categorías y productos.
// variantes: el negocio tiene el módulo "Tallas y colores" (ropa y calzado):
// los productos de un mismo modelo se muestran juntos y se crean de una vez.
// Apagado, esta pantalla es la de siempre.
// ganancias: el negocio tiene el módulo "Reporte de ganancias": el precio de
// compra pasa a ser obligatorio y se muestra el costo promedio. Apagado, el
// precio de compra sigue siendo opcional, como siempre.
// verSinPrecio: abrir ya filtrado por "sin precio de compra" (desde Reportes).
export default function Inventario({
  servicios = false,
  etiquetas = {},
  esAdmin = false,
  variantes = false,
  ganancias = false,
  // Módulo "Precio de compra en Productos": columna P. compra para todos los usuarios.
  costoEnLista = false,
  verSinPrecio = false,
  onSinPrecioVisto,
  // Módulos "Presentaciones" y "Precio por mayor": su sección en el formulario.
  presentaciones = false,
  precioMayor = false,
  // Módulo "Ficha del medicamento" (farmacia): su sección en el formulario,
  // el principio activo bajo el nombre y la búsqueda por principio activo.
  fichaMedicamento = false,
  // Módulo "3 precios de venta": Precio 2 y 3 en el formulario.
  tresPrecios = false,
  // Librería: ficha del libro (autor, editorial, serie, año, edición).
  fichaLibro = false,
  // Repuestos: equivalentes elegidos por el dueño (sección en el formulario y
  // debajo de cada producto en la lista).
  equivalentes = false,
  // Lubricentro / Repuestos: ficha del repuesto (marca, n.° de parte,
  // códigos alternos, ubicación, garantía) y vehículos compatibles.
  fichaRepuesto = false,
  compatibilidad = false,
  // Módulo Catálogo: una foto 2 por producto (en el Catálogo se pasa con puntitos).
  catalogo = false,
  // Módulo "Ingreso rápido": productos nuevos o para reponer sin elegir proveedor.
  ingresoRapido: conIngresoRapido = false,
}) {
  const conOpcionesVenta = presentaciones || precioMayor;
  const preciosVenta = useFormPreciosVenta(tresPrecios);
  const libro = useFormLibro(fichaLibro);
  const eqv = useFormEquivalentes(equivalentes);
  // producto_id -> ficha del repuesto / [compatibilidades] (solo con sus módulos).
  const [repuestos, setRepuestos] = useState(() => new Map());
  const [compatibilidades, setCompatibilidades] = useState(() => new Map());
  // Campos del formulario y cómo estaban al abrirlo (JSON), para guardar solo si cambiaron.
  const [repuestoForm, setRepuestoForm] = useState(FICHA_REPUESTO_VACIA);
  const [repuestoOriginal, setRepuestoOriginal] = useState(JSON.stringify(FICHA_REPUESTO_VACIA));
  const [compatForm, setCompatForm] = useState([]);
  const [compatOriginal, setCompatOriginal] = useState('[]');
  // producto_id -> ficha (solo con el módulo).
  const [fichas, setFichas] = useState(() => new Map());
  // Campos de la ficha en el formulario y la ficha que tenía al abrirlo
  // (JSON, para guardar solo si cambió; null = no se pudo leer).
  const [fichaForm, setFichaForm] = useState(FICHA_VACIA);
  const [fichaOriginal, setFichaOriginal] = useState(JSON.stringify(FICHA_VACIA));
  const [productos, setProductos] = useState([]);
  const [categorias, setCategorias] = useState([]);
  // Ingreso rápido: productos nuevos o para reponer, sin elegir proveedor.
  const [ingresoRapido, setIngresoRapido] = useState(false);
  const [busqueda, setBusqueda] = useState('');
  const [filtroCategoria, setFiltroCategoria] = useState('');
  const [soloStockBajo, setSoloStockBajo] = useState(false);
  const [soloSinPrecio, setSoloSinPrecio] = useState(ganancias && verSinPrecio);
  // Costo promedio de cada producto (módulo de ganancias): { id: costo }
  const [costos, setCostos] = useState({});
  // Productos desactivados ("archivados" porque ya tenían ventas o compras):
  // se ven aparte y se pueden reactivar.
  const [desactivados, setDesactivados] = useState([]);
  // Unidades activas del negocio (null = aún no llegan: se usan las de siempre).
  const [unidadesActivas, setUnidadesActivas] = useState(null);
  const [verCategorias, setVerCategorias] = useState(false);
  const [verDesactivados, setVerDesactivados] = useState(false);
  const [cargando, setCargando] = useState(true);

  const [mostrarForm, setMostrarForm] = useState(false);
  // Repuestos: solo el administrador. Con el módulo, cualquier usuario que entre a Productos.
  const verCosto = (fichaRepuesto && esAdmin) || costoEnLista;
  // Repuestos: lo que se usa poco del formulario va tras "Ver más opciones".
  const [masOpciones, setMasOpciones] = useState(false);
  const [editandoId, setEditandoId] = useState(null);
  const [form, setForm] = useState(FORM_VACIO);
  // Presentaciones y precios por mayor del producto (filas del formulario) y
  // cómo llegaron, para guardarlas solo si cambiaron. null = no se pudieron leer.
  const [opcionesVenta, setOpcionesVenta] = useState(OPCIONES_VACIAS);
  const [opcionesVentaOriginal, setOpcionesVentaOriginal] = useState(JSON.stringify(OPCIONES_VACIAS));
  const [guardando, setGuardando] = useState(false);
  const [mensaje, setMensaje] = useState(null);

  const [imagenArchivo, setImagenArchivo] = useState(null);
  const [imagenPreview, setImagenPreview] = useState(null);
  // Foto 2 (módulo Catálogo): producto_id -> url, y lo elegido en el formulario.
  const [fotos2, setFotos2] = useState(() => new Map());
  const [imagen2Archivo, setImagen2Archivo] = useState(null);
  const [imagen2Preview, setImagen2Preview] = useState(null);
  const [quitarFoto2, setQuitarFoto2] = useState(false);

  const [loteInicialCantidad, setLoteInicialCantidad] = useState('');
  const [loteInicialFecha, setLoteInicialFecha] = useState('');
  const [loteInicialNumero, setLoteInicialNumero] = useState('');
  // Al editar: stock sin lote de un producto que aún no es perecible. Si se
  // marca perecible, ese stock entra como un lote con su vencimiento (si no,
  // dejaría de venderse: el stock de un perecible es la suma de sus lotes).
  const [stockSinLote, setStockSinLote] = useState(0);

  const [lotesProducto, setLotesProducto] = useState([]);
  const [cargandoLotes, setCargandoLotes] = useState(false);
  const [nuevoLoteCantidad, setNuevoLoteCantidad] = useState('');
  const [nuevoLoteFecha, setNuevoLoteFecha] = useState('');
  const [nuevoLoteNumero, setNuevoLoteNumero] = useState('');
  // A quién se vendió un lote (solo administrador): { lote_id, cargando, datos, error }.
  const [ventasLote, setVentasLote] = useState(null);
  const [agregandoLote, setAgregandoLote] = useState(false);

  // --- Crear categoría nueva, sin salir del formulario de producto ---
  const [mostrarNuevaCategoria, setMostrarNuevaCategoria] = useState(false);
  const [nombreNuevaCategoria, setNombreNuevaCategoria] = useState('');
  const [creandoCategoria, setCreandoCategoria] = useState(false);

  // --- Escáner de código de barras (modo una sola lectura) ---
  const [escanerCodigoAbierto, setEscanerCodigoAbierto] = useState(false);

  // --- Tallas y colores: formulario del modelo y modelos desplegados ---
  const [modeloForm, setModeloForm] = useState(null);
  // Importar productos desde Excel o CSV (solo el administrador).
  const [importando, setImportando] = useState(false);
  // Módulo PRESENTACIONES: cargar six packs, cajas... desde un Excel.
  const [importandoPresentaciones, setImportandoPresentaciones] = useState(false);
  // Cargar muchas fotos de una vez (nombradas con el código del producto).
  const [cargandoImagenes, setCargandoImagenes] = useState(false);
  const [modelosAbiertos, setModelosAbiertos] = useState(() => new Set());

  const cargarTodo = () => {
    setCargando(true);
    Promise.all([api.productos(), api.categorias()])
      .then(([p, c]) => {
        // Los platos de la carta del día se manejan en "Carta de hoy". Los
        // respaldos de las prendas escritas en una orden de lavado son de uso
        // interno (otro negocio no los tiene).
        setProductos(p.filter((x) => !x.carta_dia && !esRespaldoLavanderia(x)));
        setCategorias(sinCategoriaCarta(c, p));
      })
      .catch((e) => setMensaje({ tipo: 'error', texto: e.message }))
      .finally(() => setCargando(false));
    // Aparte y sin bloquear: si fallara, el inventario igual se muestra.
    api.productosDesactivados().then(setDesactivados).catch(() => setDesactivados([]));
    api.unidades().then((u) => setUnidadesActivas(u.activas)).catch(() => {});
    if (fichaMedicamento) {
      api
        .medicamentosFichas()
        .then((lista) => setFichas(mapaFichas(lista)))
        .catch(() => {});
    }
    if (catalogo) {
      api
        .productoFotosExtra()
        .then((lista) => setFotos2(new Map(lista.filter((f) => f.orden === 2).map((f) => [f.producto_id, f.url]))))
        .catch(() => {});
    }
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
    if (ganancias) {
      api
        .gananciasCostos()
        .then((lista) => setCostos(Object.fromEntries(lista.map((c) => [c.producto_id, c.costo_promedio]))))
        .catch(() => {});
    }
  };

  useEffect(() => {
    cargarTodo();
    // El pedido de abrir filtrado ya se atendió: la próxima vez se abre normal.
    if (verSinPrecio) onSinPrecioVisto?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const productosFiltrados = useMemo(() => {
    let lista = verDesactivados ? desactivados : productos;
    if (busqueda.trim()) {
      const q = busqueda.trim().toLowerCase();
      // El código también en minúsculas: antes "M63" no se encontraba (se
      // comparaba "M63" con "m63") y solo aparecían los códigos de puros números.
      const plano = textoPlano(q);
      lista = lista.filter(
        (p) =>
          p.nombre.toLowerCase().includes(q) ||
          String(p.codigo || '').toLowerCase().includes(q) ||
          // Farmacia: también por principio activo o laboratorio.
          (fichaMedicamento && fichaCoincide(fichas.get(p.id), plano)) ||
          // Lubricentro: por marca, n.° de parte, código alterno o vehículo.
          (fichaRepuesto && fichaRepuestoCoincide(repuestos.get(p.id), plano)) ||
          (compatibilidad && compatibilidadCoincide(compatibilidades.get(p.id), plano)) ||
          // Lubricentro: por palabras ("trapecio aveo", "SAIL.") en nombre, código,
          // descripción (el vehículo), marca o n.° de parte.
          ((fichaRepuesto || compatibilidad) &&
            coincidenTodas(palabrasDeBusqueda(q), p.nombre, p.codigo, p.descripcion, fichaRepuesto && resumenRepuesto(repuestos.get(p.id)))) ||
          // Librería: por palabras en título, código (ISBN), autor, editorial o serie.
          (fichaLibro && coincidenTodas(palabrasDeBusqueda(q), p.nombre, p.codigo, textoLibro(libro.mapa.get(p.id))))
      );
    }
    if (filtroCategoria) {
      lista = lista.filter((p) => String(p.categoria_id) === filtroCategoria);
    }
    if (soloStockBajo && !verDesactivados) {
      lista = lista.filter(tieneStockBajo);
    }
    if (soloSinPrecio && !verDesactivados) {
      lista = lista.filter(sinPrecioCompra);
    }
    return lista;
  }, [productos, desactivados, verDesactivados, busqueda, filtroCategoria, soloStockBajo, soloSinPrecio, fichaMedicamento, fichas,
      fichaRepuesto, repuestos, compatibilidad, compatibilidades, fichaLibro, libro.mapa]);

  // Marcas de repuesto y vehículos ya usados, para sugerirlos al escribir.
  const marcasRepuesto = useMemo(
    () => [...new Set([...repuestos.values()].map((f) => f.marca).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es')),
    [repuestos]
  );
  const vehiculosUsados = useMemo(() => marcasYModelos(compatibilidades), [compatibilidades]);

  // Principios activos ya usados, para sugerirlos al escribir una ficha.
  const principiosUsados = useMemo(
    () => [...new Set([...fichas.values()].map((f) => f.principio_activo))].sort((a, b) => a.localeCompare(b, 'es')),
    [fichas]
  );

  // Con tallas y colores, las tallas de un modelo van en una sola fila.
  // Equivalentes: producto por id, para mostrar sus códigos en la lista.
  const productoPorId = useMemo(() => new Map(productos.map((x) => [x.id, x])), [productos]);

  const filasTabla = useMemo(
    () => (variantes && !verDesactivados ? agruparPorModelo(productosFiltrados) : productosFiltrados),
    [variantes, verDesactivados, productosFiltrados]
  );
  // El modelo completo (aunque el buscador solo muestre algunas tallas).
  const modeloCompleto = (modeloId) => agruparPorModelo(productos).find((g) => g.esModelo && g.modelo_id === modeloId);

  const alternarModelo = (modeloId) => {
    setModelosAbiertos((prev) => {
      const siguiente = new Set(prev);
      if (siguiente.has(modeloId)) siguiente.delete(modeloId);
      else siguiente.add(modeloId);
      return siguiente;
    });
  };

  const reactivarProducto = async (p) => {
    const confirmado = await confirmar({
      titulo: `¿Reactivar "${p.nombre}"?`,
      mensaje: 'Volverá a aparecer en el POS y en el inventario con su mismo código, precio, stock e historial.',
      textoConfirmar: 'Reactivar',
      tipo: 'normal',
      icono: 'reactivar',
    });
    if (!confirmado) return;
    try {
      await api.productoReactivar(p.id);
      setMensaje({ tipo: 'exito', texto: `"${p.nombre}" reactivado. Ya aparece en el POS.` });
      cargarTodo();
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
    }
  };

  const abrirNuevo = () => {
    setEditandoId(null);
    setForm(FORM_VACIO);
    setFichaForm(FICHA_VACIA);
    setFichaOriginal(JSON.stringify(FICHA_VACIA));
    setRepuestoForm(FICHA_REPUESTO_VACIA);
    setRepuestoOriginal(JSON.stringify(FICHA_REPUESTO_VACIA));
    preciosVenta.abrir(null);
    libro.abrir(null);
    eqv.abrir(null);
    setCompatForm([]);
    setCompatOriginal('[]');
    setOpcionesVenta(OPCIONES_VACIAS);
    setOpcionesVentaOriginal(JSON.stringify(OPCIONES_VACIAS));
    setLoteInicialCantidad('');
    setLoteInicialFecha('');
    setLoteInicialNumero('');
    setStockSinLote(0);
    setVentasLote(null);
    setLotesProducto([]);
    setImagenArchivo(null);
    setImagenPreview(null);
    setImagen2Archivo(null);
    setImagen2Preview(null);
    setQuitarFoto2(false);
    setMensaje(null);
    setMostrarNuevaCategoria(false);
    setNombreNuevaCategoria('');
    setMostrarForm(true);
  };

  const abrirEdicion = (p) => {
    setEditandoId(p.id);
    setForm({
      codigo: p.codigo,
      nombre: p.nombre,
      descripcion: p.descripcion || '',
      precio: String(p.precio),
      stock: String(p.stock),
      stock_minimo: String(p.stock_minimo),
      unidad_medida: p.unidad_medida,
      categoria_id: String(p.categoria_id),
      lleva_vencimiento: p.lleva_vencimiento,
      precio_compra: String(p.precio_compra || ''),
      controla_stock: p.controla_stock !== false,
      afectacion_igv: p.afectacion_propia || 'HEREDAR',
    });
    setStockSinLote(!p.lleva_vencimiento && p.controla_stock !== false && p.stock > 0 ? p.stock : 0);
    setLoteInicialCantidad('');
    setLoteInicialFecha('');
    setLoteInicialNumero('');
    setImagenArchivo(null);
    setImagenPreview(p.imagen_url ? `${API_URL}${p.imagen_url}?t=${Date.now()}` : null);
    setImagen2Archivo(null);
    setImagen2Preview(fotos2.get(p.id) ? `${API_URL}${fotos2.get(p.id)}` : null);
    setQuitarFoto2(false);
    setMensaje(null);
    setMostrarNuevaCategoria(false);
    setNombreNuevaCategoria('');
    setMostrarForm(true);

    if (p.lleva_vencimiento) {
      cargarLotes(p.id);
    } else {
      setLotesProducto([]);
    }

    setOpcionesVenta(OPCIONES_VACIAS);
    setOpcionesVentaOriginal(JSON.stringify(OPCIONES_VACIAS));
    if (conOpcionesVenta) {
      api
        .presentacionesProducto(p.id)
        .then((respuesta) => {
          const filas = opcionesAFormulario(respuesta);
          setOpcionesVenta(filas);
          setOpcionesVentaOriginal(JSON.stringify(formularioAOpciones(filas)));
        })
        .catch(() => setOpcionesVentaOriginal(null));
    }

    // La ficha ya está en memoria (se cargó con la lista).
    const campos = fichaAFormulario(fichas.get(p.id));
    setFichaForm(campos);
    setFichaOriginal(JSON.stringify(campos));
    // Lubricentro: también en memoria.
    const camposRepuesto = repuestoAFormulario(repuestos.get(p.id));
    setRepuestoForm(camposRepuesto);
    setRepuestoOriginal(JSON.stringify(camposRepuesto));
    preciosVenta.abrir(p.id);
    libro.abrir(p.id);
    eqv.abrir(p.id);
    const filasCompat = compatibilidadesAFormulario(compatibilidades.get(p.id));
    setCompatForm(filasCompat);
    setCompatOriginal(JSON.stringify(filasCompat));
  };

  const cargarLotes = (productoId) => {
    setCargandoLotes(true);
    api
      .lotesDeProducto(productoId)
      .then(setLotesProducto)
      .catch(() => setLotesProducto([]))
      .finally(() => setCargandoLotes(false));
  };

  const verVentasLote = (loteId) => {
    if (ventasLote?.lote_id === loteId) {
      setVentasLote(null);
      return;
    }
    setVentasLote({ lote_id: loteId, cargando: true });
    api
      .lotesVentas(loteId)
      .then((datos) => setVentasLote((v) => (v?.lote_id === loteId ? { lote_id: loteId, datos } : v)))
      .catch((e) => setVentasLote((v) => (v?.lote_id === loteId ? { lote_id: loteId, error: e.message } : v)));
  };

  const cerrarForm = () => {
    setMostrarForm(false);
    setMasOpciones(false);
    setEditandoId(null);
    setForm(FORM_VACIO);
    setLotesProducto([]);
    setLoteInicialCantidad('');
    setLoteInicialFecha('');
    setLoteInicialNumero('');
    setVentasLote(null);
    setImagenArchivo(null);
    setImagenPreview(null);
    setImagen2Archivo(null);
    setImagen2Preview(null);
    setQuitarFoto2(false);
    setMostrarNuevaCategoria(false);
    setNombreNuevaCategoria('');
  };

  const cambiarCampo = (campo, valor) => {
    setForm((f) => ({ ...f, [campo]: valor }));
  };

  const crearCategoriaNueva = async () => {
    if (!nombreNuevaCategoria.trim()) {
      setMensaje({ tipo: 'error', texto: 'Escribe un nombre para la categoría.' });
      return;
    }
    setCreandoCategoria(true);
    try {
      const nueva = await api.categoriaCrear({ nombre: nombreNuevaCategoria.trim() });
      const categoriasActualizadas = await api.categorias();
      setCategorias(sinCategoriaCarta(categoriasActualizadas, productos));
      cambiarCampo('categoria_id', String(nueva.id));
      setMostrarNuevaCategoria(false);
      setNombreNuevaCategoria('');
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
    } finally {
      setCreandoCategoria(false);
    }
  };

  const manejarSeleccionImagen = (e) => {
    const archivo = e.target.files?.[0];
    if (!archivo) return;
    if (!archivo.type.startsWith('image/')) {
      setMensaje({ tipo: 'error', texto: 'El archivo debe ser una imagen.' });
      return;
    }
    setImagenArchivo(archivo);
    setImagenPreview(URL.createObjectURL(archivo));
  };

  const manejarSeleccionImagen2 = (e) => {
    const archivo = e.target.files?.[0];
    e.target.value = '';
    if (!archivo) return;
    if (!archivo.type.startsWith('image/')) {
      setMensaje({ tipo: 'error', texto: 'El archivo debe ser una imagen.' });
      return;
    }
    setImagen2Archivo(archivo);
    setImagen2Preview(URL.createObjectURL(archivo));
    setQuitarFoto2(false);
  };

  const quitarImagen2 = () => {
    setImagen2Archivo(null);
    setImagen2Preview(null);
    // Solo hay algo que borrar en el servidor si el producto ya tenía foto 2.
    setQuitarFoto2(Boolean(editandoId && fotos2.has(editandoId)));
  };

  const agregarLoteAProductoExistente = async () => {
    if (!nuevoLoteCantidad || !nuevoLoteFecha) {
      setMensaje({ tipo: 'error', texto: 'Completa cantidad y fecha de vencimiento del lote.' });
      return;
    }
    setAgregandoLote(true);
    try {
      await api.loteCrear({
        producto_id: editandoId,
        cantidad: parseFloat(nuevoLoteCantidad),
        fecha_vencimiento: nuevoLoteFecha,
        numero_lote: nuevoLoteNumero.trim() || null,
      });
      setNuevoLoteCantidad('');
      setNuevoLoteFecha('');
      setNuevoLoteNumero('');
      cargarLotes(editandoId);
      cargarTodo();
      setMensaje({ tipo: 'exito', texto: 'Lote agregado.' });
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
    } finally {
      setAgregandoLote(false);
    }
  };

  const validarYGuardar = async () => {
    setMensaje(null);
    if (!form.codigo.trim() || !form.nombre.trim() || !form.categoria_id) {
      setMensaje({ tipo: 'error', texto: 'Código, nombre y categoría son obligatorios.' });
      return;
    }
    const precio = parseFloat(form.precio);
    if (isNaN(precio) || precio <= 0) {
      setMensaje({ tipo: 'error', texto: 'El precio debe ser mayor a 0.' });
      return;
    }

    // Preparado al momento (cafetería): no pide stock.
    const sinControlStock = servicios && !form.controla_stock;

    // Reporte de ganancias encendido: el precio de compra es obligatorio.
    if (ganancias && !sinControlStock && !(parseFloat(form.precio_compra) > 0)) {
      setMensaje({
        tipo: 'error',
        texto: 'Falta el precio de compra: con el reporte de ganancias activo es obligatorio (lo que te cuesta, con IGV).',
      });
      return;
    }

    if (sinControlStock) {
      // nada que validar
    } else if (!form.lleva_vencimiento) {
      const stock = parseFloat(form.stock);
      if (isNaN(stock) || stock < 0) {
        setMensaje({ tipo: 'error', texto: 'El stock no puede ser negativo.' });
        return;
      }
    } else if (!editandoId) {
      if (!loteInicialCantidad || !loteInicialFecha) {
        setMensaje({
          tipo: 'error',
          texto: 'Como es perecible, indica la cantidad y fecha de vencimiento del primer lote.',
        });
        return;
      }
    } else if (stockSinLote > 0 && !loteInicialFecha) {
      setMensaje({
        tipo: 'error',
        texto: `Ahora es perecible: indica el vencimiento de las ${stockSinLote} unidades que ya tiene en stock.`,
      });
      return;
    }

    // Un medicamento siempre lleva lote y vencimiento (no se vende vencido).
    if (fichaMedicamento && fichaForm.es_medicamento && !sinControlStock && !form.lleva_vencimiento) {
      setMensaje({
        tipo: 'error',
        texto: 'Es medicamento: marca "Es perecible" para controlar sus lotes y su vencimiento.',
      });
      return;
    }

    // Presentaciones y precio por mayor: se revisan antes de guardar nada.
    const opcionesAGuardar = conOpcionesVenta ? formularioAOpciones(opcionesVenta) : null;
    if (opcionesAGuardar?.error) {
      setMensaje({ tipo: 'error', texto: opcionesAGuardar.error });
      return;
    }
    // Ficha del medicamento: también se revisa antes de guardar nada.
    const fichaCambio = fichaMedicamento && JSON.stringify(fichaForm) !== fichaOriginal;
    const fichaAGuardar = fichaCambio ? formularioAFicha(fichaForm) : null;
    if (fichaAGuardar?.error) {
      setMensaje({ tipo: 'error', texto: fichaAGuardar.error });
      return;
    }
    // Ficha del repuesto y vehículos compatibles: igual, antes de guardar nada.
    const repuestoAGuardar =
      fichaRepuesto && JSON.stringify(repuestoForm) !== repuestoOriginal ? formularioARepuesto(repuestoForm) : null;
    if (repuestoAGuardar?.error) {
      setMensaje({ tipo: 'error', texto: repuestoAGuardar.error });
      return;
    }
    const compatAGuardar =
      compatibilidad && JSON.stringify(compatForm) !== compatOriginal ? formularioACompatibilidades(compatForm) : null;
    if (compatAGuardar?.error) {
      setMensaje({ tipo: 'error', texto: compatAGuardar.error });
      return;
    }
    const libroAGuardar = libro.paraGuardar();
    if (libroAGuardar?.error) {
      setMensaje({ tipo: 'error', texto: libroAGuardar.error });
      return;
    }
    const preciosAGuardar = preciosVenta.paraGuardar();
    if (preciosAGuardar?.error) {
      setMensaje({ tipo: 'error', texto: preciosAGuardar.error });
      return;
    }

    const payload = {
      codigo: form.codigo.trim(),
      nombre: form.nombre.trim(),
      descripcion: form.descripcion.trim() || null,
      precio,
      stock: form.lleva_vencimiento ? 0 : sinControlStock ? parseFloat(form.stock) || 0 : parseFloat(form.stock),
      stock_minimo: parseFloat(form.stock_minimo) || 0,
      unidad_medida: form.unidad_medida,
      categoria_id: parseInt(form.categoria_id, 10),
      lleva_vencimiento: sinControlStock ? false : form.lleva_vencimiento,
      precio_compra: form.precio_compra ? parseFloat(form.precio_compra) : 0,
      // Solo se manda con el módulo de servicios; sin él el backend
      // deja el valor que ya tenía (controla stock, como siempre).
      ...(servicios ? { controla_stock: form.controla_stock } : {}),
    };

    setGuardando(true);
    try {
      let idParaImagen = editandoId;

      if (editandoId) {
        await api.productoActualizar(editandoId, payload);
        // Pasó a perecible con stock: ese stock entra como su primer lote.
        if (form.lleva_vencimiento && !sinControlStock && stockSinLote > 0) {
          await api.loteCrear({
            producto_id: editandoId,
            cantidad: stockSinLote,
            fecha_vencimiento: loteInicialFecha,
            numero_lote: loteInicialNumero.trim() || null,
          });
          setStockSinLote(0);
        }
      } else {
        const creado = await api.productoCrear(payload);
        idParaImagen = creado.producto_id;
        if (form.lleva_vencimiento && !sinControlStock && creado.producto_id) {
          await api.loteCrear({
            producto_id: creado.producto_id,
            cantidad: parseFloat(loteInicialCantidad),
            fecha_vencimiento: loteInicialFecha,
            numero_lote: loteInicialNumero.trim() || null,
          });
        }
      }

      // IGV propio del producto (solo el administrador, y solo si cambió).
      if (esAdmin && idParaImagen) {
        const anterior = editandoId ? productos.find((x) => x.id === editandoId)?.afectacion_propia || 'HEREDAR' : 'HEREDAR';
        if (form.afectacion_igv !== anterior) {
          try {
            await api.productoIgv(idParaImagen, form.afectacion_igv);
          } catch (e) {
            setEditandoId(idParaImagen);
            setMensaje({ tipo: 'error', texto: `Producto guardado, pero no se pudo cambiar su IGV (${e.message}).` });
            cargarTodo();
            return;
          }
        }
      }

      // Presentaciones y precio por mayor (solo si cambiaron).
      if (
        opcionesAGuardar &&
        idParaImagen &&
        opcionesVentaOriginal !== null &&
        JSON.stringify(opcionesAGuardar) !== opcionesVentaOriginal
      ) {
        try {
          await api.presentacionesGuardar(idParaImagen, opcionesAGuardar);
          setOpcionesVentaOriginal(JSON.stringify(opcionesAGuardar));
        } catch (e) {
          setEditandoId(idParaImagen);
          setMensaje({
            tipo: 'error',
            texto: `Producto guardado, pero no se pudieron guardar sus presentaciones o precios por mayor (${e.message}). Toca Guardar para intentarlo de nuevo.`,
          });
          cargarTodo();
          return;
        }
      }

      // Ficha del medicamento (solo si cambió).
      if (fichaAGuardar && idParaImagen) {
        try {
          if (fichaAGuardar.quitar) {
            if (editandoId && fichas.has(editandoId)) await api.fichaQuitar(idParaImagen);
          } else {
            await api.fichaGuardar(idParaImagen, fichaAGuardar.ficha);
          }
          setFichaOriginal(JSON.stringify(fichaForm));
        } catch (e) {
          setEditandoId(idParaImagen);
          setMensaje({
            tipo: 'error',
            texto: `Producto guardado, pero no se pudo guardar su ficha de medicamento (${e.message}). Toca Guardar para intentarlo de nuevo.`,
          });
          cargarTodo();
          return;
        }
      }

      // Ficha del repuesto y vehículos compatibles (solo si cambiaron).
      if ((repuestoAGuardar || compatAGuardar) && idParaImagen) {
        try {
          if (repuestoAGuardar?.quitar) {
            if (editandoId && repuestos.has(editandoId)) await api.repuestoQuitar(idParaImagen);
          } else if (repuestoAGuardar) {
            await api.repuestoGuardar(idParaImagen, repuestoAGuardar.ficha);
          }
          if (repuestoAGuardar) setRepuestoOriginal(JSON.stringify(repuestoForm));
          if (compatAGuardar) {
            await api.compatibilidadGuardar(idParaImagen, compatAGuardar.lista);
            setCompatOriginal(JSON.stringify(compatForm));
          }
        } catch (e) {
          setEditandoId(idParaImagen);
          setMensaje({
            tipo: 'error',
            texto: `Producto guardado, pero no se pudo guardar su ficha de repuesto o sus vehículos compatibles (${e.message}). Toca Guardar para intentarlo de nuevo.`,
          });
          cargarTodo();
          return;
        }
      }

      // Precio 2 y 3 (solo si cambiaron).
      if (preciosAGuardar && idParaImagen) {
        try {
          await preciosVenta.guardar(idParaImagen, preciosAGuardar);
        } catch (e) {
          setEditandoId(idParaImagen);
          setMensaje({
            tipo: 'error',
            texto: `Producto guardado, pero no se pudieron guardar su Precio 2 y Precio 3 (${e.message}). Toca Guardar para intentarlo de nuevo.`,
          });
          cargarTodo();
          return;
        }
      }

      // Ficha del libro (solo si cambió).
      if (libroAGuardar && idParaImagen) {
        try {
          await libro.guardar(idParaImagen, libroAGuardar);
        } catch (e) {
          setEditandoId(idParaImagen);
          setMensaje({
            tipo: 'error',
            texto: `Producto guardado, pero no se pudo guardar su ficha de libro (${e.message}). Toca Guardar para intentarlo de nuevo.`,
          });
          cargarTodo();
          return;
        }
      }

      // Equivalentes (solo si cambiaron).
      if (eqv.cambiaron() && idParaImagen) {
        try {
          await eqv.guardar(idParaImagen);
        } catch (e) {
          setEditandoId(idParaImagen);
          setMensaje({
            tipo: 'error',
            texto: `Producto guardado, pero no se pudieron guardar sus equivalentes (${e.message}). Toca Guardar para intentarlo de nuevo.`,
          });
          cargarTodo();
          return;
        }
      }

      if (imagenArchivo && idParaImagen) {
        try {
          await api.productoSubirImagen(idParaImagen, await comprimirImagen(imagenArchivo));
        } catch (e) {
          // El producto YA existe: el formulario pasa a "editar" ese mismo
          // producto, así "Guardar" de nuevo solo reintenta la foto y no
          // crea un producto repetido.
          setEditandoId(idParaImagen);
          setMensaje({
            tipo: 'error',
            texto: `Producto guardado, pero la foto no se pudo subir (${e.message}). Toca Guardar para intentarlo de nuevo.`,
          });
          cargarTodo();
          return;
        }
      }

      // Foto 2 (módulo Catálogo): subir la nueva o quitar la que tenía.
      if (catalogo && idParaImagen && (imagen2Archivo || quitarFoto2)) {
        try {
          if (imagen2Archivo) await api.productoSubirFoto2(idParaImagen, await comprimirImagen(imagen2Archivo));
          else await api.productoQuitarFoto2(idParaImagen);
        } catch (e) {
          // Lo demás ya se guardó: "Guardar" de nuevo solo reintenta la foto 2.
          setEditandoId(idParaImagen);
          setImagenArchivo(null);
          setMensaje({
            tipo: 'error',
            texto: `Producto guardado, pero la foto 2 no se pudo ${imagen2Archivo ? 'subir' : 'quitar'} (${e.message}). Toca Guardar para intentarlo de nuevo.`,
          });
          cargarTodo();
          return;
        }
      }

      setMensaje({ tipo: 'exito', texto: editandoId ? 'Producto actualizado.' : 'Producto agregado.' });
      cerrarForm();
      cargarTodo();
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
    } finally {
      setGuardando(false);
    }
  };

  const eliminarOProducto = async (p) => {
    const confirmado = await confirmar({
      titulo: `¿Eliminar "${p.nombre}"?`,
      mensaje: 'Se borrará del inventario. Esta acción no se puede deshacer.',
      textoConfirmar: 'Eliminar',
      icono: 'eliminar',
    });
    if (!confirmado) return false;
    try {
      const resultado = await api.productoEliminar(p.id);
      if (!resultado.success) {
        const desactivar = await confirmar({
          titulo: 'No se puede eliminar',
          mensaje: `"${p.nombre}" ya tiene ventas o compras registradas, por eso no se puede borrar. Si lo desactivas, dejará de aparecer en el POS, pero su historial se conserva.`,
          textoConfirmar: 'Desactivar',
          tipo: 'normal',
          icono: 'aviso',
        });
        if (desactivar) {
          await api.productoDesactivar(p.id);
          setMensaje({ tipo: 'exito', texto: 'Producto desactivado.' });
          cargarTodo();
          return true;
        }
        return false;
      }
      setMensaje({ tipo: 'exito', texto: 'Producto eliminado.' });
      cargarTodo();
      return true;
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
      return false;
    }
  };

  // Repuestos: las mismas columnas que su plantilla (marca, n.° de parte,
  // los 3 precios y equivalentes), para editarlo y volver a importarlo tal cual.
  const exportarRepuestos = () => {
    const opciones = { tresPrecios, equivalentes, extras: columnasExtra(repuestos) };
    const codigoDe = new Map(productos.map((x) => [x.id, String(x.codigo)]));
    const filas = productos.map((p) =>
      filaRepuesto(p, {
        ficha: repuestos.get(p.id),
        extra: preciosVenta.mapa.get(p.id),
        tresPrecios,
        extras: opciones.extras,
        equivalentes: equivalentes ? (eqv.mapa.get(p.id) || []).map((id) => codigoDe.get(id)).filter(Boolean) : null,
      })
    );
    descargarArchivo(
      escribirXlsx([titulosRepuestos(opciones), ...filas], { anchos: anchosRepuestos(opciones) }),
      `Productos-${hoyLima()}.xlsx`,
      { tipo: TIPO_XLSX }
    );
  };

  // Excel con todos los productos activos. Sirve también de plantilla: se
  // edita y se vuelve a importar (los códigos que ya existen se actualizan).
  // Con el mismo formato de la plantilla (colores, soles, fechas, listas): se
  // edita y se vuelve a importar. Lotes en una fila cada uno; blíster y caja.
  const exportarConPlantilla = async () => {
    try {
      const [lotes, opciones] = await Promise.all([
        productos.some((p) => p.lleva_vencimiento) ? api.lotesVigentes() : [],
        presentaciones ? api.opcionesVenta() : null,
      ]);
      const flags = { fichaMedicamento, fichaLibro, presentaciones };
      const filas = filasParaExportar(productos, { ...flags, fichas, libros: libro.mapa, lotes, opciones });
      const datos = plantillaProductos({ ...flags, variantes, categorias, unidadesActivas });
      descargarArchivo(libroPlantilla({ ...datos, filas }), `Productos-${hoyLima()}.xlsx`, { tipo: TIPO_XLSX });
    } catch (e) {
      setMensaje({ tipo: 'error', texto: `No se pudo exportar: ${e.message}` });
    }
  };

  const exportarProductos = () => {
    const conTallas = productos.some((p) => p.modelo_id != null);
    // Sin tallas: con el formato de la plantilla del negocio.
    if (!conTallas) {
      exportarConPlantilla();
      return;
    }
    const titulos = ['Código', 'Nombre', 'Descripción', 'Categoría', 'Unidad', 'Precio de venta', 'Precio de compra', 'Stock', 'Stock mínimo'];
    if (conTallas) titulos.push('Modelo', 'Talla', 'Color');
    const filas = productos.map((p) => {
      const fila = [
        String(p.codigo),
        p.nombre,
        p.descripcion || '',
        p.categoria_nombre || '',
        etiquetaUnidad(p.unidad_medida),
        p.precio,
        p.precio_compra > 0 ? p.precio_compra : '',
        p.controla_stock === false ? '' : p.stock,
        p.stock_minimo,
      ];
      if (conTallas) fila.push(p.modelo_nombre || '', p.talla || '', p.color || '');
      return fila;
    });
    descargarArchivo(escribirXlsx([titulos, ...filas], { anchos: [16, 38, 30, 18, 12, 15, 16, 10, 13, 24, 10, 14] }), `Productos-${hoyLima()}.xlsx`, {
      tipo: TIPO_XLSX,
    });
  };

  const stockBajoCantidad = productos.filter(tieneStockBajo).length;
  const sinPrecioCantidad = ganancias ? productos.filter(sinPrecioCompra).length : 0;

  // Reporte de ganancias: qué pasará con el costo del producto al guardar.
  const ayudaCosto = (() => {
    if (!ganancias || !mostrarForm) return null;
    if (servicios && !form.controla_stock) return { texto: 'En un servicio o producto sin stock el precio de compra es opcional.' };
    const precio = parseFloat(form.precio_compra);
    if (!(precio > 0)) {
      return { falta: true, texto: 'Obligatorio: lo que te cuesta cada unidad, con IGV. Sin él no se puede calcular tu ganancia.' };
    }
    const actual = editandoId ? productos.find((p) => p.id === editandoId) : null;
    if (!actual) {
      return { texto: form.lleva_vencimiento ? 'Los lotes que agregues entran a este precio.' : 'El stock inicial entra a este precio.' };
    }
    const costoHoy = costos[actual.id] ?? (actual.precio_compra > 0 ? actual.precio_compra : null);
    const stockNuevo = parseFloat(form.stock);
    if (!form.lleva_vencimiento && stockNuevo > actual.stock + 1e-9) {
      const entran = stockNuevo - actual.stock;
      const habia = Math.max(actual.stock, 0);
      const promedio = habia > 0 && costoHoy > 0 ? (habia * costoHoy + entran * precio) / (habia + entran) : precio;
      return {
        texto: `Entran ${+entran.toFixed(3)} a S/ ${precio.toFixed(2)} cada una. Revisa que sea lo que pagaste: el costo promedio quedará en S/ ${promedio.toFixed(2)}.`,
      };
    }
    if (Math.abs(precio - (actual.precio_compra || 0)) > 0.005) {
      return {
        texto: `Cambias el precio de compra sin que entre mercadería: se toma como corrección y el costo pasa a S/ ${precio.toFixed(2)}.`,
      };
    }
    if (costoHoy && Math.abs(costoHoy - precio) > 0.005) {
      return { texto: `Costo promedio de lo que tienes en la tienda: S/ ${costoHoy.toFixed(2)}.` };
    }
    return null;
  })();

  return (
    <div className="inv-layout">
      <div className="inv-header">
        <h1>{etiquetas.tituloProductos || 'Inventario'}</h1>
        <div className="inv-header-acciones">
          {esAdmin && (
            <>
              <button
                className="inv-boton-categorias"
                onClick={() => {
                  setMensaje(null);
                  setImportando(true);
                }}
              >
                ⬆ Importar
              </button>
              {presentaciones && (
                <button
                  className="inv-boton-categorias"
                  onClick={() => {
                    setMensaje(null);
                    setImportandoPresentaciones(true);
                  }}
                >
                  ⬆ Presentaciones
                </button>
              )}
              <button
                className="inv-boton-categorias"
                onClick={() => {
                  setMensaje(null);
                  setCargandoImagenes(true);
                }}
                disabled={productos.length === 0}
              >
                ⬆ Fotos
              </button>
              <button className="inv-boton-categorias" onClick={fichaRepuesto ? exportarRepuestos : exportarProductos} disabled={productos.length === 0}>
                ⬇ Exportar
              </button>
            </>
          )}
          <button className="inv-boton-categorias" onClick={() => setVerCategorias(true)}>
            Categorías e IGV
          </button>
          {conIngresoRapido && (
            <button
              className="inv-boton-categorias"
              onClick={() => {
                setMensaje(null);
                setIngresoRapido(true);
              }}
            >
              ⚡ Ingreso rápido
            </button>
          )}
          {variantes ? (
            <>
              <button className="inv-boton-modelo" onClick={abrirNuevo}>
                + Producto sin tallas
              </button>
              <button
                className="inv-boton-nuevo"
                onClick={() => {
                  setMensaje(null);
                  setModeloForm({ grupo: null });
                }}
              >
                + Nuevo modelo con tallas
              </button>
            </>
          ) : (
            <button className="inv-boton-nuevo" onClick={abrirNuevo}>
              {etiquetas.nuevoProducto || '+ Nuevo producto'}
            </button>
          )}
        </div>
      </div>

      <div className="inv-filtros">
        <input
          type="text"
          placeholder="Buscar por nombre o código..."
          value={busqueda}
          onChange={(e) => setBusqueda(e.target.value)}
        />
        <select value={filtroCategoria} onChange={(e) => setFiltroCategoria(e.target.value)}>
          <option value="">Todas las categorías</option>
          {categorias.map((c) => (
            <option key={c.id} value={c.id}>
              {c.nombre}
            </option>
          ))}
        </select>
        {!verDesactivados && (
          <button
            className={`inv-filtro-stock ${soloStockBajo ? 'activo' : ''}`}
            onClick={() => setSoloStockBajo((v) => !v)}
          >
            ⚠ Stock bajo {stockBajoCantidad > 0 && `(${stockBajoCantidad})`}
          </button>
        )}
        {!verDesactivados && (sinPrecioCantidad > 0 || soloSinPrecio) && (
          <button
            className={`inv-filtro-stock inv-filtro-sin-precio ${soloSinPrecio ? 'activo' : ''}`}
            onClick={() => setSoloSinPrecio((v) => !v)}
          >
            Sin precio de compra ({sinPrecioCantidad})
          </button>
        )}
        {(desactivados.length > 0 || verDesactivados) && (
          <button
            className={`inv-filtro-desactivados ${verDesactivados ? 'activo' : ''}`}
            onClick={() => setVerDesactivados((v) => !v)}
          >
            {verDesactivados ? '← Volver a activos' : `Desactivados (${desactivados.length})`}
          </button>
        )}
      </div>

      {verDesactivados && (
        <p className="inv-aviso-desactivados">
          Estos productos no aparecen en el POS. Se desactivaron porque ya tenían ventas o compras; su historial se
          conserva. Puedes reactivarlos cuando quieras.
        </p>
      )}

      {mensaje && !mostrarForm && (
        <p className={`inv-mensaje inv-mensaje-${mensaje.tipo}`}>{mensaje.texto}</p>
      )}

      {cargando ? (
        <p className="inv-cargando">Cargando...</p>
      ) : (
        <div className="inv-tabla-wrapper">
          <table className={`inv-tabla${fichaRepuesto ? ' inv-tabla-compacta' : ''}`}>
            <thead>
              <tr>
                <th></th>
                <th>Código</th>
                <th>Nombre</th>
                {/* Repuestos: aplicación y marca en su propia columna. */}
                {fichaRepuesto && <th>Aplicación</th>}
                {fichaRepuesto && <th>Marca</th>}
                <th>Categoría</th>
                <th>{tresPrecios ? 'Precios' : 'Precio'}</th>
                {/* Repuestos: el costo al lado del precio de venta (solo el administrador). */}
                {verCosto && <th>P. compra</th>}
                <th>Stock</th>
                <th>Unidad</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {filasTabla.map((p) =>
                p.esModelo ? (
                  <FilasModelo
                    key={p.id}
                    grupo={p}
                    abierto={modelosAbiertos.has(p.modelo_id)}
                    onAlternar={() => alternarModelo(p.modelo_id)}
                    onEditar={() => {
                      setMensaje(null);
                      setModeloForm({ grupo: modeloCompleto(p.modelo_id) || p });
                    }}
                  />
                ) : (
                  <tr
                    key={p.id}
                    className={
                      verDesactivados ? 'inv-fila-desactivada' : tieneStockBajo(p) ? 'inv-fila-alerta' : ''
                    }
                  >
                    <td>
                      {p.imagen_url ? (
                        <img className="inv-miniatura" src={`${API_URL}${p.imagen_url}`} alt={p.nombre} />
                      ) : (
                        <div className="inv-miniatura inv-miniatura-vacia">📦</div>
                      )}
                    </td>
                    <td>{p.codigo}</td>
                    <td>
                      {p.nombre}
                      {p.lleva_vencimiento && <span className="inv-badge-vencimiento">vence</span>}
                      {fichaMedicamento && fichas.has(p.id) && etiquetaCondicion(fichas.get(p.id).condicion_venta) && (
                        <span className={`inv-badge-receta inv-badge-receta-${fichas.get(p.id).condicion_venta.toLowerCase()}`}>
                          {etiquetaCondicion(fichas.get(p.id).condicion_venta)}
                        </span>
                      )}
                      {fichaMedicamento && fichas.has(p.id) && (
                        <span className="inv-ficha-resumen">{resumenFicha(fichas.get(p.id))}</span>
                      )}
                      {/* Con la ficha del repuesto, aplicación y marca van en sus columnas
                          y el N.° de parte ya no se muestra (se sigue buscando por él). */}
                      {!fichaRepuesto && compatibilidad && p.descripcion && (
                        <span className="inv-descripcion-producto">{p.descripcion}</span>
                      )}
                      {/* Los códigos internos de sus equivalentes; el nombre, al pasar el mouse. */}
                      {equivalentes && eqv.mapa.has(p.id) && (
                        <span
                          className="inv-tiene-equivalentes"
                          title={equivalentesElegidos(p.id, eqv.mapa, productos)
                            .map(({ producto: e }) => `${e.codigo} · ${e.nombre}`)
                            .join('\n')}
                        >
                          🔁 Equiv.: {textoCodigosEquivalentes(codigosEquivalentes(p.id, eqv.mapa, productoPorId))}
                        </span>
                      )}
                      {fichaLibro && libro.mapa.has(p.id) && (
                        <span className="inv-ficha-resumen">📖 {resumenLibro(libro.mapa.get(p.id))}</span>
                      )}
                      {/* Repuestos: la medida (no sale en los comprobantes). */}
                      {fichaRepuesto && repuestos.get(p.id)?.medida && (
                        <span className="inv-ficha-resumen">📏 {repuestos.get(p.id).medida}</span>
                      )}
                      {compatibilidad && compatibilidades.get(p.id)?.length > 0 && (
                        <span className="inv-ficha-resumen" title={compatibilidades.get(p.id).map(textoCompatibilidad).join('\n')}>
                          🚗 {textoCompatibilidad(compatibilidades.get(p.id)[0])}
                          {compatibilidades.get(p.id).length > 1 && ` y ${compatibilidades.get(p.id).length - 1} más`}
                        </span>
                      )}
                      {p.afectacion_igv && p.afectacion_igv !== 'GRAVADO' && (
                        <span className="inv-badge-sin-igv">{etiquetaAfectacion(p.afectacion_igv)}</span>
                      )}
                    </td>
                    {fichaRepuesto && <td className="inv-col-aplicacion">{p.descripcion || '—'}</td>}
                    {fichaRepuesto && <td className="inv-col-marca">{repuestos.get(p.id)?.marca || '—'}</td>}
                    <td><span className="cat-color" style={estiloCategoria(p.categoria_nombre)}>{p.categoria_nombre || '—'}</span></td>
                    <td>{tresPrecios ? <PreciosCelda precio={p.precio} extra={preciosVenta.mapa.get(p.id)} /> : `S/ ${p.precio.toFixed(2)}`}</td>
                    {verCosto && <td>{p.precio_compra > 0 ? `S/ ${Number(p.precio_compra).toFixed(2)}` : '—'}</td>}
                    <td className={!verDesactivados && tieneStockBajo(p) ? 'inv-stock-bajo' : ''}>
                      {p.controla_stock === false ? (
                        <span className="inv-badge-preparado">preparado</span>
                      ) : (
                        <>
                          {p.stock} {!verDesactivados && tieneStockBajo(p) && '⚠'}
                        </>
                      )}
                    </td>
                    <td>{etiquetaUnidad(p.unidad_medida)}</td>
                    <td>
                      {verDesactivados ? (
                        <button className="inv-boton-reactivar" onClick={() => reactivarProducto(p)}>
                          Reactivar
                        </button>
                      ) : (
                        <>
                          <button className="inv-boton-editar" onClick={() => abrirEdicion(p)}>
                            Editar
                          </button>
                          <button className="inv-boton-eliminar" onClick={() => eliminarOProducto(p)}>
                            Eliminar
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                )
              )}
              {filasTabla.length === 0 && (
                <tr>
                  <td colSpan={(fichaRepuesto ? 10 : 8) + (verCosto ? 1 : 0)} className="inv-sin-resultados">
                    {verDesactivados ? 'No hay productos desactivados.' : 'No hay productos que coincidan.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {cargandoImagenes && (
        <CargarImagenes
          productos={productos}
          conFoto2={catalogo}
          fotos2={fotos2}
          onCerrar={() => setCargandoImagenes(false)}
          onTerminado={(r) => {
            setCargandoImagenes(false);
            setMensaje({
              tipo: r.errores > 0 ? 'error' : 'exito',
              texto: `Fotos: ${r.subidas} subida${r.subidas === 1 ? '' : 's'}${r.errores > 0 ? `, ${r.errores} con error` : ''}${
                r.detenido ? ' (se detuvo antes de terminar)' : ''
              }.`,
            });
            cargarTodo();
          }}
        />
      )}

      {importandoPresentaciones && (
        <ImportarPresentaciones
          onCerrar={() => setImportandoPresentaciones(false)}
          onTerminado={(r) => {
            setImportandoPresentaciones(false);
            setMensaje({
              tipo: 'exito',
              texto: `Presentaciones cargadas: ${r.nuevas} nueva${r.nuevas === 1 ? '' : 's'}${
                r.actualizadas > 0 ? ` y ${r.actualizadas} actualizada${r.actualizadas === 1 ? '' : 's'}` : ''
              }${r.errores > 0 ? ` (${r.errores} con error no entraron)` : ''}.`,
            });
            cargarTodo();
          }}
        />
      )}

      {ingresoRapido && (
        <IngresoRapido
          productos={productos}
          categorias={categorias}
          unidadesActivas={unidadesActivas}
          presentaciones={presentaciones}
          onCerrar={() => setIngresoRapido(false)}
          onTerminado={(r) => {
            setIngresoRapido(false);
            setMensaje({ tipo: 'exito', texto: r.mensaje });
            cargarTodo();
          }}
        />
      )}

      {importando && (
        <ImportarProductos
          categorias={categorias}
          unidadesActivas={unidadesActivas}
          fichaMedicamento={fichaMedicamento}
          fichaRepuesto={fichaRepuesto}
          compatibilidad={compatibilidad}
          tresPrecios={tresPrecios}
          fichaLibro={fichaLibro}
          equivalentes={equivalentes}
          variantes={variantes}
          presentaciones={presentaciones}
          onCerrar={() => setImportando(false)}
          onTerminado={(resultado) => {
            setImportando(false);
            setMensaje({
              tipo: 'exito',
              texto: `Importación terminada: ${resultado.creados} producto${resultado.creados === 1 ? '' : 's'} nuevo${resultado.creados === 1 ? '' : 's'}${
                resultado.actualizados > 0 ? ` y ${resultado.actualizados} actualizado${resultado.actualizados === 1 ? '' : 's'}` : ''
              }.`,
            });
            cargarTodo();
            if (fichaLibro) libro.recargar();
            if (equivalentes) eqv.recargar();
          }}
        />
      )}

      {verCategorias && (
        <CategoriasIgv
          categorias={categorias}
          esAdmin={esAdmin}
          onCerrar={() => setVerCategorias(false)}
          onCambiado={cargarTodo}
        />
      )}

      {mostrarForm && (
        <div className="inv-modal-overlay" onClick={cerrarForm}>
          <div className="inv-modal" onClick={(e) => e.stopPropagation()}>
            <h2>{editandoId ? 'Editar producto' : 'Nuevo producto'}</h2>

            {/* Ropa: un producto creado sin tallas puede pasar a modelo con tallas. */}
            {variantes && editandoId && (() => {
              const actual = productos.find((x) => x.id === editandoId);
              return actual && actual.modelo_id == null ? (
                <ConvertirEnModelo
                  producto={actual}
                  onConvertido={async (modeloId) => {
                    cerrarForm();
                    const lista = (await api.productos()).filter((x) => !x.carta_dia);
                    setProductos(lista);
                    const grupo = agruparPorModelo(lista).find((g) => g.esModelo && g.modelo_id === modeloId);
                    setMensaje({ tipo: 'exito', texto: `"${actual.nombre}" ahora es un modelo: agrega sus demás tallas y colores.` });
                    if (grupo) setModeloForm({ grupo });
                  }}
                />
              ) : null;
            })()}

            <div className="inv-campo inv-campo-imagen">
              <label>Foto del producto (opcional)</label>
              <div className="inv-imagen-selector">
                {imagenPreview ? (
                  <img src={imagenPreview} alt="Vista previa" className="inv-imagen-preview" />
                ) : (
                  <div className="inv-imagen-preview inv-imagen-preview-vacia">📦</div>
                )}
                <label className="inv-boton-subir-imagen">
                  {imagenPreview ? 'Cambiar foto' : 'Elegir foto'}
                  <input type="file" accept="image/*" onChange={manejarSeleccionImagen} hidden />
                </label>
              </div>
              <p className="inv-imagen-nota">Se optimiza automáticamente al guardar (máx. 800px, comprimida).</p>
            </div>

            {catalogo && (
              <div className="inv-campo inv-campo-imagen">
                <label>Foto 2 (opcional, se ve en el Catálogo)</label>
                <div className="inv-imagen-selector">
                  {imagen2Preview ? (
                    <img src={imagen2Preview} alt="Vista previa de la foto 2" className="inv-imagen-preview" />
                  ) : (
                    <div className="inv-imagen-preview inv-imagen-preview-vacia">📦</div>
                  )}
                  <label className="inv-boton-subir-imagen">
                    {imagen2Preview ? 'Cambiar foto 2' : 'Elegir foto 2'}
                    <input type="file" accept="image/*" onChange={manejarSeleccionImagen2} hidden />
                  </label>
                  {imagen2Preview && (
                    <button type="button" className="inv-boton-subir-imagen" onClick={quitarImagen2}>
                      Quitar foto 2
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="inv-form-grid">
              <div className="inv-campo">
                <label>Código</label>
                <div className="inv-campo-codigo-fila">
                  <input value={form.codigo} onChange={(e) => cambiarCampo('codigo', e.target.value)} />
                  <button
                    type="button"
                    className="inv-boton-escanear"
                    onClick={() => {
                      setMensaje(null);
                      setEscanerCodigoAbierto(true);
                    }}
                    aria-label="Escanear código de barras"
                  >
                    📷
                  </button>
                </div>
              </div>
              <div className="inv-campo">
                <label>Nombre</label>
                <input value={form.nombre} onChange={(e) => cambiarCampo('nombre', e.target.value)} />
              </div>
              <div className="inv-campo inv-campo-full">
                <label>Descripción (opcional)</label>
                <input value={form.descripcion} onChange={(e) => cambiarCampo('descripcion', e.target.value)} />
              </div>
              <div className="inv-campo">
                <label>Categoría</label>
                {!mostrarNuevaCategoria ? (
                  <>
                    <select value={form.categoria_id} onChange={(e) => cambiarCampo('categoria_id', e.target.value)}>
                      <option value="">Selecciona...</option>
                      {categorias.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.nombre}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="inv-boton-nueva-categoria"
                      onClick={() => setMostrarNuevaCategoria(true)}
                    >
                      + Nueva categoría
                    </button>
                  </>
                ) : (
                  <div className="inv-nueva-categoria-fila">
                    <input
                      type="text"
                      placeholder="Nombre de la categoría"
                      value={nombreNuevaCategoria}
                      onChange={(e) => setNombreNuevaCategoria(e.target.value)}
                      autoFocus
                    />
                    <button
                      type="button"
                      className="inv-boton-guardar-categoria"
                      onClick={crearCategoriaNueva}
                      disabled={creandoCategoria}
                    >
                      {creandoCategoria ? '...' : 'Crear'}
                    </button>
                    <button
                      type="button"
                      className="inv-boton-cancelar-categoria"
                      onClick={() => {
                        setMostrarNuevaCategoria(false);
                        setNombreNuevaCategoria('');
                      }}
                    >
                      ×
                    </button>
                  </div>
                )}
              </div>
              <div className="inv-campo">
                <label>Unidad de medida</label>
                <select value={form.unidad_medida} onChange={(e) => cambiarCampo('unidad_medida', e.target.value)}>
                  {opcionesUnidad(unidadesActivas, form.unidad_medida).map((u) => (
                    <option key={u.valor} value={u.valor}>
                      {u.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="inv-campo">
                <label>Precio de venta (S/)</label>
                <input type="number" value={form.precio} onChange={(e) => cambiarCampo('precio', e.target.value)} />
              </div>
              {esAdmin && (
                <div className="inv-campo">
                  <label>IGV de este producto</label>
                  <select value={form.afectacion_igv} onChange={(e) => cambiarCampo('afectacion_igv', e.target.value)}>
                    <option value="HEREDAR">
                      Igual que su categoría (
                      {etiquetaAfectacion(categorias.find((c) => String(c.id) === form.categoria_id)?.afectacion_igv)})
                    </option>
                    {AFECTACIONES.map((a) => (
                      <option key={a.valor} value={a.valor}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="inv-campo">
                <label>{ganancias ? 'Precio de compra (S/, con IGV)' : 'Precio de compra (S/, opcional)'}</label>
                <input
                  type="number"
                  value={form.precio_compra}
                  onChange={(e) => cambiarCampo('precio_compra', e.target.value)}
                />
                {ayudaCosto && <small className={`inv-ayuda-costo${ayudaCosto.falta ? ' falta' : ''}`}>{ayudaCosto.texto}</small>}
              </div>

              {servicios && (
                <div className="inv-campo inv-campo-checkbox">
                  <label>
                    <input
                      type="checkbox"
                      checked={!form.controla_stock}
                      onChange={(e) => cambiarCampo('controla_stock', !e.target.checked)}
                    />
                    {etiquetas.sinStock || 'Es un servicio o se vende sin controlar stock (corte, instalación, delivery)'}
                  </label>
                </div>
              )}

              {!form.lleva_vencimiento && (!servicios || form.controla_stock) && (
                <div className="inv-campo">
                  <label>Stock {editandoId ? '' : 'inicial'}</label>
                  <input type="number" value={form.stock} onChange={(e) => cambiarCampo('stock', e.target.value)} />
                </div>
              )}

              {(!servicios || form.controla_stock) && (
                <>
                  <div className="inv-campo">
                    <label>Stock mínimo (alerta)</label>
                    <input
                      type="number"
                      value={form.stock_minimo}
                      onChange={(e) => cambiarCampo('stock_minimo', e.target.value)}
                    />
                  </div>

                  <div className="inv-campo inv-campo-checkbox">
                    <label>
                      <input
                        type="checkbox"
                        checked={form.lleva_vencimiento}
                        onChange={(e) => cambiarCampo('lleva_vencimiento', e.target.checked)}
                      />
                      Es perecible (maneja lotes con fecha de vencimiento)
                    </label>
                  </div>
                </>
              )}
            </div>

            {/* Lo que más se usa, justo después de los datos: Precio 2 y 3, y equivalentes. */}
            {tresPrecios && <PreciosVentaCampos campos={preciosVenta.campos} onCambiar={preciosVenta.setCampos} />}

            {equivalentes && (
              <EquivalentesCampo
                productos={productos}
                repuestos={repuestos}
                propioId={editandoId}
                elegidos={eqv.elegidos}
                onAgregar={(id) => eqv.agregar(id, editandoId)}
                onQuitar={eqv.quitar}
              />
            )}

            {fichaRepuesto && (
              <button
                type="button"
                className="inv-boton-mas-opciones"
                aria-expanded={masOpciones}
                onClick={() => setMasOpciones((v) => !v)}
              >
                {masOpciones ? 'Ocultar más opciones ▴' : 'Ver más opciones ▾'}
              </button>
            )}

            {fichaMedicamento && (
              <FichaMedicamento
                campos={fichaForm}
                onCambiar={(nueva) => {
                  // Recién marcado como medicamento: pasa a perecible (lotes y vencimiento).
                  if (nueva.es_medicamento && !fichaForm.es_medicamento && (!servicios || form.controla_stock)) {
                    cambiarCampo('lleva_vencimiento', true);
                  }
                  setFichaForm(nueva);
                }}
                principios={principiosUsados}
              />
            )}

            {(fichaRepuesto || compatibilidad) && (!fichaRepuesto || masOpciones) && (
              <FichaRepuesto
                conFicha={fichaRepuesto}
                conCompatibilidad={compatibilidad}
                campos={repuestoForm}
                onCambiar={setRepuestoForm}
                filas={compatForm}
                onCambiarFilas={setCompatForm}
                marcas={marcasRepuesto}
                vehiculos={vehiculosUsados}
              />
            )}

            {fichaLibro && (
              <FichaLibro
                campos={libro.campos}
                onCambiar={libro.setCampos}
                editoriales={valoresDe(libro.mapa, 'editorial')}
                autores={valoresDe(libro.mapa, 'autor')}
              />
            )}

            {form.lleva_vencimiento && !editandoId && (!servicios || form.controla_stock) && (
              <div className="inv-lote-caja">
                <p className="inv-lote-titulo">Primer lote de este producto</p>
                <p className="inv-lote-nota">
                  El stock de productos perecibles se calcula por lotes, no se escribe a mano.
                </p>
                <div className="inv-lote-form">
                  <div className="inv-campo">
                    <label>Cantidad</label>
                    <input
                      type="number"
                      value={loteInicialCantidad}
                      onChange={(e) => setLoteInicialCantidad(e.target.value)}
                    />
                  </div>
                  <div className="inv-campo">
                    <label>Fecha de vencimiento</label>
                    <input
                      type="date"
                      value={loteInicialFecha}
                      onChange={(e) => setLoteInicialFecha(e.target.value)}
                    />
                  </div>
                  <div className="inv-campo inv-campo-lote-numero">
                    <label>N.° de lote (opcional)</label>
                    <input
                      value={loteInicialNumero}
                      maxLength={40}
                      placeholder="El que viene en el empaque"
                      onChange={(e) => setLoteInicialNumero(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            )}

            {form.lleva_vencimiento && editandoId && stockSinLote > 0 && (!servicios || form.controla_stock) && (
              <div className="inv-lote-caja">
                <p className="inv-lote-titulo">Vencimiento del stock que ya tiene</p>
                <p className="inv-lote-nota">
                  Tiene {stockSinLote} en stock sin lote. Al guardar, ese stock entra como su primer lote con este vencimiento; los
                  siguientes los agregas abajo o al recibir una compra.
                </p>
                <div className="inv-lote-form">
                  <div className="inv-campo">
                    <label>Cantidad</label>
                    <input type="number" value={stockSinLote} disabled />
                  </div>
                  <div className="inv-campo">
                    <label>Fecha de vencimiento</label>
                    <input type="date" value={loteInicialFecha} onChange={(e) => setLoteInicialFecha(e.target.value)} />
                  </div>
                  <div className="inv-campo inv-campo-lote-numero">
                    <label>N.° de lote (opcional)</label>
                    <input
                      value={loteInicialNumero}
                      maxLength={40}
                      placeholder="El que viene en el empaque"
                      onChange={(e) => setLoteInicialNumero(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            )}

            {form.lleva_vencimiento && editandoId && stockSinLote === 0 && (
              <div className="inv-lote-caja">
                <p className="inv-lote-titulo">Lotes de este producto</p>
                {cargandoLotes ? (
                  <p className="inv-lote-nota">Cargando lotes...</p>
                ) : (
                  <>
                    {lotesProducto.length === 0 ? (
                      <p className="inv-lote-nota">Este producto aún no tiene lotes registrados.</p>
                    ) : (
                      <div className="inv-lote-lista">
                        {lotesProducto.map((l) => (
                          <div key={l.id} className="inv-lote-fila">
                            <div className={`inv-lote-item${l.vencido ? ' inv-lote-vencido' : ''}`}>
                              <span>{l.cantidad} unid.</span>
                              <span>Vence: {l.fecha_vencimiento}</span>
                              {l.vencido && <span className="inv-lote-etiqueta-vencido">Vencido · no se vende</span>}
                              {l.numero_lote && <span className="inv-lote-codigo">Lote {l.numero_lote}</span>}
                              {esAdmin && (
                                <button
                                  type="button"
                                  className="inv-lote-ver-ventas"
                                  aria-expanded={ventasLote?.lote_id === l.id}
                                  onClick={() => verVentasLote(l.id)}
                                >
                                  {ventasLote?.lote_id === l.id ? 'Ocultar ventas' : 'A quién se vendió'}
                                </button>
                              )}
                            </div>
                            {ventasLote?.lote_id === l.id && <VentasDelLote estado={ventasLote} />}
                          </div>
                        ))}
                      </div>
                    )}

                    <p className="inv-lote-subtitulo">Agregar nuevo lote (ej: nueva mercadería recibida)</p>
                    <div className="inv-lote-form">
                      <div className="inv-campo">
                        <label>Cantidad</label>
                        <input
                          type="number"
                          value={nuevoLoteCantidad}
                          onChange={(e) => setNuevoLoteCantidad(e.target.value)}
                        />
                      </div>
                      <div className="inv-campo">
                        <label>Fecha de vencimiento</label>
                        <input
                          type="date"
                          value={nuevoLoteFecha}
                          onChange={(e) => setNuevoLoteFecha(e.target.value)}
                        />
                      </div>
                      <div className="inv-campo inv-campo-lote-numero">
                        <label>N.° de lote (opcional)</label>
                        <input
                          value={nuevoLoteNumero}
                          maxLength={40}
                          placeholder="El que viene en el empaque"
                          onChange={(e) => setNuevoLoteNumero(e.target.value)}
                        />
                      </div>
                    </div>
                    <button
                      className="inv-boton-agregar-lote"
                      onClick={agregarLoteAProductoExistente}
                      disabled={agregandoLote}
                    >
                      {agregandoLote ? 'Agregando...' : '+ Agregar lote'}
                    </button>
                  </>
                )}
              </div>
            )}

            {conOpcionesVenta && (!fichaRepuesto || masOpciones) && opcionesVentaOriginal === null && (
              <p className="inv-mensaje inv-mensaje-error">
                No se pudieron leer las presentaciones de este producto: cierra y vuelve a abrirlo antes de cambiarlas.
              </p>
            )}
            {conOpcionesVenta && (!fichaRepuesto || masOpciones) && opcionesVentaOriginal !== null && (
              <OpcionesDeVenta
                opciones={opcionesVenta}
                onCambiar={setOpcionesVenta}
                unidad={form.unidad_medida}
                precioNormal={parseFloat(form.precio) || 0}
                conPresentaciones={presentaciones}
                conPrecioMayor={precioMayor}
              />
            )}

            {mensaje && <p className={`inv-mensaje inv-mensaje-${mensaje.tipo}`}>{mensaje.texto}</p>}

            <div className="inv-modal-acciones">
              <button className="inv-boton-cancelar" onClick={cerrarForm}>
                Cancelar
              </button>
              <button className="inv-boton-guardar" onClick={validarYGuardar} disabled={guardando}>
                {guardando ? 'Guardando...' : editandoId ? 'Guardar cambios' : 'Crear producto'}
              </button>
            </div>
          </div>
        </div>
      )}

      {modeloForm && (
        <FormularioModelo
          grupo={modeloForm.grupo}
          ganancias={ganancias}
          conPrecioMayor={precioMayor}
          categorias={categorias}
          unidadesActivas={unidadesActivas}
          onCerrar={() => setModeloForm(null)}
          onQuitarVariante={eliminarOProducto}
          onCategorias={setCategorias}
          onGuardado={(aviso) => {
            setModeloForm(null);
            setMensaje(aviso);
            cargarTodo();
          }}
        />
      )}

      {escanerCodigoAbierto && (
        <EscanerCodigoBarras
          cerrarAlDetectar
          onCodigoDetectado={(codigo) => cambiarCampo('codigo', codigo)}
          onCerrar={() => setEscanerCodigoAbierto(false)}
        />
      )}
    </div>
  );
}
// Ventas en las que salió un lote, con el cliente si se registró.
function VentasDelLote({ estado }) {
  if (estado.cargando) return <p className="inv-lote-ventas-nota">Buscando ventas…</p>;
  if (estado.error) return <p className="inv-lote-ventas-nota inv-lote-ventas-error">{estado.error}</p>;
  const { datos } = estado;
  if (!datos.disponible) {
    return <p className="inv-lote-ventas-nota">Disponible después de la próxima actualización del sistema.</p>;
  }
  if (datos.ventas.length === 0) {
    return (
      <p className="inv-lote-ventas-nota">
        Todavía no hay ventas registradas de este lote. Las ventas anteriores a esta función no quedaron anotadas.
      </p>
    );
  }
  return (
    <div className="inv-lote-ventas">
      <p className="inv-lote-ventas-nota">
        {datos.total_vendido} unid. vendidas en {datos.ventas.length} venta(s). Las anteriores a esta función no aparecen.
      </p>
      <ul>
        {datos.ventas.map((v) => (
          <li key={v.venta_id} className={v.estado !== 'COMPLETADA' ? 'inv-lote-venta-anulada' : ''}>
            <span className="inv-lote-venta-folio">{v.folio}</span>
            <span>
              {fechaCorta(v.fecha_hora)} {v.fecha_hora.slice(11, 16)}
            </span>
            <span>{v.cantidad} unid.</span>
            <span className="inv-lote-venta-cliente">
              {v.cliente_nombre || 'Cliente varios'}
              {v.cliente_documento && ` · ${v.cliente_documento}`}
              {v.cliente_telefono && ` · ${v.cliente_telefono}`}
            </span>
            {v.estado !== 'COMPLETADA' && <span>({v.estado.toLowerCase()})</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
