import { useState, useEffect, useMemo, useRef } from 'react';
import BuscadorProducto from '../../components/BuscadorProducto';
import { api } from '../../api/api';
import { opcionesUnidad } from '../../utils/unidades';
import { formatoCantidad } from '../../utils/medidas';
import { fechaHoraLima, hoyLima } from '../../utils/formato';
import { agruparPorModelo, rangoPrecio } from '../../utils/variantes';
import FormularioModelo from '../Inventario/FormularioModelo';
import '../Inventario/Inventario.css';
import './Proveedores.css';
import { CargarPedido, ExportarPedido, PreciosNuevos, ProductosNuevos, SubioCosto } from './PedidoExcel';
import { textoComprobanteCompra } from '../../utils/compras';
import { adivinarSuelto, aUnidades, presentacionesPorProducto } from '../../utils/conversionCompra';
import { codigosNuevos, faltaEnNuevo, filasDePrecios, subidasConCambio } from '../../utils/pedidoProveedor';
import { sinCategoriaCarta } from '../../utils/categoriaCarta';


const MOTIVOS = [
  { value: 'DAÑADO', label: 'Dañado' },
  { value: 'DEFECTUOSO', label: 'Defectuoso' },
  { value: 'PRODUCTO_INCORRECTO', label: 'Producto incorrecto' },
  { value: 'VENCIDO', label: 'Vencido' },
  { value: 'OTRO', label: 'Otro' },
];

