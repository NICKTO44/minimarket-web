import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { api, leerYGuardar } from './api/api';
import { activarSinConexion, desactivarSinConexion } from './utils/sinConexion';
import EstadoSinConexion from './components/EstadoSinConexion';
import { aplicarTema, limpiarTema } from './utils/tema';
import { aplicarMargenTicket } from './utils/papelTicket';
import { aplicarNumeroPagos } from './utils/numeroPagos';
import POS from './pages/POS/POS';
import PosBloqueado from './components/PosBloqueado';
import Caja from './pages/Caja/Caja';
import AvisoVencimiento from './components/AvisoVencimiento';
import Sidebar from './components/Sidebar';
import NavegacionMovil from './components/NavegacionMovil';
import MenuArriba from './components/MenuArriba';
import './App.css';
import Inventario from './pages/Inventario/Inventario';
import LibroRecetas from './pages/Recetas/LibroRecetas';
import StockLotes from './pages/StockLotes/StockLotes';
import Proveedores from './pages/Proveedores/Proveedores';
import CompraPeso from './pages/CompraPeso/CompraPeso';
import Devoluciones from './pages/Devoluciones/Devoluciones';
import Clientes from './pages/Clientes/Clientes';
import Comprobantes from './pages/Comprobantes/Comprobantes';
import Reportes from './pages/Reportes/Reportes';
import Configuracion from './pages/Configuracion/Configuracion';
import Suscripcion from './pages/Suscripcion/Suscripcion';
import Resumen from './pages/Resumen/Resumen';
import HistorialCaja from './pages/Caja/HistorialCaja';
import Login from './pages/Login/Login';
import Registro from './pages/Registro/Registro';
import CompletarDatos from './pages/CompletarDatos/CompletarDatos';
import { rucNecesitaCorreccion } from './utils/validacionRegistro';
import BoletaPublica from './pages/BoletaPublica/BoletaPublica';
import Mesas from './pages/Mesas/Mesas';
import PedidosDelivery from './pages/Delivery/PedidosDelivery';
import MisEntregas from './pages/Delivery/MisEntregas';
import { Bike } from 'lucide-react';
import Preparacion from './pages/Preparacion/Preparacion';
import Comandas from './pages/Comandas/Comandas';
import CartaDia from './pages/CartaDia/CartaDia';
import Cotizaciones from './pages/Cotizaciones/Cotizaciones';
import Creditos from './pages/Creditos/Creditos';
import Guias from './pages/Guias/Guias';
import Gastos from './pages/Gastos/Gastos';
import Vehiculos from './pages/Vehiculos/Vehiculos';
import Ordenes from './pages/Ordenes/Ordenes';
import Encargos from './pages/Encargos/Encargos';
import Reparaciones from './pages/Reparaciones/Reparaciones';
import Catalogo from './pages/Catalogo/Catalogo';
import CodigosBarras from './pages/CodigosBarras/CodigosBarras';
import Produccion from './pages/Produccion/Produccion';
import Paquetes from './pages/Paquetes/Paquetes';
import AvisosListos from './components/AvisosListos';
import AvisosYape from './components/AvisosYape';
import AnuncioPlanComercial from './components/AnuncioPlanComercial';
import DireccionNegocio from './components/DireccionNegocio';
import { irADireccion, leerDireccion } from './utils/direccion';
import { usarAppDelNegocio } from './utils/appInstalable';
import { usarComprobanteClasico } from './utils/comprobanteClasico';
import { usarLogoTicket } from './utils/logoTicket';
import { renovarLogo } from './utils/logoNegocio';
import { usarAltoContraste } from './utils/altoContraste';
import { usarEstablecimiento } from './utils/establecimiento';
import {
  conPermisosDeAdmin,
  esAlmacen,
  esCajero,
  esMesero,
  esPreparacion,
  esRepartidor,
  PANTALLAS_ALMACEN,
  PANTALLAS_MESERO,
  PANTALLAS_PREPARACION,
  pantallaOculta,
  gruposParaUsuario,
} from './utils/menu';
import {
  datosNegocio,
  MODULO_CAMBIOS,
  MODULO_COTIZACIONES,
  MODULO_CREDITO,
  MODULO_GUIAS,
  MODULO_MEDIDAS,
  MODULO_MESAS,
  MODULO_DELIVERY,
  MODULO_COMANDAS,
  MODULO_SERVICIOS,
  MODULO_GANANCIAS, MODULO_COSTEO, MODULO_REPARACIONES, MODULO_PRECIO_VENTA, MODULO_VARIANTES, MODULO_PRESENTACIONES, MODULO_PRECIO_MAYOR,
  MODULO_FICHA_MEDICAMENTO,
  MODULO_RECETAS,
  MODULO_ALTERNATIVAS,
  MODULO_FICHA_REPUESTO,
  MODULO_COMPATIBILIDAD,
  MODULO_TRES_PRECIOS,
  MODULO_VENTA_TABLA,
  MODULO_FICHA_LIBRO,
  MODULO_EQUIVALENTES,
  MODULO_MENU_ARRIBA,
  MODULO_VENTA_FUERA_INVENTARIO,
  MODULO_VENTA_SIN_CONEXION,
  MODULO_AVISOS_PAGO,
  MODULO_DOLARES,
  MODULO_ALTO_CONTRASTE,
  planIncluyeModulo,
  MODULO_VARIAS_CAJAS,
  MODULO_INGRESO_RAPIDO,
  MODULO_COMPRA_PESO,
  MODULO_COMPRA_EXCEL,
  MODULO_SIN_VUELTO,
  MODULO_CIERRE_A_CIEGAS,
  MODULO_COSTO_EN_LISTA,
  MODULO_VENTA_GRATUITA,
  MODULO_DESCUENTO_VENTA,
  MODULO_AJUSTES_KARDEX,
  MODULO_MAYOR_ELEGIBLE,
  MODULO_MAYOR_MEZCLADO,
  MODULO_CARGOS_RAPIDOS,
  MODULO_CREDITOS_POR_CLIENTE,
  MODULO_COMPROBANTE_CLASICO,
  MODULO_LOGO_TICKET,
  MODULO_IMPRESION_DIRECTA,
  MODULO_CATALOGO,
  MODULO_CODIGOS_BARRAS,
  MODULO_VEHICULOS,
  MODULO_ORDENES_SERVICIO,
  MODULO_PAQUETES,
  MODULO_ENCARGOS,
  MODULO_PRODUCCION,
  MODULO_INSUMOS,
  rubroDe,
} from './utils/rubros';

import {
  CLAVE_SESION,
  CLAVE_TIENDA,
  guardarEnPestana,
  guardarNegocioDelLogin,
  haySesionDe,
  leerGuardado,
  olvidarDelLlavero,
  quitarDePestana,
  quitarSoloDeLaPestana,
  recordarEnLlavero,
  usarNegocioEnPestana,
} from './utils/sesionPestana';

