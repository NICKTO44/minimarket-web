// Exportar una venta a PDF (nota de venta, boleta o factura) con el mismo
// contenido del ticket que se imprime (components/Recibo.jsx).
//
// El PDF se arma aquí mismo, sin librerías: una página de 80 mm de ancho y
// el alto que haga falta, texto en Courier (letra de ticket, que todo visor
// de PDF trae) y el QR de SUNAT dibujado con cuadraditos, así sale nítido a
// cualquier tamaño. Si cambia lo que muestra el ticket impreso, hay que
// reflejarlo también aquí.
import QRCode from 'qrcode';
import { desgloseDeComprobante, etiquetaTasa, LEYENDA_GRATUITA } from './igv';
import { formatoCantidad, formatoPrecio, subtotalLinea } from './medidas';
import { montoEnLetras } from './numeroALetras';
import { enDolares, itemsEnMoneda } from './moneda';
import { sucursalActual } from './establecimiento';
import { construirCadenaQrSunat } from './qrSunat';
import { NOMBRE_DOCUMENTO, lugarDeGuia, motivoDeGuia, numeroConCeros } from './guiaTexto';
import { fechaCorta } from './formato';
import { abreviaturaUnidad } from './unidades';
import { pagoParaImprimir } from './metodoPago';
import { comprobanteClasico, soloFecha } from './comprobanteClasico';
import { logoEnTicket } from './logoTicket';

const ANCHO = 226.77; // 80 mm en puntos
const MARGEN = 11;
const UTIL = ANCHO - MARGEN * 2;
const TAM = 8.5; // letra normal
const ALTO_LINEA = 1.32; // respecto al tamaño de letra
const ANCHO_LETRA = 0.6; // Courier: todas las letras miden lo mismo

// Letras de Windows-1252 que no están en Latin-1 (comillas curvas, rayas...).
const CP1252 = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89,
  'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95,
  '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
};

/** Texto -> bytes que la letra del PDF sabe dibujar (lo demás, "?"). */
function aBytes(texto) {
  const bytes = [];
  for (const letra of String(texto ?? '')) {
    const c = letra.codePointAt(0);
    if (c === 0x09 || c === 0x0a || c === 0x0d) bytes.push(0x20);
    else if (c >= 0x20 && c < 0x7f) bytes.push(c);
    else if (c >= 0xa0 && c <= 0xff) bytes.push(c);
    else if (CP1252[letra]) bytes.push(CP1252[letra]);
    else if (c >= 0x20) bytes.push(0x3f);
  }
  return bytes;
}

/** Bytes -> cadena literal de PDF, solo con caracteres ASCII. */
function literal(bytes) {
  let s = '';
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) s += `\\${String.fromCharCode(b)}`;
    else if (b > 0x7e) s += `\\${b.toString(8).padStart(3, '0')}`;
    else s += String.fromCharCode(b);
  }
  return `(${s})`;
}

const n = (valor) => Number(valor.toFixed(2));

/** Parte un texto en líneas que entren en `ancho` puntos con letra `tam`. */
function partir(texto, tam, ancho = UTIL) {
  const maximo = Math.max(1, Math.floor(ancho / (tam * ANCHO_LETRA)));
  const lineas = [];
  let actual = '';
  for (const palabra of String(texto ?? '').split(/\s+/).filter(Boolean)) {
    let resto = palabra;
    // Una palabra más larga que la línea se corta.
    while (resto.length > maximo) {
      if (actual) {
        lineas.push(actual);
        actual = '';
      }
      lineas.push(resto.slice(0, maximo));
      resto = resto.slice(maximo);
    }
    if (!actual) actual = resto;
    else if (actual.length + 1 + resto.length <= maximo) actual += ` ${resto}`;
    else {
      lineas.push(actual);
      actual = resto;
    }
  }
  if (actual) lineas.push(actual);
  return lineas;
}

/**
 * Va apilando el ticket de arriba hacia abajo. Guarda cada trazo con su
 * distancia al borde superior; al final, con el alto total ya conocido, se
 * convierten a coordenadas de PDF (que se miden desde abajo).
 */