// variantes: módulo "Tallas y colores" (ropa): las prendas se compran por
// modelo, eligiendo cuánto llega de cada talla y color.
// pedidosExcel: módulo "Venta en tabla" (Lubricentro): exportar el pedido a
// Excel y cargar la compra desde ese Excel.
// dolares: módulo "Dólares": la compra puede ser en US$ (con el tipo de cambio
// de la fecha de la factura; el costo queda en soles).
export default function Proveedores({ variantes = false, ganancias = false, pedidosExcel = false, repuestos = false, presentaciones = false, farmacia = false, dolares = false, esAdmin = false }) {
  const [exportandoPedido, setExportandoPedido] = useState(false);
  // Precios de venta nuevos leídos del Excel del pedido y si se aplican al registrar la compra.
  const [preciosNuevos, setPreciosNuevos] = useState([]);
  const [aplicarPrecios, setAplicarPrecios] = useState(true);
  // Del Excel del proveedor: productos que suben de costo (con sus precios de
  // venta editables) y productos nuevos que se crean al registrar la compra.
  const [subidasCosto, setSubidasCosto] = useState([]);
  const [productosNuevos, setProductosNuevos] = useState([]);
  const [conTresPrecios, setConTresPrecios] = useState(false);
  const [vista, setVista] = useState('COMPRAS');
  const [proveedores, setProveedores] = useState([]);
  const [compras, setCompras] = useState([]);
  const [productos, setProductos] = useState([]);
  const [categorias, setCategorias] = useState([]);
  const [devoluciones, setDevoluciones] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [mensaje, setMensaje] = useState(null);

  const [mostrarNuevoProveedor, setMostrarNuevoProveedor] = useState(false);
  const [formProveedor, setFormProveedor] = useState({ nombre: '', telefono: '', direccion: '', tipo_documento: 'RUC', numero_documento: '' });
  const [guardandoProveedor, setGuardandoProveedor] = useState(false);

  const [mostrarNuevaCompra, setMostrarNuevaCompra] = useState(false);
  const [compraProveedorId, setCompraProveedorId] = useState('');
  const [compraItems, setCompraItems] = useState([]);
  const [compraProductoSel, setCompraProductoSel] = useState('');
  const cantidadCompraRef = useRef(null);
  const [compraCantidad, setCompraCantidad] = useState('');
  const [compraPrecio, setCompraPrecio] = useState('');
  const [compraTipoPago, setCompraTipoPago] = useState('EFECTIVO');
  // Módulo Presentaciones: blíster y caja de cada producto (para comprar por caja
  // y que entre por unidad) y en qué se compra lo que se agrega a mano.
  const [presPorProducto, setPresPorProducto] = useState(() => new Map());
  const [compraComo, setCompraComo] = useState('');
  // Comprobante que entregó el proveedor (opcional).
  const [compraTipoComprobante, setCompraTipoComprobante] = useState('');
  const [compraNumeroComprobante, setCompraNumeroComprobante] = useState('');
  // Módulo Dólares: moneda de la compra, fecha de la factura y su tipo de cambio.
  const [compraMoneda, setCompraMoneda] = useState('PEN');
  const [compraFechaComprobante, setCompraFechaComprobante] = useState(() => hoyLima());
  const [compraTC, setCompraTC] = useState('');
  const [avisoTC, setAvisoTC] = useState(null);
  const [guardandoCompra, setGuardandoCompra] = useState(false);

  const [compraSeleccionada, setCompraSeleccionada] = useState(null);
  // Compra abierta solo para verla: { compra (la fila), items }.
  const [compraVista, setCompraVista] = useState(null);

  // Código de cada producto, para mostrarlo junto al nombre en las compras.
  // El detalle de la compra ya lo trae; esto cubre un servidor que aún no
  // lo manda (ahí un producto desactivado queda sin código a la vista).
  const codigoPorProducto = useMemo(() => new Map(productos.map((p) => [p.id, p.codigo])), [productos]);
  const codigoDe = (item) => item.codigo || codigoPorProducto.get(item.producto_id) || '';
  const [itemsRecepcion, setItemsRecepcion] = useState([]);
  const [recibiendo, setRecibiendo] = useState(false);

  const [mostrarNuevoProductoEnCompra, setMostrarNuevoProductoEnCompra] = useState(false);
  const [nuevoProdCodigo, setNuevoProdCodigo] = useState('');
  const [nuevoProdNombre, setNuevoProdNombre] = useState('');
  const [nuevoProdCategoria, setNuevoProdCategoria] = useState('');
  const [nuevoProdUnidad, setNuevoProdUnidad] = useState('UNIDAD');
  const [unidadesActivas, setUnidadesActivas] = useState(null);
  const [nuevoProdPrecioVenta, setNuevoProdPrecioVenta] = useState('');
  const [nuevoProdLleveVencimiento, setNuevoProdLleveVencimiento] = useState(false);
  const [nuevoProdCantidadCompra, setNuevoProdCantidadCompra] = useState('');
  const [nuevoProdPrecioCompra, setNuevoProdPrecioCompra] = useState('');
  const [creandoProdEnCompra, setCreandoProdEnCompra] = useState(false);
  // Ropa: elegir el modelo de la compra ({ buscar }) y el formulario del
  // modelo en modo compra ({ grupo }: null = modelo nuevo).
  const [eligiendoModelo, setEligiendoModelo] = useState(null);
  const [modeloCompra, setModeloCompra] = useState(null);
  const modelos = useMemo(() => (variantes ? agruparPorModelo(productos).filter((g) => g.esModelo) : []), [variantes, productos]);

  const [compraParaDevolver, setCompraParaDevolver] = useState(null);
  const [itemsDevolucion, setItemsDevolucion] = useState([]);
  const [devMotivo, setDevMotivo] = useState('DAÑADO');
  const [devDetalleMotivo, setDevDetalleMotivo] = useState('');
  const [registrandoDevolucion, setRegistrandoDevolucion] = useState(false);

  const [devolucionAResolver, setDevolucionAResolver] = useState(null);
  const [resolverEstado, setResolverEstado] = useState('ACEPTADA');
  const [resolverTipo, setResolverTipo] = useState('CREDITO');
  const [resolverNotas, setResolverNotas] = useState('');
  const [resolverNotaCredito, setResolverNotaCredito] = useState('');
  // Anotar el N.° de nota de crédito del proveedor después de resolver.
  const [notaCreditoEditando, setNotaCreditoEditando] = useState(null);
  const [notaCreditoTexto, setNotaCreditoTexto] = useState('');
  const [guardandoNotaCredito, setGuardandoNotaCredito] = useState(false);
  const [resolviendo, setResolviendo] = useState(false);
  const [compraCreditoAplicado, setCompraCreditoAplicado] = useState('');
  // Caja abierta (para pagar una compra con su efectivo) y la fila de la
  // recepción a la que le falta algo, para marcarla.
  const [cajaAbierta, setCajaAbierta] = useState(null);
  const [faltaEnRecepcion, setFaltaEnRecepcion] = useState(null);

  const cargarTodo = () => {
    setCargando(true);
    Promise.all([api.proveedores(), api.compras(), api.productos(), api.categorias(), api.devolucionesProveedorListar()])
      .then(([p, c, prod, cats, devs]) => {
        setProveedores(p);
        setCompras(c);
        setProductos(prod);
        setCategorias(sinCategoriaCarta(cats, prod));
        setDevoluciones(devs);
      })
      .catch((e) => setMensaje({ tipo: 'error', texto: e.message }))
      .finally(() => setCargando(false));
    // Unidades activas del negocio; si fallara se usan las de siempre.
    api.unidades().then((u) => setUnidadesActivas(u.activas)).catch(() => {});
    if (presentaciones) {
      api
        .opcionesVenta()
        .then((o) => setPresPorProducto(presentacionesPorProducto(o)))
        .catch(() => {});
    }
  };

  useEffect(() => {
    cargarTodo();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Con el RUC (11 dígitos) o el DNI (8) completo, trae de SUNAT/RENIEC el
  // nombre y la dirección. Si la consulta falla, no pasa nada: se escribe a mano.
  const [consultandoProveedor, setConsultandoProveedor] = useState(false);
  const [proveedorEncontrado, setProveedorEncontrado] = useState(null);
  const tipoDocProveedor = formProveedor.tipo_documento;
  const numeroDocProveedor = formProveedor.numero_documento;
  useEffect(() => {
    const tipo = tipoDocProveedor;
    const numero = numeroDocProveedor;
    const largo = tipo === 'RUC' ? 11 : 8;
    if (!mostrarNuevoProveedor || numero.length !== largo) return undefined;
    let cancelado = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setConsultandoProveedor(true);
    api
      .documentoConsultar(tipo, numero)
      .then((r) => {
        if (cancelado) return;
        if (r.existe === true && r.nombre) {
          setFormProveedor((f) => ({ ...f, nombre: r.nombre, direccion: r.direccion || f.direccion }));
          setProveedorEncontrado(true);
        } else if (r.existe === false) {
          setProveedorEncontrado(false);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelado) setConsultandoProveedor(false);
      });
    return () => {
      cancelado = true;
    };
  }, [tipoDocProveedor, numeroDocProveedor, mostrarNuevoProveedor]);

  const cambiarDocumentoProveedor = (valor) => {
    const largo = formProveedor.tipo_documento === 'RUC' ? 11 : 8;
    setProveedorEncontrado(null);
    setFormProveedor({ ...formProveedor, numero_documento: valor.replace(/\D/g, '').slice(0, largo) });
  };

  const guardarProveedor = async () => {
    if (!formProveedor.nombre.trim()) {
      setMensaje({ tipo: 'error', texto: 'El nombre del proveedor es obligatorio.' });
      return;
    }
    setGuardandoProveedor(true);
    try {
      await api.proveedorCrear(formProveedor);
      setMostrarNuevoProveedor(false);
      setFormProveedor({ nombre: '', telefono: '', direccion: '', tipo_documento: 'RUC', numero_documento: '' });
      setMensaje({ tipo: 'exito', texto: 'Proveedor registrado.' });
      cargarTodo();
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
    } finally {
      setGuardandoProveedor(false);
    }
  };

  // Al cambiar la compra, el aviso de error anterior ya no aplica.
  const olvidarError = () => setMensaje((actual) => (actual?.tipo === 'error' ? null : actual));

  const agregarItemCompra = () => {
    if (!compraProductoSel || !compraCantidad || !compraPrecio) {
      setMensaje({ tipo: 'error', texto: 'Selecciona producto, cantidad y precio.' });
      return;
    }
    const producto = productos.find((p) => p.id === parseInt(compraProductoSel, 10));
    const base = { producto_id: producto.id, codigo: producto.codigo, nombre: producto.nombre, cantidad: parseFloat(compraCantidad), precio_compra: parseFloat(compraPrecio) };
    // Comprado por caja o blíster: entra en unidades del producto.
    const pres = (presPorProducto.get(producto.id) || []).find((x) => x.nombre === compraComo);
    setCompraItems((prev) => [...prev, aUnidades(base, pres)]);
    setCompraComo('');
    setCompraProductoSel('');
    setCompraCantidad('');
    setCompraPrecio('');
    olvidarError();
  };

  // Lista de la compra (con "Exportar pedido"): cantidad o costo escritos a mano.
  const cambiarItemCompra = (idx, campo, texto) => {
    const n = parseFloat(texto);
    // Al corregir a mano ya no vale "cómo se compró" (queda en unidades).
    setCompraItems((prev) => prev.map((it, i) => (i === idx ? { ...it, [campo]: Number.isFinite(n) && n >= 0 ? n : 0, compradoComo: undefined } : it)));
    olvidarError();
  };

  // Nuevo precio de venta escrito en una línea de la compra (se aplica al registrarla).
  const cambiarVentaItem = (idx, texto) => {
    const n = parseFloat(texto);
    setCompraItems((prev) => prev.map((it, i) => (i === idx ? { ...it, precio_venta_nuevo: Number.isFinite(n) && n > 0 ? n : undefined } : it)));
  };

  const limpiarFormNuevoProducto = () => {
    setNuevoProdCodigo('');
    setNuevoProdNombre('');
    setNuevoProdCategoria('');
    setNuevoProdUnidad('UNIDAD');
    setNuevoProdPrecioVenta('');
    setNuevoProdLleveVencimiento(false);
    setNuevoProdCantidadCompra('');
    setNuevoProdPrecioCompra('');
  };

  const crearProductoYAgregarloACompra = async () => {
    if (!nuevoProdCodigo.trim() || !nuevoProdNombre.trim() || !nuevoProdCategoria || !nuevoProdPrecioVenta) {
      setMensaje({ tipo: 'error', texto: 'Completa código, nombre, categoría y precio de venta.' });
      return;
    }
    if (!nuevoProdCantidadCompra || !nuevoProdPrecioCompra) {
      setMensaje({ tipo: 'error', texto: 'Indica cuántas unidades llegan y a qué precio de compra.' });
      return;
    }
    if (enDolares && !tcValido) {
      setMensaje({ tipo: 'error', texto: 'Primero escribe el tipo de cambio de la factura.' });
      return;
    }
    setCreandoProdEnCompra(true);
    try {
      const creado = await api.productoCrear({
        codigo: nuevoProdCodigo.trim(),
        nombre: nuevoProdNombre.trim(),
        precio: parseFloat(nuevoProdPrecioVenta),
        stock: 0,
        stock_minimo: 5,
        unidad_medida: nuevoProdUnidad,
        categoria_id: parseInt(nuevoProdCategoria, 10),
        lleva_vencimiento: nuevoProdLleveVencimiento,
        // En dólares, el costo del producto se guarda en soles.
        precio_compra: enDolares ? aSoles(parseFloat(nuevoProdPrecioCompra)) : parseFloat(nuevoProdPrecioCompra),
      });
      setCompraItems((prev) => [
        ...prev,
        { producto_id: creado.producto_id, codigo: nuevoProdCodigo.trim(), nombre: nuevoProdNombre.trim(), cantidad: parseFloat(nuevoProdCantidadCompra), precio_compra: parseFloat(nuevoProdPrecioCompra) },
      ]);
      setMostrarNuevoProductoEnCompra(false);
      limpiarFormNuevoProducto();
      setMensaje({ tipo: 'exito', texto: `"${nuevoProdNombre}" creado y agregado a la compra.` });
      api.productos().then(setProductos);
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
    } finally {
      setCreandoProdEnCompra(false);
    }
  };

  const quitarItemCompra = (idx) => {
    setCompraItems((prev) => prev.filter((_, i) => i !== idx));
    olvidarError();
  };

   const subtotalCompra =
     compraItems.reduce((sum, i) => sum + i.cantidad * i.precio_compra, 0) +
     productosNuevos.reduce((sum, n) => sum + n.cantidad * (Number(n.precio_compra) || 0), 0);
  // Qué le falta a cada producto nuevo (código repetido incluido).
  const faltasNuevos = useMemo(() => {
    const existentes = new Set(productos.map((p) => String(p.codigo || '').trim().toUpperCase()));
    return productosNuevos.map((n, i) => {
      const otros = new Set(productosNuevos.filter((_, j) => j !== i && !_.producto_id).map((x) => String(x.codigo || '').trim().toUpperCase()));
      return n.producto_id ? [] : faltaEnNuevo(n, new Set([...existentes, ...otros]));
    });
  }, [productosNuevos, productos]);
  const nuevosIncompletos = faltasNuevos.filter((f) => f.length > 0).length;
   const totalCompra = Math.max(0, subtotalCompra - (parseFloat(compraCreditoAplicado) || 0));
  // En dólares: los precios de la compra se escriben en US$; al guardar se
  // convierten a soles con el T.C. de la factura (el costo queda en soles).
  const enDolares = dolares && compraMoneda === 'USD';
  const simbolo = enDolares ? 'US$' : 'S/';
  const tcCompra = parseFloat(compraTC);
  const tcValido = Number.isFinite(tcCompra) && tcCompra >= 2 && tcCompra <= 6;
  const aSoles = (usd) => Math.round(Number(usd) * tcCompra * 10000) / 10000;

  // Efectivo que hay en la caja abierta (mismo cálculo que el servidor).
  const efectivoEnCaja = cajaAbierta
    ? (cajaAbierta.monto_inicial || 0) +
      (cajaAbierta.ventas_efectivo || 0) +
      (cajaAbierta.ingresos_total || 0) -
      (cajaAbierta.retiros_total || 0) -
      (cajaAbierta.gastos_total || 0)
    : 0;
  const cajaNoAlcanza = !enDolares && compraTipoPago === 'EFECTIVO_CAJA' && totalCompra > efectivoEnCaja + 0.005;

  // Tipo de cambio oficial de venta de la fecha de la factura (editable).
  const traerTipoCambio = (fecha) => {
    if (!fecha) return;
    setAvisoTC({ tipo: 'info', texto: 'Trayendo el tipo de cambio oficial…' });
    api
      .dolaresTipoCambio(fecha)
      .then((tc) => {
        setCompraTC(String(tc.venta));
        setAvisoTC({
          tipo: 'info',
          texto:
            tc.fecha_publicada && tc.fecha_publicada !== tc.fecha
              ? `Oficial de venta (ese día no hubo publicación: se usa el del ${tc.fecha_publicada}). Cámbialo si tu factura trae otro.`
              : 'Oficial de venta de esa fecha. Cámbialo si tu factura trae otro.',
        });
      })
      .catch(() => setAvisoTC({ tipo: 'error', texto: 'No se pudo traer el tipo de cambio: escríbelo a mano (el de venta de tu factura).' }));
  };

  const cambiarMonedaCompra = (moneda) => {
    setCompraMoneda(moneda);
    olvidarError();
    if (moneda === 'USD') {
      // La caja y el crédito del proveedor están en soles.
      if (compraTipoPago === 'EFECTIVO_CAJA') setCompraTipoPago('EFECTIVO');
      setCompraCreditoAplicado('');
      if (!compraTC) traerTipoCambio(compraFechaComprobante);
    } else {
      setAvisoTC(null);
    }
  };

  const abrirNuevaCompra = () => {
    setMensaje(null);
    setMostrarNuevaCompra(true);
    // Con caja abierta, por defecto se paga con su efectivo (así el cuadre
    // del cierre ya lo descuenta); sin caja, efectivo de otro lado.
    setCajaAbierta(null);
    setCompraTipoPago('EFECTIVO');
    setCompraTipoComprobante('');
    setCompraNumeroComprobante('');
    setCompraMoneda('PEN');
    setCompraFechaComprobante(hoyLima());
    setCompraTC('');
    setAvisoTC(null);
    api
      .cajaAbierta()
      .then((caja) => {
        setCajaAbierta(caja || null);
        // Si ya eligió dólares mientras cargaba, no se pasa a la caja (está en soles).
        if (caja) setCompraTipoPago((actual) => (actual === 'EFECTIVO' ? 'EFECTIVO_CAJA' : actual));
      })
      .catch(() => {});
  };

  const guardarCompra = async () => {
    if (!compraProveedorId || compraItems.length + productosNuevos.length === 0) {
      setMensaje({ tipo: 'error', texto: 'Elige un proveedor y agrega al menos un producto.' });
      return;
    }
    if (nuevosIncompletos > 0) {
      setMensaje({
        tipo: 'error',
        texto: `Completa ${nuevosIncompletos === 1 ? 'el producto nuevo' : `los ${nuevosIncompletos} productos nuevos`} (lo marcado en rojo) o quítalo${nuevosIncompletos === 1 ? '' : 's'} con ✕.`,
      });
      return;
    }
    if (enDolares && (!compraFechaComprobante || !tcValido)) {
      setMensaje({ tipo: 'error', texto: 'Compra en dólares: escribe la fecha de la factura y su tipo de cambio (entre 2 y 6).' });
      return;
    }
    if (cajaNoAlcanza) {
      setMensaje({
        tipo: 'error',
        texto: `En la caja solo hay S/ ${Math.max(0, efectivoEnCaja).toFixed(2)} en efectivo. Si la pagas con plata de otro lado, elige "Efectivo (no de la caja)".`,
      });
      return;
    }
    setGuardandoCompra(true);
    try {
      // 1) Los productos nuevos del Excel se crean primero (la compra necesita
      // su id). Uno ya creado guarda su id: si algo falla y se reintenta, no se duplica.
      const creados = [];
      let avisoNuevos = '';
      for (let i = 0; i < productosNuevos.length; i += 1) {
        const n = productosNuevos[i];
        if (n.producto_id) {
          creados.push(n);
          continue;
        }
        let creado;
        try {
          creado = await api.productoCrear({
            codigo: n.codigo.trim(),
            nombre: n.nombre.trim(),
            descripcion: n.aplicacion || null,
            precio: Number(n.precio),
            stock: 0,
            stock_minimo: 0,
            unidad_medida: (n.suelto ? n.unidad_base : n.unidad) || 'UNIDAD',
            lleva_vencimiento: !!n.lleva_vencimiento,
            categoria_id: parseInt(n.categoria_id, 10),
            // Se vende suelto: el costo es por unidad (la caja entera / lo que trae).
            // En dólares, el costo del producto se guarda en soles.
            precio_compra: (() => {
              const costo = enDolares ? aSoles(n.precio_compra) : Number(n.precio_compra);
              return n.suelto ? Math.round((costo / Number(n.factor)) * 1e6) / 1e6 : costo;
            })(),
          });
        } catch (e) {
          setProductosNuevos(productosNuevos.map((x, j) => (j < i ? creados[j] || x : x)));
          throw new Error(`No se pudo crear "${n.nombre}": ${e.message}`, { cause: e });
        }
        const conId = { ...n, producto_id: creado.producto_id };
        creados.push(conId);
        // Se vende suelto: su caja (y su blíster) como presentaciones.
        if (n.suelto) {
          const factor = Number(n.factor);
          const lista = [{ nombre: 'Caja', factor, precio: Number(n.precio_caja) > 0 ? Number(n.precio_caja) : Math.round(Number(n.precio) * factor * 100) / 100 }];
          if (Number(n.blister_factor) > 1 && Number(n.blister_precio) > 0) {
            lista.push({ nombre: 'Blíster', factor: Number(n.blister_factor), precio: Number(n.blister_precio) });
          }
          await api.presentacionesGuardar(creado.producto_id, { presentaciones: lista, precios_mayor: [] }).catch(() => {
            avisoNuevos = ' Revisa en Productos la caja o el blíster de los productos nuevos.';
          });
        }
        // Marca y N.° de parte (ficha del repuesto) y Precio 2 / 3: si fallan, el producto ya existe y se corrige en Productos.
        if (n.marca || n.numero_parte) {
          await api.repuestoGuardar(creado.producto_id, { marca: n.marca || null, numero_parte: n.numero_parte || null, codigos: [] }).catch(() => {
            avisoNuevos = ' Revisa en Productos la marca o el N.° de parte de los productos nuevos.';
          });
        }
        if (n.precio_2 || n.precio_3) {
          await api.preciosVentaGuardar(creado.producto_id, { precio_2: n.precio_2 || null, precio_3: n.precio_3 || null }).catch(() => {
            avisoNuevos = ' Revisa en Productos el Precio 2 / 3 de los productos nuevos.';
          });
        }
      }
      if (creados.length) setProductosNuevos(creados);
      const itemsNuevos = creados.map((n) => {
        const it = { producto_id: n.producto_id, cantidad: n.cantidad, precio_compra: Number(n.precio_compra) };
        if (!n.suelto) return it;
        const enUnidades = aUnidades(it, { nombre: 'Caja', factor: Number(n.factor) });
        return { producto_id: enUnidades.producto_id, cantidad: enUnidades.cantidad, precio_compra: enUnidades.precio_compra };
      });
      const respuesta = await api.compraCrear({
        proveedor_id: parseInt(compraProveedorId, 10),
        fecha_compra: hoyLima(),
        items: [
          ...compraItems.map((i) => ({ producto_id: i.producto_id, cantidad: i.cantidad, precio_compra: i.precio_compra })),
          ...itemsNuevos,
        ],
        tipo_pago: compraTipoPago,
        tipo_comprobante: compraTipoComprobante || null,
        factura_numero: compraTipoComprobante ? compraNumeroComprobante.trim() || null : null,
        credito_aplicado: enDolares ? 0 : parseFloat(compraCreditoAplicado) || 0,
        usuario_id: 1,
        // Dólares: los precios van en US$ y el servidor los pasa a soles.
        ...(enDolares ? { moneda: 'USD', tipo_cambio: tcCompra, fecha_comprobante: compraFechaComprobante } : {}),
      });
      const itemsGuardados = enDolares ? [] : compraItems;
      setMostrarNuevaCompra(false);
      setCompraProveedorId('');
      setCompraItems([]);
      let textoPrecios = '';
      // Venta en tabla: con la compra ya guardada, los precios de venta nuevos
      // del Excel (por "Importar productos" -> Actualizar: solo cambia precios).
      // Precios de venta: los del Excel (si traía P1/P2/P3) y los que el dueño cambió en "Subieron de costo".
      const cambiosExcel = [
        ...(aplicarPrecios ? preciosNuevos : []),
        ...subidasConCambio(subidasCosto).filter((c) => !(aplicarPrecios && preciosNuevos.some((p) => p.producto_id === c.producto_id))),
      ];
      // Lo escrito a mano en "P. venta" de cada línea manda sobre lo del Excel.
      const cambiosMano = cambiosVentaEnLineas(itemsGuardados, productos);
      const cambiosVenta = [...cambiosExcel.filter((c) => !cambiosMano.some((m) => m.producto_id === c.producto_id)), ...cambiosMano];
      if (cambiosVenta.length > 0) {
        try {
          const r = await api.productosImportar({
            filas: filasDePrecios(cambiosVenta, productos),
            existentes: 'ACTUALIZAR',
            solo_revisar: false,
          });
          textoPrecios = ` Precios de venta actualizados: ${r.actualizados}.`;
          if (r.errores > 0) textoPrecios += ` ${r.errores} no se pudieron actualizar: revísalos en Productos.`;
        } catch (e) {
          textoPrecios = ` Ojo: los precios de venta NO se actualizaron (${e.message}). Cámbialos en Productos.`;
        }
      }
      setPreciosNuevos([]);
      setSubidasCosto([]);
      setProductosNuevos([]);
      const textoNuevos = creados.length ? ` Productos nuevos creados: ${creados.length}.` : '';
      setMensaje({
        tipo: textoPrecios.includes('NO se actualizaron') ? 'error' : 'exito',
        texto: `${respuesta?.message || 'Compra registrada.'} Ahora puedes recibirla cuando llegue la mercadería.${textoNuevos}${textoPrecios}${avisoNuevos}`,
      });
      cargarTodo();
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
    } finally {
      setGuardandoCompra(false);
    }
  };

  // Abre una compra solo para ver qué productos (con su código) trajo.
  const verCompra = async (compra) => {
    setMensaje(null);
    try {
      const detalle = await api.compraDetalle(compra.id);
      setCompraVista({ compra, items: detalle.items });
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
    }
  };

  const abrirRecepcion = async (compra) => {
    setMensaje(null);
    setFaltaEnRecepcion(null);
    try {
      const detalle = await api.compraDetalle(compra.id);
      setCompraSeleccionada(detalle);
      setItemsRecepcion(
        detalle.items.map((it) => ({
          detalle_id: it.id,
          codigo: codigoDe(it),
          producto_nombre: it.producto_nombre,
          lleva_vencimiento: it.lleva_vencimiento,
          cantidad_pedida: it.cantidad,
          cantidad_recibida: String(it.cantidad),
          cantidad_conforme: String(it.cantidad),
          fecha_vencimiento: '',
          numero_lote: '',
        }))
      );
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
    }
  };

  const cambiarItemRecepcion = (idx, campo, valor) => {
    setItemsRecepcion((prev) => prev.map((it, i) => (i === idx ? { ...it, [campo]: valor } : it)));
  };

  const confirmarRecepcion = async () => {
    setFaltaEnRecepcion(null);
    for (const it of itemsRecepcion) {
      const conforme = parseFloat(it.cantidad_conforme) || 0;
      if (!it.lleva_vencimiento || conforme <= 0) continue;
      const texto = !it.fecha_vencimiento
        ? `Falta la fecha de vencimiento del lote para "${it.producto_nombre}".`
        : it.fecha_vencimiento < hoyLima()
          ? `El lote de "${it.producto_nombre}" ya venció (${it.fecha_vencimiento.split('-').reverse().join('/')}): no se puede recibir para vender.`
          : null;
      if (texto) {
        setMensaje({ tipo: 'error', texto });
        setFaltaEnRecepcion(it.detalle_id);
        return;
      }
    }
    setRecibiendo(true);
    try {
      const resultado = await api.compraRecibir({
        compra_id: compraSeleccionada.id,
        items: itemsRecepcion.map((it) => ({
          detalle_id: it.detalle_id,
          cantidad_recibida: parseFloat(it.cantidad_recibida) || 0,
          cantidad_conforme: parseFloat(it.cantidad_conforme) || 0,
          fecha_vencimiento: it.lleva_vencimiento ? it.fecha_vencimiento : null,
          numero_lote: it.lleva_vencimiento ? it.numero_lote.trim() || null : null,
        })),
      });
      setMensaje({ tipo: 'exito', texto: resultado.message });
      setCompraSeleccionada(null);
      setItemsRecepcion([]);
      cargarTodo();
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
    } finally {
      setRecibiendo(false);
    }
  };

  const cerrarModalCompra = () => {
    setMostrarNuevaCompra(false);
    setSubidasCosto([]);
    setProductosNuevos([]);
    setPreciosNuevos([]);
    setMostrarNuevoProductoEnCompra(false);
    limpiarFormNuevoProducto();
    setCompraCreditoAplicado('');
  };
  const abrirDevolucion = async (compra) => {
    setMensaje(null);
    try {
      const detalle = await api.compraDetalle(compra.id);
      setCompraParaDevolver(detalle);
      setDevMotivo('DAÑADO');
      setDevDetalleMotivo('');
      setItemsDevolucion(
        detalle.items
          .map((it) => {
            const danado = it.cantidad_recibida - it.cantidad_conforme;
            const faltante = it.cantidad - it.cantidad_recibida;
            const total = danado + faltante;
            const partes = [];
            if (danado > 0.001) partes.push(`${danado} dañado(s)`);
            if (faltante > 0.001) partes.push(`${faltante} extraviado(s)`);
            return {
              detalle_compra_id: it.id,
              producto_id: it.producto_id,
              codigo: codigoDe(it),
              producto_nombre: it.producto_nombre,
              precio_compra: it.precio_compra,
              total,
              descripcion: partes.join(' + '),
            };
          })
          .filter((it) => it.total > 0.001)
      );
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
    }
  };

 

  const registrarDevolucion = async () => {
        const items = itemsDevolucion.map((it) => ({
      detalle_compra_id: it.detalle_compra_id,
      producto_id: it.producto_id,
      cantidad_devuelta: it.total,
      precio_compra: it.precio_compra,
      motivo_item: it.descripcion,
    }));

    if (items.length === 0) {
      setMensaje({ tipo: 'error', texto: 'Indica cuántas unidades devuelves de al menos un producto.' });
      return;
    }

    setRegistrandoDevolucion(true);
    try {
      const resultado = await api.devolucionProveedorRegistrar({
        compra_id: compraParaDevolver.id,
        motivo: devMotivo,
        detalle_motivo: devDetalleMotivo || null,
        items,
        notas: null,
        usuario_id: 1,
      });
      setMensaje({ tipo: 'exito', texto: resultado.message });
      setCompraParaDevolver(null);
      setItemsDevolucion([]);
      cargarTodo();
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
    } finally {
      setRegistrandoDevolucion(false);
    }
  };

  const abrirResolver = (dev) => {
    setMensaje(null);
    setDevolucionAResolver(dev);
    setResolverEstado('ACEPTADA');
    setResolverTipo('CREDITO');
    setResolverNotas('');
    setResolverNotaCredito('');
  };

  const abrirNotaCredito = (dev) => {
    setMensaje(null);
    setNotaCreditoEditando(dev);
    setNotaCreditoTexto(dev.nota_credito_proveedor || '');
  };

  const guardarNotaCredito = async () => {
    setGuardandoNotaCredito(true);
    try {
      const resultado = await api.devolucionProveedorNotaCredito(notaCreditoEditando.id, notaCreditoTexto.trim() || null);
      setMensaje({ tipo: 'exito', texto: resultado.message });
      setNotaCreditoEditando(null);
      cargarTodo();
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
    } finally {
      setGuardandoNotaCredito(false);
    }
  };

  const confirmarResolucion = async () => {
    setResolviendo(true);
    try {
      const resultado = await api.devolucionProveedorResolver(devolucionAResolver.id, {
        estado: resolverEstado,
        tipo_resolucion: resolverEstado === 'ACEPTADA' ? resolverTipo : null,
        notas: resolverNotas || null,
        nota_credito_proveedor: resolverEstado === 'ACEPTADA' ? resolverNotaCredito.trim() || null : null,
      });
      setMensaje({ tipo: 'exito', texto: resultado.message });
      setDevolucionAResolver(null);
      cargarTodo();
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.message });
    } finally {
      setResolviendo(false);
    }
  };

  // El error de lo que se está haciendo en una ventana se muestra dentro de
  // ella (arriba de la página quedaría tapado por la ventana).
  const errorEnVentana =
    mensaje?.tipo === 'error' ? (
      <p className="prov-mensaje prov-mensaje-error prov-mensaje-ventana" role="alert">
        {mensaje.texto}
      </p>
    ) : null;

  return (
    <div className="prov-layout">
      {exportandoPedido && <ExportarPedido productos={productos} categorias={categorias} repuestos={repuestos} onCerrar={() => setExportandoPedido(false)} />}
      <div className="prov-header">
        <h1>Proveedores</h1>
        <div className="prov-tabs">
          <button className={vista === 'COMPRAS' ? 'activo' : ''} onClick={() => setVista('COMPRAS')}>Compras</button>
          <button className={vista === 'PROVEEDORES' ? 'activo' : ''} onClick={() => setVista('PROVEEDORES')}>Proveedores</button>
          <button className={vista === 'DEVOLUCIONES' ? 'activo' : ''} onClick={() => setVista('DEVOLUCIONES')}>Devoluciones</button>
        </div>
        {vista === 'COMPRAS' && (
          <button className="prov-boton-nuevo" onClick={abrirNuevaCompra}>+ Nueva compra</button>
        )}
        {vista === 'COMPRAS' && pedidosExcel && (
          <button type="button" className="pedido-boton-exportar" onClick={() => setExportandoPedido(true)}>
            ⬇ Exportar pedido
          </button>
        )}
        {vista === 'PROVEEDORES' && (
          <button className="prov-boton-nuevo" onClick={() => {
            setMensaje(null);
            setMostrarNuevoProveedor(true);
          }}>+ Nuevo proveedor</button>
        )}
      </div>

      {mensaje && <p className={`prov-mensaje prov-mensaje-${mensaje.tipo}`}>{mensaje.texto}</p>}

      {cargando ? (
        <p className="prov-cargando">Cargando...</p>
      ) : vista === 'COMPRAS' ? (
        <div className="prov-tabla-wrapper">
          <table className="prov-tabla">
            <thead>
              <tr>
                <th>Folio</th><th>Proveedor</th><th>Comprobante</th><th>Fecha</th><th>Total</th><th>Estado</th><th>Pago</th><th></th>
              </tr>
            </thead>
            <tbody>
              {compras.map((c) => (
                <tr key={c.id}>
                  <td>{c.folio}</td>
                  <td>{c.proveedor_nombre}</td>
                  <td>{textoComprobanteCompra(c)}</td>
                  <td>{c.fecha_compra}</td>
                  <td>
                    {c.moneda === 'USD' && c.total_moneda != null ? (
                      <>
                        US$ {c.total_moneda.toFixed(2)}
                        <small className="prov-equivale-lista">S/ {c.total.toFixed(2)} · T.C. {Number(c.tipo_cambio).toFixed(3)}</small>
                      </>
                    ) : (
                      <>S/ {c.total.toFixed(2)}</>
                    )}
                  </td>
                 <td>
                         <span className={`prov-badge prov-badge-${c.estado.toLowerCase()}`}>{c.estado}</span>
                            {(c.unidades_danadas + c.unidades_faltantes - c.unidades_ya_devueltas) > 0.001 && (
                            <span className="prov-nota-parcial">
                                {(c.unidades_danadas + c.unidades_faltantes - c.unidades_ya_devueltas).toFixed(0)} unidad(es) por reclamar
                            </span>
                            )}
                        </td>
                        <td>{c.estado_pago}</td>
                        <td>
                            <button className="prov-boton-ver" onClick={() => verCompra(c)} aria-label={`Ver la compra ${c.folio}`}>
                              Ver
                            </button>
                            {c.estado === 'PENDIENTE' && (
                            <button className="prov-boton-recibir" onClick={() => abrirRecepcion(c)}>Recibir</button>
                            )}
                            {(c.estado === 'RECIBIDA' || c.estado === 'PARCIAL') && ((c.unidades_danadas + c.unidades_faltantes - c.unidades_ya_devueltas) > 0.001) && (
                            <button className="prov-boton-devolver" onClick={() => abrirDevolucion(c)}>
                                Reclamar ({(c.unidades_danadas + c.unidades_faltantes - c.unidades_ya_devueltas).toFixed(0)})
                            </button>
                            )}
                   </td>
                </tr>
              ))}
              {compras.length === 0 && (
                <tr><td colSpan={7} className="prov-sin-resultados">No hay compras registradas.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      ) : vista === 'PROVEEDORES' ? (
        <div className="prov-tabla-wrapper">
          <table className="prov-tabla">
            <thead>
              <tr><th>Nombre</th><th>Teléfono</th><th>Documento</th><th>Crédito disponible</th></tr>
            </thead>
            <tbody>
              {proveedores.map((p) => (
                <tr key={p.id}>
                  <td>{p.nombre}</td>
                  <td>{p.telefono || '—'}</td>
                  <td>{p.tipo_documento} {p.numero_documento || ''}</td>
                  <td>{p.credito_disponible > 0 ? <strong className="prov-credito">S/ {p.credito_disponible.toFixed(2)}</strong> : '—'}</td>
                </tr>
              ))}
              {proveedores.length === 0 && (
                <tr><td colSpan={4} className="prov-sin-resultados">No hay proveedores registrados.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="prov-tabla-wrapper">
          <table className="prov-tabla">
            <thead>
              <tr><th>Folio</th><th>Proveedor</th><th>Fecha</th><th>Motivo</th><th>Monto</th><th>Estado</th><th></th></tr>
            </thead>
            <tbody>
              {devoluciones.map((d) => (
                <tr key={d.id}>
                  <td>{d.folio}</td>
                  <td>{d.proveedor_nombre}</td>
                  <td>{fechaHoraLima(d.fecha)}</td>
                  <td>{d.motivo}</td>
                  <td>S/ {d.monto_devolucion.toFixed(2)}</td>
                  <td>
                    <span className={`prov-badge prov-badge-${d.estado.toLowerCase()}`}>{d.estado}</span>
                    {d.tipo_resolucion && <span className="prov-nota-parcial">{d.tipo_resolucion}</span>}
                    {d.nota_credito_proveedor && <span className="prov-nota-credito">NC {d.nota_credito_proveedor}</span>}
                  </td>
                  <td>
                    {d.estado === 'PENDIENTE' && (
                      <button className="prov-boton-recibir" onClick={() => abrirResolver(d)}>Resolver</button>
                    )}
                    {d.estado === 'ACEPTADA' && (
                      <button className="prov-boton-nota-credito" onClick={() => abrirNotaCredito(d)}>
                        {d.nota_credito_proveedor ? 'Editar N.° NC' : 'Anotar N.° NC'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {devoluciones.length === 0 && (
                <tr><td colSpan={7} className="prov-sin-resultados">No hay devoluciones registradas.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {mostrarNuevoProveedor && (
        <div className="prov-modal-overlay" onClick={() => setMostrarNuevoProveedor(false)}>
          <div className="prov-modal" onClick={(e) => e.stopPropagation()}>
            <h2>Nuevo proveedor</h2>
            <div className="prov-campo-fila">
              <div className="prov-campo">
                <label>Tipo</label>
                <select
                  value={formProveedor.tipo_documento}
                  onChange={(e) => {
                    setProveedorEncontrado(null);
                    setFormProveedor({ ...formProveedor, tipo_documento: e.target.value, numero_documento: '' });
                  }}
                >
                  <option value="RUC">RUC</option>
                  <option value="DNI">DNI</option>
                </select>
              </div>
              <div className="prov-campo">
                <label>Número</label>
                <input
                  value={formProveedor.numero_documento}
                  inputMode="numeric"
                  placeholder={formProveedor.tipo_documento === 'RUC' ? '11 dígitos' : '8 dígitos'}
                  onChange={(e) => cambiarDocumentoProveedor(e.target.value)}
                  autoFocus
                />
              </div>
            </div>
            {consultandoProveedor && <p className="prov-ayuda-doc">Buscando en SUNAT…</p>}
            {!consultandoProveedor && proveedorEncontrado === true && (
              <p className="prov-ayuda-doc prov-ayuda-ok">✓ Datos traídos de SUNAT. Puedes corregirlos.</p>
            )}
            {!consultandoProveedor && proveedorEncontrado === false && (
              <p className="prov-ayuda-doc">No se encontró ese número. Escribe los datos a mano.</p>
            )}
            <div className="prov-campo">
              <label>Nombre o razón social</label>
              <input value={formProveedor.nombre} onChange={(e) => setFormProveedor({ ...formProveedor, nombre: e.target.value })} />
            </div>
            <div className="prov-campo">
              <label>Dirección</label>
              <input value={formProveedor.direccion} onChange={(e) => setFormProveedor({ ...formProveedor, direccion: e.target.value })} />
            </div>
            <div className="prov-campo">
              <label>Teléfono</label>
              <input value={formProveedor.telefono} onChange={(e) => setFormProveedor({ ...formProveedor, telefono: e.target.value })} />
            </div>
            {errorEnVentana}
            <div className="prov-modal-acciones">
              <button className="prov-boton-cancelar" onClick={() => setMostrarNuevoProveedor(false)}>Cancelar</button>
              <button className="prov-boton-guardar" onClick={guardarProveedor} disabled={guardandoProveedor}>
                {guardandoProveedor ? 'Guardando...' : 'Registrar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {mostrarNuevaCompra && (
        <div className="prov-modal-overlay" onClick={cerrarModalCompra}>
          <div className="prov-modal prov-modal-grande" onClick={(e) => e.stopPropagation()}>
            <h2>Nueva compra</h2>
                      <div className="prov-campo">
              <label>Proveedor</label>
              <select value={compraProveedorId} onChange={(e) => { setCompraProveedorId(e.target.value); setCompraCreditoAplicado(''); }}>
                <option value="">Selecciona...</option>
                {proveedores.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
              </select>
            </div>

            {compraProveedorId && (() => {
              const proveedorSel = proveedores.find((p) => p.id === parseInt(compraProveedorId, 10));
              const creditoDisp = proveedorSel?.credito_disponible || 0;
              // El crédito del proveedor está en soles: no va en una compra en dólares.
              if (creditoDisp <= 0 || enDolares) return null;
              return (
                <div className="prov-credito-caja">
                  <span>Crédito disponible con este proveedor: <strong>S/ {creditoDisp.toFixed(2)}</strong></span>
                  <div className="prov-campo">
                    <label>Aplicar crédito a esta compra (S/)</label>
                    <input
                      type="number"
                      max={creditoDisp}
                      value={compraCreditoAplicado}
                      onChange={(e) => {
                        const val = Math.min(parseFloat(e.target.value) || 0, creditoDisp);
                        setCompraCreditoAplicado(String(val));
                      }}
                    />
                  </div>
                </div>
              );
            })()}
            <div className="prov-campo-fila">
              <div className="prov-campo">
                <label>Comprobante del proveedor</label>
                <select value={compraTipoComprobante} onChange={(e) => setCompraTipoComprobante(e.target.value)}>
                  <option value="">Sin comprobante</option>
                  <option value="FACTURA">Factura</option>
                  <option value="BOLETA">Boleta</option>
                  <option value="NOTA_VENTA">Nota de venta</option>
                </select>
              </div>
              {compraTipoComprobante && (
                <div className="prov-campo">
                  <label>Serie y número</label>
                  <input
                    value={compraNumeroComprobante}
                    placeholder={compraTipoComprobante === 'FACTURA' ? 'F001-00001234' : compraTipoComprobante === 'BOLETA' ? 'B001-00001234' : 'N.° de la nota'}
                    onChange={(e) => setCompraNumeroComprobante(e.target.value.toUpperCase())}
                  />
                </div>
              )}
            </div>
            {dolares && (
              <div className="prov-moneda-caja">
                <div className="prov-campo-fila">
                  <div className="prov-campo">
                    <label>Moneda de la factura</label>
                    <select value={compraMoneda} onChange={(e) => cambiarMonedaCompra(e.target.value)}>
                      <option value="PEN">Soles (S/)</option>
                      <option value="USD">Dólares (US$)</option>
                    </select>
                  </div>
                  {enDolares && (
                    <div className="prov-campo">
                      <label>Fecha de la factura</label>
                      <input
                        type="date"
                        value={compraFechaComprobante}
                        max={hoyLima()}
                        onChange={(e) => {
                          setCompraFechaComprobante(e.target.value);
                          traerTipoCambio(e.target.value);
                        }}
                      />
                    </div>
                  )}
                  {enDolares && (
                    <div className="prov-campo">
                      <label>Tipo de cambio (S/ por US$)</label>
                      <input
                        type="number"
                        min="2"
                        max="6"
                        step="0.001"
                        inputMode="decimal"
                        value={compraTC}
                        onChange={(e) => {
                          setCompraTC(e.target.value);
                          setAvisoTC(null);
                          olvidarError();
                        }}
                      />
                    </div>
                  )}
                </div>
                {enDolares && avisoTC && <p className={`prov-nota-caja${avisoTC.tipo === 'error' ? ' prov-nota-caja-falta' : ''}`}>{avisoTC.texto}</p>}
                {enDolares && (
                  <p className="prov-nota-caja">
                    Escribe los precios en dólares, como vienen en la factura. Al registrar, el costo de cada producto queda en soles.
                  </p>
                )}
              </div>
            )}
            <div className="prov-campo">
              <label>Forma de pago</label>
              <select
                value={compraTipoPago}
                onChange={(e) => {
                  setCompraTipoPago(e.target.value);
                  olvidarError();
                }}
              >
                <option value="EFECTIVO_CAJA" disabled={!cajaAbierta || enDolares}>
                  {enDolares
                    ? 'Efectivo de la caja (no en compras en dólares)'
                    : cajaAbierta
                      ? 'Efectivo de la caja abierta'
                      : 'Efectivo de la caja (no hay caja abierta)'}
                </option>
                <option value="EFECTIVO">Efectivo (no de la caja)</option>
                <option value="TRANSFERENCIA">Transferencia</option>
                <option value="CREDITO">Crédito</option>
              </select>
              {compraTipoPago === 'EFECTIVO_CAJA' && cajaAbierta && (
                <p className={`prov-nota-caja${cajaNoAlcanza ? ' prov-nota-caja-falta' : ''}`}>
                  {cajaNoAlcanza
                    ? `En la caja hay S/ ${Math.max(0, efectivoEnCaja).toFixed(2)}: no alcanza para esta compra.`
                    : `Se descuenta del efectivo de la caja de ${cajaAbierta.usuario_nombre} (hay S/ ${efectivoEnCaja.toFixed(2)}): el cierre ya lo tendrá en cuenta.`}
                </p>
              )}
              {compraTipoPago === 'EFECTIVO' && (
                <p className="prov-nota-caja">Pagado con plata que no sale de la caja: no cambia el cuadre de caja.</p>
              )}
            </div>
            <div className="prov-agregar-item">
              <BuscadorProducto
                productos={productos}
                valor={compraProductoSel}
                onElegir={(id) => {
                  setCompraProductoSel(id);
                  setCompraComo('');
                  // Elegido el producto, se sigue con la cantidad.
                  if (id) setTimeout(() => cantidadCompraRef.current?.focus(), 0);
                }}
              />
              {(presPorProducto.get(parseInt(compraProductoSel, 10)) || []).length > 0 && (
                <select value={compraComo} onChange={(e) => setCompraComo(e.target.value)} aria-label="Comprado por">
                  <option value="">Por unidad</option>
                  {presPorProducto.get(parseInt(compraProductoSel, 10)).map((x) => (
                    <option key={x.nombre} value={x.nombre}>
                      Por {x.nombre} (x{x.factor})
                    </option>
                  ))}
                </select>
              )}
              <input ref={cantidadCompraRef} type="number" placeholder="Cant." value={compraCantidad} onChange={(e) => setCompraCantidad(e.target.value)} />
              <input type="number" placeholder={compraComo ? `Precio ${compraComo.toLowerCase()}` : 'Precio'} value={compraPrecio} onChange={(e) => setCompraPrecio(e.target.value)} />
              <button onClick={agregarItemCompra}>+ Agregar</button>
            </div>
            {compraProductoSel && !enDolares && (
              <PrecioVentaAlAgregar
                producto={productos.find((p) => p.id === parseInt(compraProductoSel, 10))}
                presentacion={(presPorProducto.get(parseInt(compraProductoSel, 10)) || []).find((x) => x.nombre === compraComo)}
                precio={compraPrecio}
              />
            )}
            {pedidosExcel && enDolares && !tcValido && (
              <p className="prov-nota-caja prov-nota-caja-falta">Escribe el tipo de cambio de la factura para cargar el Excel.</p>
            )}
            {pedidosExcel && (!enDolares || tcValido) && (
              <CargarPedido
                tipoCambio={enDolares ? tcCompra : null}
                productos={productos}
                repuestos={repuestos}
                presentaciones={presentaciones ? presPorProducto : null}
                proveedorId={compraProveedorId ? parseInt(compraProveedorId, 10) : null}
                onCargar={(nuevos, precios, subidas, sinRegistrar, tres) => {
                  // Un producto que ya estaba en la lista toma lo del Excel.
                  setCompraItems((prev) => [...prev.filter((i) => !nuevos.some((n) => n.producto_id === i.producto_id)), ...nuevos]);
                  setPreciosNuevos(precios || []);
                  setAplicarPrecios(true);
                  setSubidasCosto(subidas || []);
                  setConTresPrecios(!!tres);
                  const codigos = codigosNuevos(productos, (sinRegistrar || []).length, [], repuestos ? 'REP' : 'PROD');
                  setProductosNuevos(
                    (sinRegistrar || []).map((n, i) => {
                      // Farmacia: lo que llega por caja ("X 100 TAB") se vende suelto.
                      const guess = presentaciones ? adivinarSuelto(n.nombre, n.unidadTexto) : { suelto: false };
                      return {
                        ...n,
                        codigo: codigos[i],
                        categoria_id: '',
                        precio: null,
                        precio_2: null,
                        precio_3: null,
                        suelto: guess.suelto,
                        // Farmacia: los medicamentos vencen (al recibir se pide lote y vencimiento).
                        lleva_vencimiento: farmacia,
                        factor: guess.factor,
                        unidad_base: guess.unidad || 'UNIDAD',
                        precio_caja: null,
                        blister_factor: null,
                        blister_precio: null,
                      };
                    })
                  );
                  olvidarError();
                }}
              />
            )}
            {pedidosExcel && <PreciosNuevos cambios={preciosNuevos} aplicar={aplicarPrecios} onAplicar={setAplicarPrecios} />}
            {pedidosExcel && <SubioCosto subidas={subidasCosto} tresPrecios={conTresPrecios} onCambio={setSubidasCosto} />}
            {pedidosExcel && (
              <ProductosNuevos
                simbolo={simbolo}
                nuevos={productosNuevos}
                categorias={categorias}
                tresPrecios={conTresPrecios}
                repuestos={repuestos}
                vendeSuelto={presentaciones}
                onCategoriaCreada={(c) => setCategorias((prev) => (prev.some((x) => x.id === c.id) ? prev : [...prev, c]))}
                unidadesActivas={unidadesActivas}
                faltas={faltasNuevos}
                onCambio={setProductosNuevos}
              />
            )}
            {variantes && (
              <button className="prov-boton-producto-nuevo prov-boton-tallas" onClick={() => setEligiendoModelo({ buscar: '' })}>
                👕 Agregar prendas por tallas y colores
              </button>
            )}
            <button className="prov-boton-producto-nuevo" onClick={() => setMostrarNuevoProductoEnCompra((v) => !v)}>
              {variantes ? '🆕 Crear producto nuevo sin tallas' : '🆕 ¿No está en la lista? Crear producto nuevo'}
            </button>
            {mostrarNuevoProductoEnCompra && (
              <div className="prov-nuevo-prod-caja">
                <p className="prov-nuevo-prod-titulo">Crear producto nuevo</p>
                <div className="prov-campo-fila">
                  <div className="prov-campo">
                    <label>Código</label>
                    <input value={nuevoProdCodigo} onChange={(e) => setNuevoProdCodigo(e.target.value)} />
                  </div>
                  <div className="prov-campo">
                    <label>Nombre</label>
                    <input value={nuevoProdNombre} onChange={(e) => setNuevoProdNombre(e.target.value)} />
                  </div>
                </div>
                <div className="prov-campo-fila">
                  <div className="prov-campo">
                    <label>Categoría</label>
                    <select value={nuevoProdCategoria} onChange={(e) => setNuevoProdCategoria(e.target.value)}>
                      <option value="">Selecciona...</option>
                      {categorias.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                    </select>
                  </div>
                  <div className="prov-campo">
                    <label>Unidad</label>
                    <select value={nuevoProdUnidad} onChange={(e) => setNuevoProdUnidad(e.target.value)}>
                      {opcionesUnidad(unidadesActivas, nuevoProdUnidad).map((u) => (
                        <option key={u.valor} value={u.valor}>
                          {u.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="prov-campo-fila">
                  <div className="prov-campo">
                    <label>Precio de venta (S/)</label>
                    <input type="number" value={nuevoProdPrecioVenta} onChange={(e) => setNuevoProdPrecioVenta(e.target.value)} />
                  </div>
                  <div className="prov-campo prov-campo-checkbox-vert">
                    <label>
                      <input type="checkbox" checked={nuevoProdLleveVencimiento} onChange={(e) => setNuevoProdLleveVencimiento(e.target.checked)} />
                      Es perecible
                    </label>
                  </div>
                </div>
                <p className="prov-nuevo-prod-subtitulo">¿Cuánto llega en esta compra?</p>
                <div className="prov-campo-fila">
                  <div className="prov-campo">
                    <label>Cantidad</label>
                    <input type="number" value={nuevoProdCantidadCompra} onChange={(e) => setNuevoProdCantidadCompra(e.target.value)} />
                  </div>
                  <div className="prov-campo">
                    <label>Precio de compra ({simbolo})</label>
                    <input type="number" value={nuevoProdPrecioCompra} onChange={(e) => setNuevoProdPrecioCompra(e.target.value)} />
                  </div>
                </div>
                <div className="prov-nuevo-prod-acciones">
                  <button onClick={() => setMostrarNuevoProductoEnCompra(false)}>Cancelar</button>
                  <button className="prov-boton-crear-agregar" onClick={crearProductoYAgregarloACompra} disabled={creandoProdEnCompra}>
                    {creandoProdEnCompra ? 'Creando...' : 'Crear y agregar a la compra'}
                  </button>
                </div>
              </div>
            )}
            <div className="prov-items-lista">
              {pedidosExcel && compraItems.length > 0 && (
                // Qué es cada número de la fila (el costo es el precio de compra, no el de venta).
                <div className="prov-item-fila pedido-items-titulos" aria-hidden="true">
                  <span>Producto</span>
                  <span>Cantidad × Costo c/u</span>
                  <span>Subtotal</span>
                  <span className="pedido-items-hueco" />
                </div>
              )}
              {compraItems.map((it, idx) => (
                <div key={idx} className="prov-item-fila">
                  <span>
                    {it.codigo && <span className="prov-codigo">{it.codigo}</span>}
                    {it.nombre}
                    {it.compradoComo && (
                      <span className="prov-comprado-como">
                        Compraste {it.compradoComo.cantidad} {it.compradoComo.nombre} (x{it.compradoComo.factor}) a {simbolo}{' '}
                        {Number(it.compradoComo.precio).toFixed(2)} → entran {it.cantidad} unidades
                      </span>
                    )}
                    {/* En una compra en dólares el costo no está en soles: no se compara. */}
                    {!enDolares && (
                      <PrecioVentaEnCompra
                        producto={productos.find((p) => p.id === it.producto_id)}
                        costo={it.precio_compra}
                        nuevo={it.precio_venta_nuevo}
                        // Cambiar precios de venta es del administrador (el servidor lo exige).
                        onCambiar={esAdmin ? (texto) => cambiarVentaItem(idx, texto) : null}
                      />
                    )}
                  </span>
                  {pedidosExcel ? (
                    // Lo cargado desde Excel se revisa aquí mismo: cantidad y costo editables.
                    <span className="pedido-item-editable">
                      {/* Se aplica al salir del campo, así se pueden escribir decimales (37.50). */}
                      <input
                        key={`c-${it.producto_id}-${it.cantidad}`}
                        type="number"
                        min="0"
                        step="any"
                        inputMode="decimal"
                        aria-label={`Cantidad de ${it.nombre}`}
                        defaultValue={it.cantidad}
                        onBlur={(e) => cambiarItemCompra(idx, 'cantidad', e.target.value)}
                      />
                      × {simbolo}
                      <input
                        key={`p-${it.producto_id}-${it.precio_compra}`}
                        type="number"
                        min="0"
                        step="any"
                        inputMode="decimal"
                        aria-label={`Costo de ${it.nombre}`}
                        defaultValue={it.precio_compra}
                        onBlur={(e) => cambiarItemCompra(idx, 'precio_compra', e.target.value)}
                      />
                    </span>
                  ) : (
                    <span>
                      {it.cantidad} x {simbolo}{' '}
                      {it.precio_compra < 1 ? it.precio_compra.toFixed(4) : it.precio_compra.toFixed(2)}
                    </span>
                  )}
                  <span>
                    {simbolo} {(it.cantidad * it.precio_compra).toFixed(2)}
                  </span>
                  <button onClick={() => quitarItemCompra(idx)}>🗑</button>
                </div>
              ))}
              {compraItems.length === 0 && productosNuevos.length === 0 && <p className="prov-items-vacio">Aún no agregas productos.</p>}
            </div>
                       {parseFloat(compraCreditoAplicado) > 0 && (
              <div className="prov-resumen-linea">
                <span>Subtotal</span>
                <span>S/ {subtotalCompra.toFixed(2)}</span>
                   </div>
            )}
                {parseFloat(compraCreditoAplicado) > 0 && (
                 <div className="prov-resumen-linea prov-resumen-credito">
                <span>Crédito aplicado</span>
                <span>- S/ {parseFloat(compraCreditoAplicado).toFixed(2)}</span>
                  </div>
                  )}
                 <div className="prov-total-compra">
                 <span>Total a pagar</span>
              <strong>
                {simbolo} {totalCompra.toFixed(2)}
              </strong>
            </div>
            {enDolares && totalCompra > 0 && (
              <p className="prov-equivale">
                {tcValido
                  ? `Equivale a S/ ${(Math.round(totalCompra * tcCompra * 100) / 100).toFixed(2)} (T.C. ${tcCompra.toFixed(3)}): con esto se registra en soles.`
                  : 'Escribe el tipo de cambio para ver cuánto es en soles.'}
              </p>
            )}
            {errorEnVentana}
            <div className="prov-modal-acciones">
              <button className="prov-boton-cancelar" onClick={cerrarModalCompra}>Cancelar</button>
              {nuevosIncompletos > 0 && (
                <span className="pedido-falta-registrar">
                  Falta completar {nuevosIncompletos} producto{nuevosIncompletos === 1 ? ' nuevo' : 's nuevos'}
                </span>
              )}
              <button className="prov-boton-guardar" onClick={guardarCompra} disabled={guardandoCompra || nuevosIncompletos > 0}>
                {guardandoCompra ? 'Guardando...' : 'Registrar compra'}
              </button>
            </div>
          </div>
        </div>
      )}

      {compraVista && (
        <div className="prov-modal-overlay" onClick={() => setCompraVista(null)}>
          <div
            className="prov-modal prov-modal-detalle"
            role="dialog"
            aria-modal="true"
            aria-label={`Compra ${compraVista.compra.folio}`}
            onClick={(e) => e.stopPropagation()}
          >
            <h2>Compra {compraVista.compra.folio}</h2>
            <div className="prov-detalle-datos">
              <div>
                <span>Proveedor</span>
                <strong>{compraVista.compra.proveedor_nombre}</strong>
              </div>
              <div>
                <span>Comprobante</span>
                <strong>{textoComprobanteCompra(compraVista.compra)}</strong>
              </div>
              <div>
                <span>Fecha</span>
                <strong>{compraVista.compra.fecha_compra}</strong>
              </div>
              <div>
                <span>Estado</span>
                <strong>
                  <span className={`prov-badge prov-badge-${compraVista.compra.estado.toLowerCase()}`}>{compraVista.compra.estado}</span>
                </strong>
              </div>
              <div>
                <span>Pago</span>
                <strong>{compraVista.compra.estado_pago}</strong>
              </div>
            </div>
            <div className="prov-detalle-tabla-wrapper">
              <table className="prov-detalle-tabla">
                <thead>
                  <tr>
                    <th>Código</th>
                    <th>Producto</th>
                    <th className="num">Pedido</th>
                    <th className="num">Recibido</th>
                    <th className="num">P. compra</th>
                    <th className="num">Subtotal</th>
                  </tr>
                </thead>
                <tbody>
                  {compraVista.items.map((it) => {
                    const pendiente = compraVista.compra.estado === 'PENDIENTE';
                    const danado = it.cantidad_recibida - it.cantidad_conforme;
                    return (
                      <tr key={it.id}>
                        <td className="prov-detalle-codigo">{codigoDe(it) || '—'}</td>
                        <td>{it.producto_nombre}</td>
                        <td className="num" data-etiqueta="Pedido">{formatoCantidad(it.cantidad)}</td>
                        <td className="num" data-etiqueta="Recibido">
                          <span>
                            {pendiente ? '—' : formatoCantidad(it.cantidad_recibida)}
                            {!pendiente && danado > 0.001 && (
                              <small className="prov-detalle-danado">{formatoCantidad(danado)} dañado(s)</small>
                            )}
                          </span>
                        </td>
                        <td className="num" data-etiqueta="Precio de compra">
                          {it.precio_moneda != null ? (
                            <>
                              US$ {it.precio_moneda.toFixed(2)}
                              <small className="prov-equivale-lista">S/ {it.precio_compra.toFixed(2)}</small>
                            </>
                          ) : (
                            <>S/ {it.precio_compra.toFixed(2)}</>
                          )}
                        </td>
                        <td className="num" data-etiqueta="Subtotal">
                          {it.precio_moneda != null ? (
                            <>
                              US$ {(it.cantidad * it.precio_moneda).toFixed(2)}
                              <small className="prov-equivale-lista">S/ {(it.cantidad * it.precio_compra).toFixed(2)}</small>
                            </>
                          ) : (
                            <>S/ {(it.cantidad * it.precio_compra).toFixed(2)}</>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {compraVista.items.length === 0 && (
                    <tr>
                      <td colSpan={6} className="prov-sin-resultados">
                        Esta compra no tiene productos.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="prov-detalle-total">
              <span>
                {compraVista.items.length} producto{compraVista.items.length === 1 ? '' : 's'}
              </span>
              <strong>
                {compraVista.compra.moneda === 'USD' && compraVista.compra.total_moneda != null
                  ? `Total US$ ${compraVista.compra.total_moneda.toFixed(2)} = S/ ${compraVista.compra.total.toFixed(2)} (T.C. ${Number(compraVista.compra.tipo_cambio).toFixed(3)}, factura del ${compraVista.compra.fecha_comprobante || '—'})`
                  : `Total S/ ${compraVista.compra.total.toFixed(2)}`}
              </strong>
            </div>
            {errorEnVentana}
            <div className="prov-modal-acciones">
              <button className="prov-boton-cancelar" onClick={() => setCompraVista(null)}>
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {compraSeleccionada && (
        <div className="prov-modal-overlay" onClick={() => setCompraSeleccionada(null)}>
          <div className="prov-modal prov-modal-grande" onClick={(e) => e.stopPropagation()}>
            <h2>Recibir mercadería — {compraSeleccionada.folio}</h2>
            <p className="prov-recepcion-nota">Para productos perecibles, indica la fecha de vencimiento del lote que está llegando.</p>
            {itemsRecepcion.map((it, idx) => (
              <div key={it.detalle_id} className="prov-recepcion-item">
                <div className="prov-recepcion-nombre">
                  {it.codigo && <span className="prov-codigo">{it.codigo}</span>}
                  {it.producto_nombre}
                  {it.lleva_vencimiento && <span className="prov-badge-vencimiento">perecible</span>}
                </div>
                <div className="prov-recepcion-campos">
                  <div className="prov-campo"><label>Pedido</label><input value={it.cantidad_pedida} disabled /></div>
                  <div className="prov-campo">
                    <label>Recibido</label>
                    <input type="number" value={it.cantidad_recibida} onChange={(e) => cambiarItemRecepcion(idx, 'cantidad_recibida', e.target.value)} />
                  </div>
                  <div className="prov-campo">
                    <label>Conforme</label>
                    <input type="number" value={it.cantidad_conforme} onChange={(e) => cambiarItemRecepcion(idx, 'cantidad_conforme', e.target.value)} />
                  </div>
                  {it.lleva_vencimiento && (
                    <div className="prov-campo">
                      <label>Vencimiento</label>
                      <input
                        type="date"
                        min={hoyLima()}
                        value={it.fecha_vencimiento}
                        className={faltaEnRecepcion === it.detalle_id ? 'prov-input-falta' : undefined}
                        aria-invalid={faltaEnRecepcion === it.detalle_id || undefined}
                        onChange={(e) => {
                          cambiarItemRecepcion(idx, 'fecha_vencimiento', e.target.value);
                          if (faltaEnRecepcion === it.detalle_id) setFaltaEnRecepcion(null);
                        }}
                      />
                    </div>
                  )}
                  {it.lleva_vencimiento && (
                    <div className="prov-campo">
                      <label>N.° de lote</label>
                      <input
                        value={it.numero_lote}
                        maxLength={40}
                        placeholder="Opcional"
                        onChange={(e) => cambiarItemRecepcion(idx, 'numero_lote', e.target.value)}
                      />
                    </div>
                  )}
                </div>
              </div>
            ))}
            {errorEnVentana}
            <div className="prov-modal-acciones">
              <button className="prov-boton-cancelar" onClick={() => setCompraSeleccionada(null)}>Cancelar</button>
              <button className="prov-boton-guardar" onClick={confirmarRecepcion} disabled={recibiendo}>
                {recibiendo ? 'Procesando...' : 'Confirmar recepción'}
              </button>
            </div>
          </div>
        </div>
      )}

      {compraParaDevolver && (
        <div className="prov-modal-overlay" onClick={() => setCompraParaDevolver(null)}>
          <div className="prov-modal prov-modal-grande" onClick={(e) => e.stopPropagation()}>
            <h2>Devolver a proveedor — {compraParaDevolver.folio}</h2>
             <p className="prov-recepcion-nota">
              Incluye lo dañado (que sí tienes en mano) y lo extraviado (que nunca llegó) — en ambos casos ya pagaste por esas unidades, así que el crédito debe cubrir el total.
            </p>

            <div className="prov-campo-fila">
              <div className="prov-campo">
                <label>Motivo</label>
                <select value={devMotivo} onChange={(e) => setDevMotivo(e.target.value)}>
                  {MOTIVOS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select>
              </div>
              <div className="prov-campo">
                <label>Detalle (opcional)</label>
                <input value={devDetalleMotivo} onChange={(e) => setDevDetalleMotivo(e.target.value)} />
              </div>
            </div>

            {itemsDevolucion.map((it) => (
              <div key={it.detalle_compra_id} className="prov-recepcion-item">
                <div className="prov-recepcion-nombre">
                  {it.codigo && <span className="prov-codigo">{it.codigo}</span>}
                  {it.producto_nombre}
                </div>
                <div className="prov-danado-fijo">
                  {it.descripcion} — total a reclamar: {it.total} unidad(es)
                </div>
              </div>
            ))}
            {itemsDevolucion.length === 0 && (
              <p className="prov-items-vacio">Esta compra no tiene nada pendiente de reclamar.</p>
            )}
            {errorEnVentana}
            <div className="prov-modal-acciones">
              <button className="prov-boton-cancelar" onClick={() => setCompraParaDevolver(null)}>Cancelar</button>
              <button className="prov-boton-guardar" onClick={registrarDevolucion} disabled={registrandoDevolucion}>
                {registrandoDevolucion ? 'Registrando...' : 'Registrar devolución'}
              </button>
            </div>
          </div>
        </div>
      )}

      {notaCreditoEditando && (
        <div className="prov-modal-overlay" onClick={() => setNotaCreditoEditando(null)}>
          <div className="prov-modal" onClick={(e) => e.stopPropagation()}>
            <h2>Nota de crédito — {notaCreditoEditando.folio}</h2>
            <p className="prov-recepcion-nota">
              {notaCreditoEditando.proveedor_nombre} · S/ {notaCreditoEditando.monto_devolucion.toFixed(2)}
            </p>
            <div className="prov-campo">
              <label>N.° de nota de crédito del proveedor</label>
              <input
                value={notaCreditoTexto}
                maxLength={13}
                placeholder="FC01-00000123"
                autoFocus
                onChange={(e) => setNotaCreditoTexto(e.target.value.toUpperCase())}
              />
              <small className="prov-ayuda">Déjalo vacío para quitarlo. Es solo una referencia: no se consulta en SUNAT.</small>
            </div>
            {errorEnVentana}
            <div className="prov-modal-acciones">
              <button className="prov-boton-cancelar" onClick={() => setNotaCreditoEditando(null)}>Cancelar</button>
              <button className="prov-boton-guardar" onClick={guardarNotaCredito} disabled={guardandoNotaCredito}>
                {guardandoNotaCredito ? 'Guardando...' : 'Guardar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {devolucionAResolver && (
        <div className="prov-modal-overlay" onClick={() => setDevolucionAResolver(null)}>
          <div className="prov-modal" onClick={(e) => e.stopPropagation()}>
            <h2>Resolver {devolucionAResolver.folio}</h2>
            <p className="prov-recepcion-nota">S/ {devolucionAResolver.monto_devolucion.toFixed(2)} — {devolucionAResolver.motivo}</p>

            <div className="prov-campo">
              <label>¿Qué respondió el proveedor?</label>
              <select value={resolverEstado} onChange={(e) => setResolverEstado(e.target.value)}>
                <option value="ACEPTADA">Aceptó la devolución</option>
                <option value="RECHAZADA">Rechazó la devolución</option>
              </select>
            </div>

            {resolverEstado === 'ACEPTADA' && (
              <div className="prov-campo">
                <label>¿Cómo resuelve?</label>
                <select value={resolverTipo} onChange={(e) => setResolverTipo(e.target.value)}>
                  <option value="CREDITO">Crédito para próxima compra</option>
                  <option value="REEMBOLSO">Reembolso de dinero</option>
                  <option value="CAMBIO">Cambio por mercadería nueva</option>
                </select>
              </div>
            )}

            {resolverEstado === 'ACEPTADA' && (
              <div className="prov-campo">
                <label>N.° de nota de crédito del proveedor (opcional)</label>
                <input
                  value={resolverNotaCredito}
                  maxLength={13}
                  placeholder="FC01-00000123"
                  onChange={(e) => setResolverNotaCredito(e.target.value.toUpperCase())}
                />
                <small className="prov-ayuda">
                  La emite el proveedor en SUNAT y corrige su factura. Si aún no llega, anótala después desde la lista.
                </small>
              </div>
            )}

            <div className="prov-campo">
              <label>Notas (opcional)</label>
              <input value={resolverNotas} onChange={(e) => setResolverNotas(e.target.value)} />
            </div>

            {errorEnVentana}
            <div className="prov-modal-acciones">
              <button className="prov-boton-cancelar" onClick={() => setDevolucionAResolver(null)}>Cancelar</button>
              <button className="prov-boton-guardar" onClick={confirmarResolucion} disabled={resolviendo}>
                {resolviendo ? 'Guardando...' : 'Confirmar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {eligiendoModelo && (
        <div className="prov-modal-overlay" onClick={() => setEligiendoModelo(null)}>
          <div className="prov-modal" role="dialog" aria-modal="true" aria-label="Elegir modelo" onClick={(e) => e.stopPropagation()}>
            <h2>¿Qué modelo llega?</h2>
            <p className="prov-nota-caja">Elige el modelo para escribir cuánto llega de cada talla y color, o crea uno nuevo.</p>
            <button
              className="prov-boton-guardar prov-boton-modelo-nuevo"
              onClick={() => {
                setEligiendoModelo(null);
                setModeloCompra({ grupo: null });
              }}
            >
              + Modelo nuevo
            </button>
            <div className="prov-campo">
              <input
                autoFocus
                placeholder="Buscar modelo..."
                value={eligiendoModelo.buscar}
                onChange={(e) => setEligiendoModelo({ buscar: e.target.value })}
              />
            </div>
            <div className="prov-modelos-lista">
              {modelos
                .filter((g) => g.nombre.toLowerCase().includes(eligiendoModelo.buscar.trim().toLowerCase()))
                .map((g) => (
                  <button
                    key={g.modelo_id}
                    className="prov-modelo-opcion"
                    onClick={() => {
                      setEligiendoModelo(null);
                      setModeloCompra({ grupo: g });
                    }}
                  >
                    <strong>{g.nombre}</strong>
                    <small>
                      {[g.tallas.join(', '), g.colores.join(', ')].filter(Boolean).join(' · ')} · {rangoPrecio(g)} · stock {formatoCantidad(g.stockTotal)}
                    </small>
                  </button>
                ))}
              {modelos.length === 0 && <p className="prov-items-vacio">Todavía no hay modelos con tallas. Crea uno nuevo.</p>}
            </div>
            <div className="prov-modal-acciones">
              <button className="prov-boton-cancelar" onClick={() => setEligiendoModelo(null)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}

      {modeloCompra && (
        <FormularioModelo
          modoCompra
          grupo={modeloCompra.grupo}
          ganancias={ganancias}
          categorias={categorias}
          unidadesActivas={unidadesActivas}
          onCategorias={setCategorias}
          onCerrar={() => setModeloCompra(null)}
          onAgregarACompra={(items) => {
            setCompraItems((prev) => [...prev, ...items]);
            olvidarError();
          }}
          onGuardado={(aviso) => {
            setModeloCompra(null);
            setMensaje(aviso);
            api.productos().then(setProductos).catch(() => {});
          }}
        />
      )}
    </div>
  );
}

const dosDecimales = (n) => Number(n).toFixed(2);

/**
 * Debajo de cada producto de la compra: a cuánto se vende (por unidad) y
 * cuánto se gana con el costo de esta compra. El costo ya viene por unidad
 * (si se compró por caja, aUnidades lo dividió).
 */
function PrecioVentaEnCompra({ producto, costo, nuevo, onCambiar }) {
  const actual = Number(producto?.precio);
  if (!(actual > 0)) return null;
  const venta = nuevo > 0 ? nuevo : actual;
  const gana = venta - Number(costo);
  const pct = Math.round((gana / venta) * 100);
  const cambiado = nuevo > 0 && Math.abs(nuevo - actual) >= 0.005;
  return (
    <span className={`prov-precio-venta${gana <= 0 ? ' prov-precio-venta-pierde' : ''}`}>
      P. venta: S/{' '}
      {/* El administrador lo cambia aquí mismo: el precio nuevo se guarda al registrar la compra. */}
      {onCambiar ? (
      <input
        key={`v-${producto.id}-${nuevo ?? ''}`}
        className="prov-precio-venta-input"
        type="number"
        min="0"
        step="any"
        inputMode="decimal"
        aria-label={`Precio de venta de ${producto.nombre}`}
        defaultValue={dosDecimales(venta)}
        onBlur={(e) => onCambiar(e.target.value)}
      />
      ) : (
        dosDecimales(venta)
      )}{' '}
      c/u · {gana < 0 ? 'pierde' : 'gana'} S/ {dosDecimales(Math.abs(gana))} ({pct} %)
      {cambiado && <span className="prov-precio-venta-antes"> · antes S/ {dosDecimales(actual)}</span>}
    </span>
  );
}

/** Líneas de la compra con un precio de venta distinto al actual, en el formato de filasDePrecios. */
function cambiosVentaEnLineas(items, productos) {
  const vistos = new Set();
  const cambios = [];
  for (const it of items) {
    const p = productos.find((x) => x.id === it.producto_id);
    const actual = Number(p?.precio);
    if (!p || !(it.precio_venta_nuevo > 0) || Math.abs(it.precio_venta_nuevo - actual) < 0.005 || vistos.has(p.id)) continue;
    vistos.add(p.id);
    cambios.push({ producto_id: p.id, antes: { p1: actual }, despues: { p1: it.precio_venta_nuevo } });
  }
  return cambios;
}

/** Al elegir el producto: su precio de venta y, con el precio escrito, cuánto se gana por unidad. */
function PrecioVentaAlAgregar({ producto, presentacion, precio }) {
  const venta = Number(producto?.precio);
  if (!(venta > 0)) return null;
  const escrito = parseFloat(precio);
  const factor = presentacion ? Number(presentacion.factor) : 1;
  const costoUnidad = escrito > 0 ? escrito / factor : null;
  const gana = costoUnidad != null ? venta - costoUnidad : null;
  return (
    <p className={`prov-precio-venta prov-precio-venta-agregar${gana != null && gana <= 0 ? ' prov-precio-venta-pierde' : ''}`}>
      P. venta: S/ {dosDecimales(venta)} c/u
      {presentacion && Number(presentacion.precio) > 0 && ` · ${presentacion.nombre}: S/ ${dosDecimales(presentacion.precio)}`}
      {gana != null &&
        ` · costo c/u S/ ${costoUnidad < 1 ? costoUnidad.toFixed(4) : dosDecimales(costoUnidad)} → ${gana < 0 ? 'pierde' : 'gana'} S/ ${dosDecimales(Math.abs(gana))} (${Math.round((gana / venta) * 100)} %)`}
    </p>
  );
}