// Panel del dueño de Monspeet (/panel): se carga solo si se abre esa dirección.
const Panel = lazy(() => import('./pages/Panel/Panel'));

// Sesión y negocio de ESTA pestaña (utils/sesionPestana.js).
const STORAGE_KEY = CLAVE_SESION;
const TIENDA_STORAGE_KEY = CLAVE_TIENDA;

// Pantallas que solo existen con su módulo encendido.
const MODULO_DE_PANTALLA = {
  COTIZACIONES: MODULO_COTIZACIONES,
  CREDITOS: MODULO_CREDITO,
  GUIAS: MODULO_GUIAS,
  RECETAS: MODULO_RECETAS,
  VEHICULOS: MODULO_VEHICULOS,
  ORDENES: MODULO_ORDENES_SERVICIO,
  PAQUETES: MODULO_PAQUETES,
  ENCARGOS: MODULO_ENCARGOS,
  REPARACIONES: MODULO_REPARACIONES,
  PRODUCCION: MODULO_PRODUCCION,
  CATALOGO: MODULO_CATALOGO,
  CODIGOS_BARRAS: MODULO_CODIGOS_BARRAS,
  COMPRA_PESO: MODULO_COMPRA_PESO,
  COMANDAS: MODULO_COMANDAS,
};

function App() {
  const [logueado, setLogueado] = useState(false);
  const [usuarioActual, setUsuarioActual] = useState(null);
  const [pantalla, setPantalla] = useState('RESUMEN');
  // Reportes → Ganancias pide abrir Productos ya filtrado por "sin precio de compra".
  const [productosSinPrecio, setProductosSinPrecio] = useState(false);
  // Medio de pago con el que abrir Reportes (desde el Resumen).
  const [metodoReporte, setMetodoReporte] = useState(null);
  const [configuracionTienda, setConfiguracionTienda] = useState(null);
  const [verificandoSesion, setVerificandoSesion] = useState(true);
  const [vistaAuth, setVistaAuth] = useState('login');
  const [tiendaRecordada, setTiendaRecordada] = useState(null);

  const [modoLectura, setModoLectura] = useState(false);
  const [avisoSuscripcion, setAvisoSuscripcion] = useState(null);
  const [estadoSuscripcion, setEstadoSuscripcion] = useState(null);
  // Cambia cuando el negocio sube un logo nuevo, para que el navegador
  // no siga mostrando la imagen anterior guardada en caché.
  const [versionLogo, setVersionLogo] = useState(() => Date.now());
  // Cafetería / Restaurante: pedido que se está cobrando en el POS, y el
  // pedido que se debe abrir en Mesas (al cancelar un cobro o desde un
  // aviso de "listo"). n cambia en cada pedido de apertura.
  const [pedidoACobrar, setPedidoACobrar] = useState(null);
  // El repartidor entra al punto de venta solo para cobrar un pedido suyo
  // (y se queda ahí hasta enviar el comprobante por WhatsApp).
  const [cobroDeRepartidor, setCobroDeRepartidor] = useState(false);
  // Cotización abierta desde su pantalla para venderla en el punto de venta.
  const [cotizacionACargar, setCotizacionACargar] = useState(null);
  // Lubricentro: orden de servicio que se va a cobrar en el punto de venta.
  const [ordenACargar, setOrdenACargar] = useState(null);
  // Pastelería: pedido por encargo que se va a entregar (cobrar) en el punto de venta.
  const [encargoACargar, setEncargoACargar] = useState(null);
  // Cambio de prenda en curso: lo que el cliente devuelve; lo que se lleva
  // se elige en el punto de venta.
  const [cambioEnCurso, setCambioEnCurso] = useState(null);
  const [abrirPedido, setAbrirPedido] = useState(null);
  const [pedidosListos, setPedidosListos] = useState(0);

  // Dirección propia del negocio (monspeet.pages.dev/verane/caja), leída al
  // abrir la página. Ver utils/direccion.js.
  const [direccionInicial] = useState(leerDireccion);
  // Pantalla escrita en la dirección: se abre al entrar (una sola vez).
  const pantallaPedida = useRef(direccionInicial.pantalla);
  // Mientras se averigua de qué negocio es la dirección escrita. No hace
  // falta si es la del negocio que este navegador ya recuerda.
  const [resolviendoDireccion, setResolviendoDireccion] = useState(() => {
    const { slug } = direccionInicial;
    if (!slug) return false;
    try {
      const recordada = JSON.parse(leerGuardado(TIENDA_STORAGE_KEY) || 'null');
      return !(recordada && (recordada.slug === slug || recordada.identificador === slug));
    } catch {
      return true;
    }
  });
  // La dirección es de otro negocio que el de la sesión abierta.
  const [otroNegocio, setOtroNegocio] = useState(null);

  const cargarEstadoSuscripcion = () => {
    api.suscripcionEstado().then(setEstadoSuscripcion).catch(() => {});
  };

  // Pantallas que el administrador le ocultó a este usuario (no al admin).
  // Se pide al entrar: así un cambio vale desde la próxima vez que abra la app.
  const idUsuario = usuarioActual?.id;
  const esAdminActual = usuarioActual?.rol_id === 1;
  // "Mi perfil": el administrador cambió su nombre. Se ve al instante y
  // queda en la sesión guardada (al recargar sigue el nombre nuevo).
  const actualizarNombreUsuario = (nombre) => {
    setUsuarioActual((u) => (u ? { ...u, nombre } : u));
    try {
      const sesion = JSON.parse(leerGuardado(STORAGE_KEY) || 'null');
      if (sesion?.usuario) {
        guardarEnPestana(STORAGE_KEY, JSON.stringify({ ...sesion, usuario: { ...sesion.usuario, nombre } }));
      }
    } catch {
      // Sin almacenamiento: igual queda en memoria.
    }
  };

  useEffect(() => {
    if (!logueado || !idUsuario || esAdminActual) return;
    let vigente = true;
    api
      .misPantallas()
      .then((lista) => {
        if (!vigente) return;
        const ocultas = lista || [];
        setUsuarioActual((u) => (u && u.id === idUsuario ? { ...u, pantallas_ocultas: ocultas } : u));
        // Se guardan con la sesión: al recargar, el menú sale bien desde el
        // primer momento (sin mostrar unos segundos lo que no ve).
        try {
          const sesion = JSON.parse(leerGuardado(STORAGE_KEY) || 'null');
          if (sesion?.usuario?.id === idUsuario) {
            guardarEnPestana(STORAGE_KEY, JSON.stringify({ ...sesion, usuario: { ...sesion.usuario, pantallas_ocultas: ocultas } }));
          }
        } catch {
          // Sin almacenamiento: igual queda en memoria.
        }
      })
      .catch(() => {});
    return () => {
      vigente = false;
    };
  }, [logueado, idUsuario, esAdminActual]);

  useEffect(() => {
    const guardado = leerGuardado(STORAGE_KEY);
    if (guardado) {
      try {
        const sesion = JSON.parse(guardado);
        if (sesion?.token && sesion?.usuario) {
          setUsuarioActual(sesion.usuario);
          try {
            const tienda = JSON.parse(leerGuardado(TIENDA_STORAGE_KEY) || 'null');
            if (esAlmacen(sesion.usuario)) {
              setPantalla('PRODUCTOS');
            } else if (tienda?.modo_negocio === 'RESTAURANTE') {
              setPantalla(esPreparacion(sesion.usuario) ? 'PREPARACION' : 'MESAS');
            }
          } catch {
            // sin negocio recordado: se queda en Resumen
          }
          if (pantallaPedida.current) {
            setPantalla(pantallaPedida.current);
            pantallaPedida.current = null;
          }
          setLogueado(true);
          setModoLectura(!!sesion.modoLectura);
          setAvisoSuscripcion(sesion.aviso || null);
          api.configuracionObtener().then(setConfiguracionTienda).catch(() => {});
          cargarEstadoSuscripcion();
        }
      } catch {
        quitarDePestana(STORAGE_KEY);
      }
    }

    const tiendaGuardada = leerGuardado(TIENDA_STORAGE_KEY);
    if (tiendaGuardada) {
      try {
        setTiendaRecordada(JSON.parse(tiendaGuardada));
      } catch {
        quitarDePestana(TIENDA_STORAGE_KEY);
      }
    }

    setVerificandoSesion(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLoginExitoso = (data) => {
    const sesionUsuario = {
      id: data.usuario.id,
      nombre: data.usuario.nombre_completo,
      username: data.usuario.username,
      rol_id: data.usuario.rol_id,
      rol_nombre: data.usuario.rol_nombre || null,
      // Las que el administrador le ocultó: así el menú sale bien desde el
      // primer momento al entrar (antes llegaban unos segundos después).
      pantallas_ocultas: data.usuario.pantallas_ocultas || [],
    };
    // En una cafetería/restaurante se entra directo al mapa de mesas.
    // Almacén entra a Productos, que es lo suyo.
    setPantalla(
      esAlmacen(sesionUsuario)
        ? 'PRODUCTOS'
        : data.tienda?.modo_negocio !== 'RESTAURANTE'
          ? 'RESUMEN'
          : sesionUsuario.rol_nombre === 'PREPARACION'
            ? 'PREPARACION'
            : 'MESAS'
    );
    // Si se entró por una dirección con pantalla (/verane/caja), se abre esa.
    if (pantallaPedida.current) {
      setPantalla(pantallaPedida.current);
      pantallaPedida.current = null;
    }
    setUsuarioActual(sesionUsuario);
    setLogueado(true);
    setModoLectura(!!data.modo_lectura);
    setAvisoSuscripcion(data.aviso || null);
    guardarEnPestana(STORAGE_KEY,
      JSON.stringify({
        token: data.token,
        usuario: sesionUsuario,
        modoLectura: !!data.modo_lectura,
        aviso: data.aviso || null,
      })
    );

    if (data.tienda) {
      guardarEnPestana(TIENDA_STORAGE_KEY, JSON.stringify(data.tienda));
      setTiendaRecordada(data.tienda);
    } else {
      // Sin datos del negocio (p. ej. recién registrado): no se reutiliza
      // el negocio recordado de otra cuenta en este navegador, para que
      // su logo o color no aparezcan ni por un instante.
      quitarDePestana(TIENDA_STORAGE_KEY);
      setTiendaRecordada(null);
    }

    // La sesión de esta pestaña queda en el llavero de su negocio.
    recordarEnLlavero();

    api.configuracionObtener().then(setConfiguracionTienda).catch(() => {});
    cargarEstadoSuscripcion();
  };

  // Paso 1 del login en dos pasos. Se llama cuando el backend ya
  // identificó a qué negocio pertenece el usuario escrito (con su logo
  // y color), pero TODAVÍA no hay sesión. Solo recuerda el negocio.
  const handleTiendaIdentificada = (tienda) => {
    guardarNegocioDelLogin(JSON.stringify(tienda));
    setTiendaRecordada(tienda);
  };
    // Se llama desde Configuración cuando el dueño cambia el logo o el
  // color de acento -- actualiza tiendaRecordada al toque, sin esperar
  // a que alguien vuelva a loguearse para que el cambio se vea.
  const handleIdentidadActualizada = (cambios) => {
    // El tema y el logo del sidebar salen de configuracionTienda, así que
    // se actualiza también para que el cambio se vea en todo el sistema.
    setConfiguracionTienda((actual) =>
      actual ? { ...actual, logo_path: cambios.logo_url, color_acento: cambios.color_acento } : actual
    );
    setVersionLogo(Date.now());
    // Tickets y comprobantes: el logo nuevo, no el guardado en caché.
    renovarLogo();
    setTiendaRecordada((actual) => {
      if (!actual) return actual;
      const actualizada = { ...actual, ...cambios };
      guardarEnPestana(TIENDA_STORAGE_KEY, JSON.stringify(actualizada));
      recordarEnLlavero();
      return actualizada;
    });
  };

  // `soloPestana`: se deja este negocio solo en esta pestaña (para entrar a
  // otro); su sesión sigue abierta en las demás pestañas y en el llavero.
  const handleLogout = ({ soloPestana = false } = {}) => {
    setLogueado(false);
    setUsuarioActual(null);
    setPantalla('RESUMEN');
    setConfiguracionTienda(null);
    setPedidoACobrar(null);
    setAbrirPedido(null);
    setPedidosListos(0);
    setModoLectura(false);
    setAvisoSuscripcion(null);
    setEstadoSuscripcion(null);
    if (soloPestana) {
      quitarSoloDeLaPestana(STORAGE_KEY);
    } else {
      olvidarDelLlavero();
      quitarDePestana(STORAGE_KEY);
    }
  };

  const handleOlvidarTienda = () => {
    quitarDePestana(TIENDA_STORAGE_KEY);
    setTiendaRecordada(null);
  };

  const handleSuscripcionActivada = () => {
    setModoLectura(false);
    setAvisoSuscripcion(null);
    const guardado = leerGuardado(STORAGE_KEY);
    if (guardado) {
      try {
        const sesion = JSON.parse(guardado);
        guardarEnPestana(STORAGE_KEY, JSON.stringify({ ...sesion, modoLectura: false, aviso: null }));
        recordarEnLlavero();
      } catch {
        // si el guardado estaba corrupto, no hay nada que actualizar
      }
    }
    cargarEstadoSuscripcion();
  };

  // Identidad visual del negocio con sesión activa. Mientras llega su
  // configuración del servidor se usa la del negocio recordado (es el
  // mismo, se guardó en este login); después, siempre la del servidor.
  const identidadNegocio = configuracionTienda
    ? { color: configuracionTienda.color_acento, logo: configuracionTienda.logo_path }
    : { color: tiendaRecordada?.color_acento, logo: tiendaRecordada?.logo_url };

  useEffect(() => {
    if (logueado) {
      aplicarTema(identidadNegocio.color);
    } else {
      limpiarTema();
    }
  }, [logueado, identidadNegocio.color]);

  // Margen extra a la izquierda del ticket (Configuración → Impresora de
  // tickets): llega con la configuración del negocio. Si el servidor aún no
  // lo manda, se queda con lo recordado en este equipo.
  const margenTicketNegocio = configuracionTienda?.ticket_margen_izq;
  useEffect(() => {
    if (typeof margenTicketNegocio === 'number') aplicarMargenTicket(margenTicketNegocio);
  }, [margenTicketNegocio]);

  // Número para pagos por Yape o Plin (Configuración → Datos del negocio):
  // se agrega a los WhatsApp con saldo por pagar (utils/numeroPagos.js).
  const pagosNumero = configuracionTienda?.pagos_numero;
  const pagosTitular = configuracionTienda?.pagos_titular;
  useEffect(() => {
    aplicarNumeroPagos(pagosNumero, pagosTitular);
  }, [pagosNumero, pagosTitular]);

  // Título de la pestaña: "Monspeet POS" fuera de sesión y, dentro, el
  // nombre del negocio que inició sesión ("Bodega Juan · Monspeet POS"),
  // para que cada cliente vea su propio negocio en el navegador.
  const nombreNegocioTitulo = configuracionTienda?.nombre_tienda || tiendaRecordada?.nombre_negocio;
  // En los comprobantes, el domicilio fiscal completo (con departamento,
  // provincia y distrito de la emisión directa) si el negocio lo tiene.
  const direccionFiscal = configuracionTienda?.direccion_completa || configuracionTienda?.direccion;
  useEffect(() => {
    document.title = logueado && nombreNegocioTitulo ? `${nombreNegocioTitulo} · Monspeet POS` : 'Monspeet POS';
  }, [logueado, nombreNegocioTitulo]);

  // La dirección escrita (/verane): sin sesión, el login sale con el logo y
  // el color de ese negocio; con la sesión de otro negocio, se pregunta.
  useEffect(() => {
    if (verificandoSesion || !resolviendoDireccion) return;
    const { slug } = direccionInicial;
    let recordada = null;
    try {
      recordada = JSON.parse(leerGuardado(TIENDA_STORAGE_KEY) || 'null');
    } catch {
      recordada = null;
    }
    let vigente = true;
    api
      .negocioPublico(slug)
      .then((negocioDeLaDireccion) => {
        if (!vigente || !negocioDeLaDireccion) return;
        if (negocioDeLaDireccion.identificador === recordada?.identificador) return;
        if (logueado) setOtroNegocio(negocioDeLaDireccion);
        else handleTiendaIdentificada(negocioDeLaDireccion);
      })
      .catch(() => {})
      .finally(() => {
        if (vigente) setResolviendoDireccion(false);
      });
    return () => {
      vigente = false;
    };
    // Solo al abrir la página, cuando ya se sabe si hay sesión.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verificandoSesion]);

  // Con sesión: se trae la dirección del negocio (las sesiones de antes no
  // la tienen, o pudo cambiarse desde el panel).
  const identificadorEnSesion = logueado ? tiendaRecordada?.identificador : null;
  useEffect(() => {
    if (!identificadorEnSesion) return;
    api
      .negocioPublico(identificadorEnSesion)
      .then((negocioPropio) => {
        if (!negocioPropio || negocioPropio.identificador !== identificadorEnSesion) return;
        setTiendaRecordada((actual) => {
          if (!actual || actual.identificador !== identificadorEnSesion) return actual;
          // La dirección y el nombre de Configuración (el login los muestra).
          const nombre = negocioPropio.nombre_negocio || actual.nombre_negocio;
          if (actual.slug === negocioPropio.slug && actual.nombre_negocio === nombre) return actual;
          const actualizada = { ...actual, slug: negocioPropio.slug, nombre_negocio: nombre };
          guardarEnPestana(TIENDA_STORAGE_KEY, JSON.stringify(actualizada));
          recordarEnLlavero();
          return actualizada;
        });
      })
      .catch(() => {});
  }, [identificadorEnSesion]);

  // Sin sesión: la dirección es la del negocio recordado (/verane) o la raíz.
  const slugRecordado = tiendaRecordada?.slug || null;
  useEffect(() => {
    if (verificandoSesion || logueado || resolviendoDireccion || direccionInicial.delSistema) return;
    irADireccion(slugRecordado ? `/${slugRecordado}` : '/');
  }, [verificandoSesion, logueado, resolviendoDireccion, slugRecordado, direccionInicial.delSistema]);

  // App instalable con el nombre y el logo de este negocio (utils/appInstalable.js).
  const logoDelNegocio = identidadNegocio.logo;
  useEffect(() => {
    if (slugRecordado) usarAppDelNegocio(slugRecordado, { conLogo: !!logoDelNegocio });
  }, [slugRecordado, logoDelNegocio]);

  // Módulo "Venta sin conexión": se enciende en este equipo solo si el
  // negocio lo tiene (utils/sinConexion.js). Se apaga cuando la
  // configuración del servidor ya no lo trae.
  const identificadorSinConexion = logueado ? tiendaRecordada?.identificador || null : null;
  const modulosParaSinConexion = (configuracionTienda ?? tiendaRecordada)?.modulos;
  const conSinConexion = Array.isArray(modulosParaSinConexion) && modulosParaSinConexion.includes(MODULO_VENTA_SIN_CONEXION);
  const configuracionCargada = !!configuracionTienda;
  useEffect(() => {
    if (!identificadorSinConexion) return;
    if (conSinConexion) activarSinConexion(identificadorSinConexion, leerYGuardar);
    else if (configuracionCargada) desactivarSinConexion();
  }, [identificadorSinConexion, conSinConexion, configuracionCargada]);

  if (/^\/panel\/?$/.test(window.location.pathname)) {
    return (
      <Suspense fallback={null}>
        <Panel />
      </Suspense>
    );
  }

  const matchBoletaPublica = window.location.pathname.match(/^\/boleta\/([^/]+)\/(\d+)$/);
  if (matchBoletaPublica) {
    const [, identificadorUrl, comprobanteIdUrl] = matchBoletaPublica;
    return <BoletaPublica identificador={identificadorUrl} comprobanteId={comprobanteIdUrl} />;
  }

  // Mientras se averigua de quién es la dirección escrita (un instante, y
  // solo si no es la del negocio recordado) no se muestra nada.
  if (verificandoSesion || resolviendoDireccion) {
    return null;
  }

  if (!logueado) {
    if (vistaAuth === 'registro') {
      return <Registro onRegistroExitoso={handleLoginExitoso} onIrALogin={() => setVistaAuth('login')} />;
    }
    return (
      <Login
        tiendaRecordada={tiendaRecordada}
        onLoginExitoso={handleLoginExitoso}
        onTiendaIdentificada={handleTiendaIdentificada}
        onIrARegistro={() => setVistaAuth('registro')}
        onOlvidarTienda={handleOlvidarTienda}
      />
    );
  }

  const nombreTienda = configuracionTienda?.nombre_tienda || tiendaRecordada?.nombre_negocio || 'Mi Minimarket';

  // Se abrió la dirección de otro negocio con una sesión ya abierta: nunca
  // se mezclan; se elige con cuál seguir.
  if (otroNegocio) {
    return (
      <div className="login-tienda-container">
        <div className="login-tienda-form">
          <h1 className="login-tienda-nombre">{otroNegocio.nombre_negocio}</h1>
          <p className="login-tienda-subtitulo">
            Esta dirección es de {otroNegocio.nombre_negocio}, pero en esta pestaña está abierto {nombreTienda}. Puedes
            cambiar esta pestaña a {otroNegocio.nombre_negocio}: {nombreTienda} sigue abierto en las otras pestañas.
          </p>
          <button
            type="button"
            className="login-tienda-submit"
            onClick={() => {
              const destino = otroNegocio;
              // Ya tiene sesión abierta en este navegador: entra sin volver a iniciar sesión.
              if (usarNegocioEnPestana(destino.identificador)) {
                window.location.reload();
                return;
              }
              setOtroNegocio(null);
              handleLogout({ soloPestana: true });
              handleTiendaIdentificada(destino);
            }}
          >
            {haySesionDe(otroNegocio.identificador)
              ? `Abrir ${otroNegocio.nombre_negocio} en esta pestaña`
              : `Entrar a ${otroNegocio.nombre_negocio} en esta pestaña`}
          </button>
          <button type="button" className="login-tienda-cambiar" onClick={() => setOtroNegocio(null)}>
            Seguir en {nombreTienda}
          </button>
        </div>
      </div>
    );
  }

  // Negocio con un RUC inválido guardado (creado antes de que el registro lo
  // validara): el administrador lo corrige antes de seguir. En modo lectura
  // no, porque no podría guardar y quedaría atrapado sin poder renovar.
  if (
    usuarioActual?.rol_id === 1 &&
    !modoLectura &&
    configuracionTienda &&
    rucNecesitaCorreccion(configuracionTienda.ruc)
  ) {
    return <CompletarDatos configuracion={configuracionTienda} onListo={setConfiguracionTienda} onLogout={handleLogout} />;
  }

  // ¿El negocio atiende en mesas? Mientras llega la configuración del
  // servidor se usa lo que dijo el login.
  // Rubro y módulos del negocio (núcleo universal + módulos encendidos).
  const negocio = datosNegocio(configuracionTienda ?? tiendaRecordada);
  // Módulo "Comprobante formato clásico": lo leen todas las impresiones
  // (utils/comprobanteClasico.js). Sin el módulo, todo se imprime como siempre.
  usarComprobanteClasico(negocio.modulos.includes(MODULO_COMPROBANTE_CLASICO));
  // Módulo "Logo en el ticket" (utils/logoTicket.js). Sin él, el ticket sale sin logo.
  usarLogoTicket(negocio.modulos.includes(MODULO_LOGO_TICKET));
  // Módulo "Alto contraste y colores" (utils/altoContraste.js): solo con sesión.
  usarAltoContraste(logueado && negocio.modulos.includes(MODULO_ALTO_CONTRASTE));
  // Establecimiento anexo: "Sucursal: ..." en las impresiones (utils/establecimiento.js).
  usarEstablecimiento(configuracionTienda?.sucursal);
  const restaurante = negocio.modulos.includes(MODULO_MESAS);
  // Nombres de pantalla propios del rubro ("Carta" en vez de "Productos").
  // Dark kitchen (módulo DELIVERY): la pantalla de mesas pasa a ser el
  // tablero de pedidos delivery.
  const darkKitchen = restaurante && negocio.modulos.includes(MODULO_DELIVERY);
  const etiquetasRubro = rubroDe(negocio.rubro).etiquetas;
  // Repartidor (rol propio del módulo): solo "Mis entregas" y el cobro en
  // la puerta de los pedidos que lleva.
  const soloRepartidor = darkKitchen && esRepartidor(usuarioActual);
  const etiquetas = darkKitchen
    ? {
        ...etiquetasRubro,
        MESAS: soloRepartidor ? 'Mis entregas' : 'Pedidos',
        iconos: { ...(etiquetasRubro.iconos || {}), MESAS: Bike },
      }
    : etiquetasRubro;
  // El mesero solo toma pedidos (Mesas) y barra/cocina solo ve
  // Preparación; ambos pueden además armar la Carta de hoy.
  const soloMesas = restaurante && esMesero(usuarioActual);
  const soloPreparacion = restaurante && esPreparacion(usuarioActual);
  // Almacén (en cualquier rubro): productos, stock, proveedores y reportes.
  const soloAlmacen = esAlmacen(usuarioActual);
  const pantallaDelRol = soloRepartidor
    ? pantalla === 'POS' && cobroDeRepartidor
      ? 'POS'
      : 'MESAS'
    : soloAlmacen
    ? PANTALLAS_ALMACEN.includes(pantalla)
      ? pantalla
      : 'PRODUCTOS'
    : soloPreparacion
    ? PANTALLAS_PREPARACION.includes(pantalla)
      ? pantalla
      : 'PREPARACION'
    : soloMesas
      ? PANTALLAS_MESERO.includes(pantalla)
        ? pantalla
        : 'MESAS'
      : ['MESAS', 'PREPARACION', 'CARTA'].includes(pantalla) && !restaurante
        ? 'RESUMEN'
        : MODULO_DE_PANTALLA[pantalla] && !negocio.modulos.includes(MODULO_DE_PANTALLA[pantalla])
          ? 'RESUMEN'
        : pantalla === 'CARTA' && esCajero(usuarioActual)
          ? 'MESAS'
          : pantalla;
  // Si el administrador le ocultó esa pantalla, la primera que sí ve.
  const pantallaVisible = pantallaOculta(usuarioActual, pantallaDelRol)
    ? gruposParaUsuario(usuarioActual, { restaurante, modulos: negocio.modulos })[0]?.items[0]?.id || pantallaDelRol
    : pantallaDelRol;

  const irAPedido = (id) => {
    setAbrirPedido((actual) => ({ id, n: (actual?.n || 0) + 1 }));
    setPantalla('MESAS');
  };

  const handleCobrarPedido = (pedido) => {
    setPedidoACobrar(pedido);
    setCobroDeRepartidor(true);
    setPantalla('POS');
  };

  const handleCancelarCobroPedido = () => {
    const id = pedidoACobrar?.id;
    setPedidoACobrar(null);
    if (id) irAPedido(id);
    else setPantalla('MESAS');
  };

  // Configuración cambió el rubro o los módulos: { rubro, modulos, modo_negocio }.
  const handleNegocioCambiado = (cambio) => {
    setConfiguracionTienda((actual) => (actual ? { ...actual, ...cambio } : actual));
    setTiendaRecordada((actual) => {
      if (!actual) return actual;
      const actualizada = { ...actual, ...cambio };
      guardarEnPestana(TIENDA_STORAGE_KEY, JSON.stringify(actualizada));
      recordarEnLlavero();
      return actualizada;
    });
  };

  return (
    <div className={`app-shell${negocio.modulos.includes(MODULO_MENU_ARRIBA) ? ' app-menu-arriba' : ''}`}>
      <DireccionNegocio slug={tiendaRecordada?.slug} pantalla={pantallaVisible} onCambiarPantalla={setPantalla} />
      {/* Módulo "Menú arriba": solo se ve en computadoras (MenuArriba.css). */}
      {negocio.modulos.includes(MODULO_MENU_ARRIBA) && (
        <MenuArriba
          pantalla={pantallaVisible}
          restaurante={restaurante}
          etiquetas={etiquetas}
          modulos={negocio.modulos}
          insignias={{ MESAS: pedidosListos }}
          onCambiarPantalla={setPantalla}
          usuario={usuarioActual}
          onLogout={handleLogout}
          onNombreCambiado={actualizarNombreUsuario}
          nombreTienda={nombreTienda}
          diasRestantesSuscripcion={estadoSuscripcion?.dias_restantes ?? null}
          logoUrl={identidadNegocio.logo}
          versionLogo={versionLogo}
        />
      )}
      <Sidebar
        pantalla={pantallaVisible}
        restaurante={restaurante}
        etiquetas={etiquetas}
        modulos={negocio.modulos}
        insignias={{ MESAS: pedidosListos }}
        onCambiarPantalla={setPantalla}
        usuario={usuarioActual}
        onLogout={handleLogout}
        onNombreCambiado={actualizarNombreUsuario}
        nombreTienda={nombreTienda}
        ruc={configuracionTienda?.ruc}
        diasRestantesSuscripcion={estadoSuscripcion?.dias_restantes ?? null}
        logoUrl={identidadNegocio.logo}
        versionLogo={versionLogo}
      />
      <div className="app-contenido">
        {usuarioActual?.rol_id === 1 && pantallaVisible !== 'SUSCRIPCION' && pantallaVisible !== 'POS' && (
          <AvisoVencimiento
            dias={estadoSuscripcion?.dias_restantes ?? null}
            fechaVencimiento={estadoSuscripcion?.fecha_vencimiento}
            negocio={tiendaRecordada?.identificador}
            onRenovar={() => setPantalla('SUSCRIPCION')}
          />
        )}
        {/* Avisos de Yape y Plin (módulo AVISOS_PAGO, desde el plan Comercial), discretos y sin sonido */}
        {negocio.modulos.includes(MODULO_AVISOS_PAGO) &&
          planIncluyeModulo(configuracionTienda?.plan, MODULO_AVISOS_PAGO) &&
          !soloPreparacion &&
          !soloRepartidor && <AvisosYape />}
        {/* Plan Básico: anuncio pequeño de los avisos de Yape (solo admin, nunca en el POS) */}
        {usuarioActual?.rol_id === 1 && configuracionTienda?.plan === 'BASICO' && pantallaVisible !== 'POS' && (
          <AnuncioPlanComercial negocio={tiendaRecordada?.identificador} nombreNegocio={nombreTienda} />
        )}
        {negocio.modulos.includes(MODULO_VENTA_SIN_CONEXION) && <EstadoSinConexion nombreTienda={nombreTienda} identificadorNegocio={tiendaRecordada?.identificador} />}
        {pantallaVisible === 'MESAS' && soloRepartidor && (
          <MisEntregas nombreTienda={nombreTienda} onCobrar={handleCobrarPedido} />
        )}
        {pantallaVisible === 'MESAS' && darkKitchen && !soloRepartidor && (
          <PedidosDelivery
            usuario={usuarioActual}
            nombreTienda={nombreTienda}
            onCobrar={handleCobrarPedido}
            abrirPedido={abrirPedido}
            onAbrirPedidoUsado={() => setAbrirPedido(null)}
            onIrACarta={esCajero(usuarioActual) ? null : () => setPantalla('CARTA')}
          />
        )}
        {pantallaVisible === 'MESAS' && !darkKitchen && (
          <Mesas
            usuario={usuarioActual}
            nombreTienda={nombreTienda}
            onCobrar={handleCobrarPedido}
            abrirPedido={abrirPedido}
            onAbrirPedidoUsado={() => setAbrirPedido(null)}
            onIrACarta={esCajero(usuarioActual) ? null : () => setPantalla('CARTA')}
          />
        )}
        {pantallaVisible === 'PREPARACION' && restaurante && <Preparacion />}
        {pantallaVisible === 'COMANDAS' && restaurante && <Comandas />}
        {pantallaVisible === 'CARTA' && restaurante && <CartaDia />}
        {pantallaVisible === 'POS' &&
          (modoLectura ? (
            <PosBloqueado aviso={avisoSuscripcion} />
          ) : (
            <POS
              usuario={usuarioActual}
              nombreTienda={nombreTienda}
              direccion={direccionFiscal}
              telefono={configuracionTienda?.telefono}
              ruc={configuracionTienda?.ruc}
              identificadorNegocio={tiendaRecordada?.identificador}
              medidas={negocio.modulos.includes(MODULO_MEDIDAS)}
              cotizaciones={negocio.modulos.includes(MODULO_COTIZACIONES)}
              credito={negocio.modulos.includes(MODULO_CREDITO)}
              cotizacionACargar={cotizacionACargar}
              onCotizacionUsada={() => setCotizacionACargar(null)}
              variantes={negocio.modulos.includes(MODULO_VARIANTES)}
              precioEditable={negocio.modulos.includes(MODULO_PRECIO_VENTA)}
              presentaciones={negocio.modulos.includes(MODULO_PRESENTACIONES)}
              precioMayor={negocio.modulos.includes(MODULO_PRECIO_MAYOR)}
              fichaMedicamento={negocio.modulos.includes(MODULO_FICHA_MEDICAMENTO)}
              recetas={negocio.modulos.includes(MODULO_RECETAS)}
              alternativas={negocio.modulos.includes(MODULO_ALTERNATIVAS)}
              fichaRepuesto={negocio.modulos.includes(MODULO_FICHA_REPUESTO)}
              compatibilidad={negocio.modulos.includes(MODULO_COMPATIBILIDAD)}
              tresPrecios={negocio.modulos.includes(MODULO_TRES_PRECIOS)}
              ventaTabla={negocio.modulos.includes(MODULO_VENTA_TABLA)}
              impresionDirecta={negocio.modulos.includes(MODULO_IMPRESION_DIRECTA)}
              fichaLibro={negocio.modulos.includes(MODULO_FICHA_LIBRO)}
              equivalentes={negocio.modulos.includes(MODULO_EQUIVALENTES)}
              fueraInventario={negocio.modulos.includes(MODULO_VENTA_FUERA_INVENTARIO)}
              sinConexion={negocio.modulos.includes(MODULO_VENTA_SIN_CONEXION)}
              sinVuelto={negocio.modulos.includes(MODULO_SIN_VUELTO)}
              ventaGratuita={negocio.modulos.includes(MODULO_VENTA_GRATUITA)}
              descuentos={negocio.modulos.includes(MODULO_DESCUENTO_VENTA)}
              mayorElegible={negocio.modulos.includes(MODULO_MAYOR_ELEGIBLE)}
              mayorMezclado={negocio.modulos.includes(MODULO_MAYOR_MEZCLADO)}
              cargosRapidos={negocio.modulos.includes(MODULO_CARGOS_RAPIDOS)}
              dolares={negocio.modulos.includes(MODULO_DOLARES)}
              vehiculos={negocio.modulos.includes(MODULO_VEHICULOS)}
              paquetes={negocio.modulos.includes(MODULO_PAQUETES)}
              ordenACargar={negocio.modulos.includes(MODULO_ORDENES_SERVICIO) ? ordenACargar : null}
              onOrdenUsada={() => setOrdenACargar(null)}
              encargoACargar={
                negocio.modulos.includes(MODULO_ENCARGOS) || negocio.modulos.includes(MODULO_REPARACIONES) ? encargoACargar : null
              }
              onEncargoUsado={() => setEncargoACargar(null)}
              cambios={negocio.modulos.includes(MODULO_CAMBIOS)}
              cambioEnCurso={negocio.modulos.includes(MODULO_CAMBIOS) ? cambioEnCurso : null}
              onCambioTerminado={() => setCambioEnCurso(null)}
              pedidoACobrar={pedidoACobrar}
              onCancelarCobroPedido={handleCancelarCobroPedido}
              onPedidoCobrado={() => setPedidoACobrar(null)}
              onVolverAMesas={restaurante ? () => setPantalla('MESAS') : null}
              onVolverAPedido={restaurante ? irAPedido : null}
              textoVolverAMesas={soloRepartidor ? 'Volver a mis entregas' : darkKitchen ? 'Volver a pedidos' : undefined}
            />
          ))}
        {pantallaVisible === 'RESUMEN' && (
          <Resumen
            onIrA={setPantalla}
            onVerMetodo={(metodo) => {
              setMetodoReporte(metodo);
              setPantalla('REPORTES');
            }}
          />
        )}
        {pantallaVisible === 'CAJA' && (
          <Caja
            usuario={usuarioActual}
            sinConexion={negocio.modulos.includes(MODULO_VENTA_SIN_CONEXION)}
            variasCajas={negocio.modulos.includes(MODULO_VARIAS_CAJAS)}
            esAdmin={conPermisosDeAdmin(usuarioActual)}
            dolares={negocio.modulos.includes(MODULO_DOLARES)}
            ciego={negocio.modulos.includes(MODULO_CIERRE_A_CIEGAS) && !conPermisosDeAdmin(usuarioActual)}
          />
        )}
        {/* Con cierre a ciegas, el cajero no ve el historial (tiene lo esperado y las diferencias). */}
        {pantallaVisible === 'HISTORIAL_CAJA' &&
          (negocio.modulos.includes(MODULO_CIERRE_A_CIEGAS) && !conPermisosDeAdmin(usuarioActual) ? (
            <div className="caja-layout">
              <div className="caja-card">
                <h2>Historial de caja</h2>
                <p className="caja-subtitulo">Con el cierre a ciegas, el historial de caja solo lo ve el administrador.</p>
              </div>
            </div>
          ) : (
            <HistorialCaja encargos={negocio.modulos.includes(MODULO_ENCARGOS)} />
          ))}
        {pantallaVisible === 'PRODUCTOS' && (
          <Inventario
            servicios={negocio.modulos.includes(MODULO_SERVICIOS)}
            etiquetas={etiquetas}
            esAdmin={conPermisosDeAdmin(usuarioActual)}
            variantes={negocio.modulos.includes(MODULO_VARIANTES)}
            presentaciones={negocio.modulos.includes(MODULO_PRESENTACIONES)}
            precioMayor={negocio.modulos.includes(MODULO_PRECIO_MAYOR)}
            fichaMedicamento={negocio.modulos.includes(MODULO_FICHA_MEDICAMENTO)}
            fichaRepuesto={negocio.modulos.includes(MODULO_FICHA_REPUESTO)}
            compatibilidad={negocio.modulos.includes(MODULO_COMPATIBILIDAD)}
            tresPrecios={negocio.modulos.includes(MODULO_TRES_PRECIOS)}
            fichaLibro={negocio.modulos.includes(MODULO_FICHA_LIBRO)}
            equivalentes={negocio.modulos.includes(MODULO_EQUIVALENTES)}
            ganancias={negocio.modulos.includes(MODULO_GANANCIAS)}
            costoEnLista={negocio.modulos.includes(MODULO_COSTO_EN_LISTA)}
            catalogo={negocio.modulos.includes(MODULO_CATALOGO)}
            ingresoRapido={negocio.modulos.includes(MODULO_INGRESO_RAPIDO)}
            verSinPrecio={productosSinPrecio}
            onSinPrecioVisto={() => setProductosSinPrecio(false)}
          />
        )}
        {pantallaVisible === 'STOCK' && (
          <StockLotes esAdmin={conPermisosDeAdmin(usuarioActual)} kardex={negocio.modulos.includes(MODULO_AJUSTES_KARDEX)} />
        )}
        {pantallaVisible === 'CATALOGO' && (
          <Catalogo
            fichaRepuesto={negocio.modulos.includes(MODULO_FICHA_REPUESTO)}
            compatibilidad={negocio.modulos.includes(MODULO_COMPATIBILIDAD)}
            tresPrecios={negocio.modulos.includes(MODULO_TRES_PRECIOS)}
            equivalentes={negocio.modulos.includes(MODULO_EQUIVALENTES)}
          />
        )}
        {pantallaVisible === 'CODIGOS_BARRAS' && (
          <CodigosBarras nombreTienda={nombreTienda} identificadorNegocio={tiendaRecordada?.identificador} />
        )}
        {pantallaVisible === 'COMPRA_PESO' && <CompraPeso />}
        {pantallaVisible === 'PROVEEDORES' && (
          <Proveedores
            variantes={negocio.modulos.includes(MODULO_VARIANTES)}
            ganancias={negocio.modulos.includes(MODULO_GANANCIAS)}
            pedidosExcel={negocio.modulos.includes(MODULO_VENTA_TABLA) || negocio.modulos.includes(MODULO_COMPRA_EXCEL)}
            repuestos={negocio.modulos.includes(MODULO_FICHA_REPUESTO)}
            presentaciones={negocio.modulos.includes(MODULO_PRESENTACIONES)}
            farmacia={negocio.modulos.includes(MODULO_FICHA_MEDICAMENTO)}
            dolares={negocio.modulos.includes(MODULO_DOLARES)}
            esAdmin={conPermisosDeAdmin(usuarioActual)}
          />
        )}
        {pantallaVisible === 'DEVOLUCIONES' && (
          <Devoluciones
            usuario={usuarioActual}
            cambios={negocio.modulos.includes(MODULO_CAMBIOS)}
            onIniciarCambio={(cambio) => {
              setPedidoACobrar(null);
              setCotizacionACargar(null);
              setCambioEnCurso(cambio);
              setPantalla('POS');
            }}
          />
        )}
        {pantallaVisible === 'CLIENTES' && <Clientes />}
        {pantallaVisible === 'COTIZACIONES' && (
          <Cotizaciones
            nombreTienda={nombreTienda}
            direccion={direccionFiscal}
            telefono={configuracionTienda?.telefono}
            ruc={configuracionTienda?.ruc}
            onCargarEnVenta={(cotizacion) => {
              setPedidoACobrar(null);
              setEncargoACargar(null);
              setCotizacionACargar(cotizacion);
              setPantalla('POS');
            }}
            onIrAVender={() => setPantalla('POS')}
          />
        )}
        {pantallaVisible === 'VEHICULOS' && <Vehiculos nombreTienda={nombreTienda} />}
        {pantallaVisible === 'ORDENES' && (
          <Ordenes
            esAdmin={conPermisosDeAdmin(usuarioActual)}
            conPaquetes={negocio.modulos.includes(MODULO_PAQUETES)}
            nombreTienda={nombreTienda}
            direccion={direccionFiscal}
            telefono={configuracionTienda?.telefono}
            onCobrar={(orden) => {
              setPedidoACobrar(null);
              setCotizacionACargar(null);
              setEncargoACargar(null);
              setOrdenACargar(orden);
              setPantalla('POS');
            }}
          />
        )}
        {pantallaVisible === 'PAQUETES' && conPermisosDeAdmin(usuarioActual) && <Paquetes />}
        {pantallaVisible === 'PRODUCCION' && (
          <Produccion esAdmin={conPermisosDeAdmin(usuarioActual)} conRecetas={negocio.modulos.includes(MODULO_INSUMOS)} />
        )}
        {pantallaVisible === 'ENCARGOS' && (
          <Encargos
            etiquetas={etiquetas}
            nombreTienda={nombreTienda}
            direccion={direccionFiscal}
            telefono={configuracionTienda?.telefono}
            onEntregar={(encargo) => {
              setPedidoACobrar(null);
              setCotizacionACargar(null);
              setOrdenACargar(null);
              setEncargoACargar(encargo);
              setPantalla('POS');
            }}
          />
        )}
        {pantallaVisible === 'REPARACIONES' && (
          <Reparaciones
            nombreTienda={nombreTienda}
            direccion={direccionFiscal}
            telefono={configuracionTienda?.telefono}
            onEntregar={(orden) => {
              setPedidoACobrar(null);
              setCotizacionACargar(null);
              setOrdenACargar(null);
              setEncargoACargar(orden);
              setPantalla('POS');
            }}
          />
        )}
        {pantallaVisible === 'CREDITOS' && (
          <Creditos
            cierreMes={!!etiquetas.cierreMes}
            porCliente={negocio.modulos.includes(MODULO_CREDITOS_POR_CLIENTE)}
            nombreTienda={nombreTienda}
            direccion={direccionFiscal}
            telefono={configuracionTienda?.telefono}
            ruc={configuracionTienda?.ruc}
          />
        )}
        {pantallaVisible === 'GUIAS' && (
          <Guias
            esAdmin={conPermisosDeAdmin(usuarioActual)}
            nombreTienda={nombreTienda}
            direccion={direccionFiscal}
            telefono={configuracionTienda?.telefono}
            ruc={configuracionTienda?.ruc}
          />
        )}
        {pantallaVisible === 'COMPROBANTES' && (
          <Comprobantes
            usuario={usuarioActual}
            nombreTienda={nombreTienda}
            direccion={direccionFiscal}
            telefono={configuracionTienda?.telefono}
            ruc={configuracionTienda?.ruc}
            identificadorNegocio={tiendaRecordada?.identificador}
            codigoEnA4={negocio.modulos.includes(MODULO_VENTA_TABLA)}
          />
        )}
        {pantallaVisible === 'REPORTES' && (
          <Reportes
            ganancias={negocio.modulos.includes(MODULO_GANANCIAS) && conPermisosDeAdmin(usuarioActual)}
            costeo={negocio.rubro === 'RESTAURANTE' && negocio.modulos.includes(MODULO_COSTEO) && conPermisosDeAdmin(usuarioActual)}
            editoriales={negocio.modulos.includes(MODULO_FICHA_LIBRO)}
            nombreNegocio={nombreNegocioTitulo}
            ruc={configuracionTienda?.ruc}
            registroSunat={conPermisosDeAdmin(usuarioActual)}
            metodoInicial={metodoReporte}
            onFiltroUsado={() => setMetodoReporte(null)}
            onVerSinPrecio={() => {
              setProductosSinPrecio(true);
              setPantalla('PRODUCTOS');
            }}
          />
        )}
        {pantallaVisible === 'GASTOS' && conPermisosDeAdmin(usuarioActual) && <Gastos />}
        {pantallaVisible === 'RECETAS' && conPermisosDeAdmin(usuarioActual) && <LibroRecetas />}
        {pantallaVisible === 'SUSCRIPCION' && usuarioActual?.rol_id === 1 && (
          <Suscripcion
            estadoSuscripcion={estadoSuscripcion}
            onRecargar={cargarEstadoSuscripcion}
            onSuscripcionActivada={handleSuscripcionActivada}
          />
        )}
        {pantallaVisible === 'CONFIGURACION' && usuarioActual?.rol_id === 1 && (
          <Configuracion
            onIdentidadActualizada={handleIdentidadActualizada}
            usuarioActualId={usuarioActual.id}
            onNegocioCambiado={handleNegocioCambiado}
          />
        )}
      </div>
      {/* Solo se ve en celular (<= 899px): barra superior + barra inferior */}
      {/* Avisos "pedido listo" para mozo y cajero, en cualquier pantalla */}
      {restaurante && !soloPreparacion && !soloAlmacen && !soloRepartidor && (
        <AvisosListos usuario={usuarioActual} onAbrirPedido={irAPedido} onConteo={setPedidosListos} />
      )}
      <NavegacionMovil
        pantalla={pantallaVisible}
        restaurante={restaurante}
        etiquetas={etiquetas}
        modulos={negocio.modulos}
        insignias={{ MESAS: pedidosListos }}
        onCambiarPantalla={setPantalla}
        usuario={usuarioActual}
        onLogout={handleLogout}
        onNombreCambiado={actualizarNombreUsuario}
        nombreTienda={nombreTienda}
        diasRestantesSuscripcion={estadoSuscripcion?.dias_restantes ?? null}
        logoUrl={identidadNegocio.logo}
        versionLogo={versionLogo}
      />
    </div>
  );
}

export default App;