function crearLienzo() {
  const trazos = [];
  let y = MARGEN;
  const lienzo = {
    get y() {
      return y;
    },
    espacio(pt) {
      y += pt;
    },
    /** Una línea de texto: alineada a la izquierda, al centro o a la derecha. */
    texto(texto, { tam = TAM, negrita = false, alinear = 'izquierda' } = {}) {
      const bytes = aBytes(texto);
      const ancho = bytes.length * tam * ANCHO_LETRA;
      const x = alinear === 'centro' ? MARGEN + (UTIL - ancho) / 2 : alinear === 'derecha' ? ANCHO - MARGEN - ancho : MARGEN;
      trazos.push({ tipo: 'texto', x: Math.max(MARGEN, x), y: y + tam * 0.82, tam, negrita, bytes });
      y += tam * ALTO_LINEA;
    },
    /** Varias líneas si el texto no entra en una. */
    parrafo(texto, opciones = {}) {
      for (const linea of partir(texto, opciones.tam || TAM)) lienzo.texto(linea, opciones);
    },
    /** Etiqueta a la izquierda y valor a la derecha, en la misma línea. */
    fila(etiqueta, valor, opciones = {}) {
      const tam = opciones.tam || TAM;
      const maximo = Math.floor(UTIL / (tam * ANCHO_LETRA));
      const derecha = String(valor ?? '');
      // Si no entran los dos, la etiqueta va arriba y el valor debajo.
      if (String(etiqueta).length + 1 + derecha.length > maximo) {
        lienzo.parrafo(etiqueta, opciones);
        for (const linea of partir(derecha, tam)) lienzo.texto(linea, { ...opciones, alinear: 'derecha' });
        return;
      }
      const yFila = y;
      lienzo.texto(etiqueta, opciones);
      y = yFila;
      lienzo.texto(derecha, { ...opciones, alinear: 'derecha' });
    },
    linea({ doble = false } = {}) {
      y += 3;
      trazos.push({ tipo: 'linea', y, punteada: !doble });
      if (doble) trazos.push({ tipo: 'linea', y: y + 2, punteada: false });
      y += doble ? 6 : 4;
    },
    /** QR centrado, dibujado con cuadrados. `modulos` es la matriz de qrcode. */
    qr(modulos, lado) {
      trazos.push({ tipo: 'qr', modulos, lado, x: (ANCHO - lado) / 2, y: y + 2 });
      y += lado + 6;
    },
    /** Imagen centrada (ya en escala de grises, ver grisesDeImagen). Una por PDF.
     *  `alto` se omite para una imagen cuadrada (el QR de la guía). */
    imagen(imagen, lado, alto = lado) {
      trazos.push({ tipo: 'imagen', imagen, ancho: lado, alto, x: (ANCHO - lado) / 2, y: y + 2 });
      y += alto + 6;
    },
    terminar() {
      return { trazos, alto: y + MARGEN };
    },
  };
  return lienzo;
}

/** Trazos -> instrucciones de dibujo del PDF. */
function contenido(trazos, alto) {
  const ops = ['0 g', '0 G', '0.5 w'];
  for (const t of trazos) {
    if (t.tipo === 'texto') {
      ops.push(`BT /${t.negrita ? 'F2' : 'F1'} ${t.tam} Tf ${n(t.x)} ${n(alto - t.y)} Td ${literal(t.bytes)} Tj ET`);
    } else if (t.tipo === 'linea') {
      ops.push(`${t.punteada ? '[2 2] 0 d' : '[] 0 d'} ${MARGEN} ${n(alto - t.y)} m ${n(ANCHO - MARGEN)} ${n(alto - t.y)} l S`);
    } else if (t.tipo === 'qr') {
      const tamano = t.modulos.size;
      const celda = t.lado / tamano;
      for (let fila = 0; fila < tamano; fila++) {
        // Los cuadrados seguidos de una fila se dibujan como un solo rectángulo.
        let inicio = -1;
        for (let col = 0; col <= tamano; col++) {
          const lleno = col < tamano && t.modulos.get(fila, col);
          if (lleno && inicio < 0) inicio = col;
          if (!lleno && inicio >= 0) {
            ops.push(`${n(t.x + inicio * celda)} ${n(alto - t.y - (fila + 1) * celda)} ${n((col - inicio) * celda + 0.05)} ${n(celda + 0.05)} re`);
            inicio = -1;
          }
        }
      }
      ops.push('f');
    } else if (t.tipo === 'imagen') {
      ops.push(`q ${n(t.ancho)} 0 0 ${n(t.alto)} ${n(t.x)} ${n(alto - t.y - t.alto)} cm /Im1 Do Q`);
    }
  }
  return ops.join('\n');
}

/**
 * Arma el archivo PDF (una página) a partir de las instrucciones de dibujo.
 * `imagen` (opcional): { ancho, alto, hex } en escala de grises, que el
 * dibujo usa como /Im1.
 */
function armarPdf(dibujo, alto, titulo, imagen = null) {
  const recursoImagen = imagen ? ' /XObject << /Im1 8 0 R >>' : '';
  const objetos = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(ANCHO)} ${n(alto)}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >>${recursoImagen} >> /Contents 6 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${dibujo.length} >>\nstream\n${dibujo}\nendstream`,
    `<< /Title ${literal(aBytes(titulo))} /Producer (Monspeet POS) >>`,
  ];
  if (imagen) {
    const datos = `${imagen.hex}>`;
    objetos.push(
      `<< /Type /XObject /Subtype /Image /Width ${imagen.ancho} /Height ${imagen.alto} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ${datos.length} >>\nstream\n${datos}\nendstream`
    );
  }
  let pdf = '%PDF-1.4\n';
  const posiciones = [];
  objetos.forEach((objeto, i) => {
    posiciones.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objeto}\nendobj\n`;
  });
  const inicioTabla = pdf.length;
  pdf += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`;
  for (const posicion of posiciones) pdf += `${String(posicion).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${inicioTabla}\n%%EOF\n`;
  // Todo el archivo es ASCII: un carácter = un byte.
  const bytes = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i);
  return bytes;
}

const soles = (monto) => `S/.${Number(monto).toFixed(2)}`;
const dolares = (monto) => `US$${Number(monto).toFixed(2)}`;

/**
 * PDF del ticket de una venta. Recibe lo mismo que <Recibo>, más `fecha`
 * (texto ya listo para mostrar).
 * Devuelve { bytes, nombre } con el archivo y un nombre sugerido.
 */
export function pdfDeVenta({ venta, items: itemsVenta, comprobante, cliente, nombreTienda, razonSocial = null, direccion, telefono, ruc, cajero, etiquetaCajero = 'Cajero', fecha, vendedor = null, logoImagen = null }) {
  // Formato clásico (igual que Recibo.jsx): sin hora, "Vendedor" y teléfono del cliente.
  const clasico = comprobanteClasico();
  const esComprobante = !!comprobante;
  // Módulo "Dólares": comprobante en US$ (igual que Recibo.jsx). Lo cobrado
  // y el vuelto siguen en soles.
  const usd = enDolares(comprobante);
  const monto = usd ? dolares : soles;
  const items = itemsEnMoneda(itemsVenta, comprobante);
  // Correlativo de 8 dígitos, igual que el ticket impreso (Recibo.jsx).
  const numeroDocumento = comprobante ? `${comprobante.serie}-${String(comprobante.numero).padStart(8, '0')}` : null;
  const encabezado = comprobante
    ? comprobante.tipo === 'FACTURA'
      ? 'FACTURA ELECTRÓNICA'
      : 'BOLETA DE VENTA ELECTRÓNICA'
    : 'NOTA DE VENTA (sin comprobante tributario)';
  const total = comprobante?.total_venta ?? venta.total;
  const desglose = desgloseDeComprobante(comprobante, total);
  const detraccion = comprobante?.detraccion_monto > 0 ? comprobante : null;
  // Factura en ticket: RUC del cliente, forma de pago y leyenda (igual que
  // el ticket impreso, ver Recibo.jsx).
  const esFactura = comprobante?.tipo === 'FACTURA';
  // Un comprobante que SUNAT no aceptó (rechazado o pendiente) se exporta
  // diciéndolo claro y sin QR: no debe pasar por uno válido.
  const noAceptado = esComprobante && comprobante.estado && comprobante.estado !== 'ACEPTADO' ? comprobante.estado : null;
  const centro = { alinear: 'centro' };

  const l = crearLienzo();
  // Módulo "Logo en el ticket" (igual que Recibo.jsx): hasta 40 x 22 mm.
  const logo = logoEnTicket() ? logoImagen : null;
  if (logo) {
    const escala = Math.min(113 / logo.ancho, 62 / logo.alto);
    l.imagen(logo, logo.ancho * escala, logo.alto * escala);
  }
  for (const linea of partir(String(nombreTienda || '').toUpperCase(), 12)) l.texto(linea, { tam: 12, negrita: true, ...centro });
  // Razón social (la pide SUNAT cuando es distinta del nombre comercial; igual que Recibo.jsx).
  if (razonSocial && razonSocial.trim() !== String(nombreTienda || '').trim()) {
    for (const linea of partir(razonSocial.trim(), TAM)) l.texto(linea, centro);
  }
  // Establecimiento anexo: la sucursal antes de la dirección fiscal (igual que Recibo.jsx).
  if (sucursalActual()) for (const linea of partir(`Sucursal: ${sucursalActual()}`, TAM)) l.texto(linea, centro);
  if (direccion) for (const linea of partir(sucursalActual() ? `Dir. fiscal: ${direccion}` : direccion, TAM)) l.texto(linea, centro);
  if (telefono) l.texto(`Tel: ${telefono}`, centro);
  if (ruc) l.texto(`RUC ${ruc}`, { negrita: true, ...centro });

  l.linea();
  for (const linea of partir(encabezado, 9.5)) l.texto(linea, { tam: 9.5, negrita: true, ...centro });
  if (numeroDocumento) l.texto(numeroDocumento, { tam: 11, negrita: true, ...centro });
  if (noAceptado) {
    for (const linea of partir(`${noAceptado} · SIN VALIDEZ TRIBUTARIA`, TAM)) l.texto(linea, { negrita: true, ...centro });
  }
  l.linea();

  if (cliente?.nombre_razon_social) {
    l.texto('ADQUIRIENTE', { negrita: true });
    if (cliente.numero_documento) l.fila(esFactura ? 'RUC' : 'Doc.', cliente.numero_documento);
    l.parrafo(cliente.nombre_razon_social);
    if (cliente.direccion) l.parrafo(cliente.direccion);
    if (clasico && cliente.telefono) l.fila('Teléfono', cliente.telefono);
    l.linea();
  }

  l.fila('Venta', venta.folio);
  if (fecha) l.fila(esFactura ? 'Emisión' : 'Fecha', clasico ? soloFecha(fecha) : fecha);
  l.fila('Moneda', usd ? 'DÓLARES AMERICANOS' : 'SOLES');
  // Formato clásico: la forma de pago va una sola vez, abajo (Contado / Crédito).
  if (esFactura && !clasico) l.fila('Forma de pago', venta.credito || venta.metodoPago === 'CREDITO' ? 'CRÉDITO' : 'CONTADO');
  if (clasico && (vendedor || cajero)) l.fila('Vendedor', vendedor || cajero);
  else if (cajero) l.fila(etiquetaCajero, cajero);
  l.linea();

  for (const item of items) {
    l.parrafo(item.nombre, { negrita: true });
    // Venta en tabla: código interno y precio sin IGV de la línea.
    if (item.codigo || item.sinIgv != null) {
      l.parrafo(
        [item.codigo && `Cód. ${item.codigo}`, item.sinIgv != null && `P. sin IGV S/.${Number(item.sinIgv).toFixed(2)}`].filter(Boolean).join(' · ')
      );
    }
    l.fila(
      `${formatoCantidad(item.cantidad)} x ${usd ? 'US$' : 'S/.'}${formatoPrecio(item.precio)}`,
      monto(item.totalMoneda ?? subtotalLinea(item.precio, item.cantidad))
    );
    l.espacio(2);
  }
  l.linea();
  const unidades = formatoCantidad(items.reduce((suma, item) => suma + item.cantidad, 0));
  l.fila('Ítems', `${items.length} producto${items.length === 1 ? '' : 's'} · ${unidades} unid.`);

  if (esComprobante) {
    l.linea();
    l.fila('Op. Gravada', monto(desglose.gravadas));
    if (desglose.exoneradas > 0) l.fila('Op. Exonerada', monto(desglose.exoneradas));
    if (desglose.inafectas > 0) l.fila('Op. Inafecta', monto(desglose.inafectas));
    if (desglose.gratuitas > 0) l.fila('Op. Gratuita', monto(desglose.gratuitas));
    l.fila(`IGV (${etiquetaTasa(desglose.tasa)}%)`, monto(desglose.igv));
  }

  l.linea({ doble: true });
  l.fila('TOTAL', monto(total), { tam: 12, negrita: true });
  if (esComprobante) {
    l.espacio(2);
    l.parrafo(`SON: ${montoEnLetras(total, usd ? 'USD' : 'PEN')}`);
    // Venta gratuita: leyenda obligatoria (igual que Recibo.jsx).
    if (comprobante.gratuita) l.parrafo(LEYENDA_GRATUITA, { negrita: true });
    if (usd && comprobante.tipo_cambio > 0) l.fila(`T.C. ${Number(comprobante.tipo_cambio).toFixed(3)}`, `Equivale a ${soles(venta?.total > 0 ? Number(venta.total) : total * comprobante.tipo_cambio)}`);
  }

  if (detraccion) {
    l.linea();
    l.parrafo('OPERACIÓN SUJETA A DETRACCIÓN', { negrita: true });
    l.fila(`Detracción (${formatoCantidad(detraccion.detraccion_porcentaje)}%)`, soles(detraccion.detraccion_monto));
    if (detraccion.detraccion_cuenta) l.fila('Cta. Bco. de la Nación', detraccion.detraccion_cuenta);
    if (!usd) l.fila('Neto a pagar', soles(total - detraccion.detraccion_monto));
  }

  // Con qué pagó el cliente (igual que el ticket impreso, ver Recibo.jsx).
  const pago = pagoParaImprimir(venta);
  if (pago) {
    l.espacio(2);
    l.fila(clasico ? 'Forma de pago' : 'Pago', pago.titulo);
    for (const parte of pago.partes) l.fila(`  ${parte.nombre}`, soles(parte.monto));
  }

  l.linea({ doble: true });

  // QR oficial de SUNAT: solo con los datos reales completos, igual que el ticket.
  if (esComprobante && !noAceptado && comprobante.ruc_emisor && comprobante.hash && comprobante.fecha_emision) {
    const cadena = construirCadenaQrSunat({
      ruc: comprobante.ruc_emisor,
      tipoDocumento: comprobante.tipo === 'FACTURA' ? '01' : '03',
      serie: comprobante.serie,
      numero: comprobante.numero,
      igv: desglose.igv,
      total,
      fechaEmision: comprobante.fecha_emision,
      tipoDocCliente: comprobante.cliente_tipo_documento_codigo || '0',
      numDocCliente: comprobante.cliente_numero_documento || '-',
      hash: comprobante.hash,
    });
    l.qr(QRCode.create(cadena, { errorCorrectionLevel: 'M' }).modules, 96);
  }
  // Igual que el ticket impreso: también en la boleta.
  if (esComprobante && !noAceptado) {
    l.espacio(2);
    const representacion = `Representación impresa de la ${esFactura ? 'FACTURA ELECTRÓNICA' : 'BOLETA DE VENTA ELECTRÓNICA'}.`;
    for (const linea of partir(representacion, 7)) {
      l.texto(linea, { tam: 7, ...centro });
    }
  }
  if (esComprobante && !noAceptado) {
    l.espacio(2);
    const aviso = 'Consulte este comprobante en el portal de SUNAT escaneando el código QR, o revise el documento oficial disponible en el sistema.';
    for (const linea of partir(aviso, 7)) {
      l.texto(linea, { tam: 7, ...centro });
    }
  }
  l.espacio(4);
  l.texto('¡Gracias por su compra!', { negrita: true, ...centro });

  const { trazos, alto } = l.terminar();
  const tipo = comprobante ? (comprobante.tipo === 'FACTURA' ? 'Factura' : 'Boleta') : 'Nota de venta';
  const titulo = `${tipo} ${numeroDocumento || venta.folio}`;
  return {
    bytes: armarPdf(contenido(trazos, alto), alto, titulo, logo),
    nombre: `${titulo.replace(/\s+/g, '-')}.pdf`,
  };
}

/**
 * Logo del negocio (URL de Configuración) listo para pdfDeVenta, achicado a
 * lo que necesita el ticket. null si el módulo "Logo en el ticket" está
 * apagado, si no hay logo o si no se pudo leer: el PDF sale igual, sin logo.
 */
export async function logoParaPdf(url) {
  if (!url || !logoEnTicket()) return null;
  try {
    const respuesta = await fetch(url);
    if (!respuesta.ok) return null;
    const enlace = URL.createObjectURL(await respuesta.blob());
    try {
      return await grisesDeImagen(enlace, 360);
    } finally {
      URL.revokeObjectURL(enlace);
    }
  } catch {
    return null;
  }
}

/**
 * Imagen (data:image/...) -> sus píxeles en escala de grises, en hexadecimal,
 * para meterla en el PDF. Lo transparente cuenta como blanco.
 */
async function grisesDeImagen(dataUrl, maxLado = 0) {
  const img = new Image();
  await new Promise((listo, fallo) => {
    img.onload = listo;
    img.onerror = () => fallo(new Error('No se pudo leer la imagen del QR.'));
    img.src = dataUrl;
  });
  // maxLado (el logo): se achica para que el PDF no pese de más.
  const reduccion = maxLado ? Math.min(1, maxLado / Math.max(img.naturalWidth, img.naturalHeight)) : 1;
  const ancho = Math.round(img.naturalWidth * reduccion);
  const alto = Math.round(img.naturalHeight * reduccion);
  if (!ancho || !alto || ancho * alto > 1200 * 1200) throw new Error('La imagen del QR no es válida.');
  const lienzo = document.createElement('canvas');
  lienzo.width = ancho;
  lienzo.height = alto;
  const ctx = lienzo.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, ancho, alto);
  ctx.drawImage(img, 0, 0, ancho, alto);
  const { data } = ctx.getImageData(0, 0, ancho, alto);
  let hex = '';
  for (let i = 0; i < data.length; i += 4) {
    const gris = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    hex += gris.toString(16).padStart(2, '0');
  }
  return { ancho, alto, hex };
}

/**
 * PDF de una guía de remisión aceptada: el mismo contenido que su ticket de
 * 80 mm (components/GuiaImprimible.jsx). Si cambia uno, hay que cambiar el
 * otro. `guia` es la guía abierta (con `datos`, el formulario con que se
 * emitió, y `qr` si SUNAT o FacturaLibre lo entregó).
 * Devuelve { bytes, nombre }.
 */
export async function pdfDeGuia({ guia, motivos, nombreTienda, direccion, telefono, ruc }) {
  const datos = guia?.datos;
  if (!datos) throw new Error('Esta guía no tiene sus datos guardados para armar el PDF.');
  if (guia.estado !== 'ACEPTADA') throw new Error('Solo una guía aceptada por SUNAT tiene representación impresa.');
  // Los distritos, para escribir "Wanchaq - Cusco - Cusco" junto a la dirección.
  const ubigeos = await import('../data/ubigeos').then((m) => m.UBIGEOS).catch(() => null);
  const lugar = (punto) => lugarDeGuia(punto, ubigeos);
  const motivo = motivoDeGuia(datos, motivos);
  const privado = datos.modo !== 'PUBLICO';
  const items = datos.items || [];
  const numero = numeroConCeros(guia.numero);
  const centro = { alinear: 'centro' };

  const l = crearLienzo();
  for (const linea of partir(String(nombreTienda || '').toUpperCase(), 12)) l.texto(linea, { tam: 12, negrita: true, ...centro });
  // Establecimiento anexo: la sucursal antes de la dirección fiscal (igual que Recibo.jsx).
  if (sucursalActual()) for (const linea of partir(`Sucursal: ${sucursalActual()}`, TAM)) l.texto(linea, centro);
  if (direccion) for (const linea of partir(sucursalActual() ? `Dir. fiscal: ${direccion}` : direccion, TAM)) l.texto(linea, centro);
  if (telefono) l.texto(`Tel: ${telefono}`, centro);
  if (ruc) l.texto(`RUC ${ruc}`, { negrita: true, ...centro });

  l.linea();
  l.texto('GUÍA DE REMISIÓN ELECTRÓNICA', { tam: 9.5, negrita: true, ...centro });
  l.texto('REMITENTE', { tam: 9.5, negrita: true, ...centro });
  l.texto(numero, { tam: 11, negrita: true, ...centro });
  l.linea();

  l.texto('DESTINATARIO', { negrita: true });
  l.fila(NOMBRE_DOCUMENTO[datos.destinatario_tipo] || 'Doc.', datos.destinatario_documento);
  l.parrafo(datos.destinatario_nombre);

  l.linea();
  l.fila('Emisión', fechaCorta(guia.fecha));
  l.fila('Inicio de traslado', fechaCorta(datos.fecha_traslado));
  if (motivo) l.fila('Motivo', motivo);
  l.fila('Modalidad', privado ? 'Transporte privado' : 'Transporte público');
  l.fila('Peso bruto total', `${formatoCantidad(datos.peso_total)} kg`);
  l.fila('Bultos', String(datos.bultos ?? ''));
  if (guia.comprobante) l.fila('Comprobante', numeroConCeros(guia.comprobante));
  else if (guia.folio_venta) l.fila('Venta', guia.folio_venta);

  l.linea();
  l.texto('PUNTO DE PARTIDA', { negrita: true });
  l.parrafo(lugar(datos.partida));
  l.espacio(3);
  l.texto('PUNTO DE LLEGADA', { negrita: true });
  l.parrafo(lugar(datos.llegada));

  l.linea();
  l.texto('TRANSPORTE', { negrita: true });
  if (privado) {
    if (datos.placa) l.fila('Placa', datos.placa);
    if (datos.chofer) {
      l.fila('Conductor', `${datos.chofer.nombres || ''} ${datos.chofer.apellidos || ''}`.trim());
      l.fila('DNI', datos.chofer.documento);
      l.fila('Licencia', datos.chofer.licencia);
    }
  } else if (datos.transportista) {
    l.parrafo(datos.transportista.nombre);
    l.fila('RUC', datos.transportista.ruc);
    if (datos.transportista.mtc) l.fila('Registro MTC', datos.transportista.mtc);
  }

  l.linea();
  l.texto('BIENES A TRASLADAR', { negrita: true });
  l.espacio(2);
  for (const item of items) {
    l.parrafo(item.descripcion, { negrita: true });
    l.fila(item.codigo || '', `${formatoCantidad(item.cantidad)} ${abreviaturaUnidad(item.unidad)}`);
    l.espacio(2);
  }
  l.linea();
  l.fila('Ítems', String(items.length));
  if (datos.observaciones) l.parrafo(`Obs.: ${datos.observaciones}`);

  l.linea({ doble: true });
  // El QR de SUNAT, si llegó: un enlace (se dibuja) o la imagen ya hecha.
  // Sin él, sale sin QR: no se inventa uno.
  let imagen = null;
  if (guia.qr && !guia.qr.startsWith('data:image/')) {
    l.qr(QRCode.create(guia.qr, { errorCorrectionLevel: 'M' }).modules, 96);
  } else if (guia.qr) {
    imagen = await grisesDeImagen(guia.qr).catch(() => null);
    if (imagen) l.imagen(imagen, 96);
  }
  for (const linea of partir('Representación impresa de la GUÍA DE REMISIÓN ELECTRÓNICA REMITENTE.', 7)) {
    l.texto(linea, { tam: 7, ...centro });
  }
  const consulta = guia.qr && (imagen || !guia.qr.startsWith('data:image/'))
    ? 'Consulte este documento en SUNAT escaneando el código QR.'
    : 'Consulte este documento en SUNAT con el RUC del remitente y el número de la guía.';
  for (const linea of partir(consulta, 7)) l.texto(linea, { tam: 7, ...centro });

  const { trazos, alto } = l.terminar();
  const titulo = `Guia ${numero}`;
  return {
    bytes: armarPdf(contenido(trazos, alto), alto, `Guía de remisión ${numero}`, imagen),
    nombre: `${titulo.replace(/\s+/g, '-')}.pdf`,
  };
}

/**
 * Descarga un archivo (bytes o Blob) con ese nombre.
 * nuevaPestana: en celular, para que el navegador no reemplace la pantalla
 * del sistema por el archivo.
 */
export function descargarArchivo(contenidoArchivo, nombre, { tipo = 'application/pdf', nuevaPestana = false } = {}) {
  const blob = contenidoArchivo instanceof Blob ? contenidoArchivo : new Blob([contenidoArchivo], { type: tipo });
  const url = URL.createObjectURL(blob);
  const enlace = document.createElement('a');
  enlace.href = url;
  enlace.download = nombre;
  if (nuevaPestana) {
    enlace.target = '_blank';
    enlace.rel = 'noopener';
  }
  document.body.appendChild(enlace);
  enlace.click();
  enlace.remove();
  setTimeout(() => URL.revokeObjectURL(url), nuevaPestana ? 60000 : 2000);
}
