import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { montoEnLetras } from '../utils/numeroALetras';
import { construirCadenaQrSunat } from '../utils/qrSunat';
import { nombreMetodo, pagoParaImprimir } from '../utils/metodoPago';
import { comprobanteClasico, soloFecha } from '../utils/comprobanteClasico';
import { logoEnTicket } from '../utils/logoTicket';
import { sucursalActual } from '../utils/establecimiento';
import { desgloseDeComprobante, etiquetaTasa, LEYENDA_GRATUITA } from '../utils/igv';
import { formatoCantidad, formatoPrecio, subtotalLinea } from '../utils/medidas';
import { enDolares, itemsEnMoneda, simbolo } from '../utils/moneda';

// diasCambio: plazo para cambiar una prenda (módulo "Cambio de prenda");
// 0 o sin el módulo = no se imprime nada.
// fecha: fecha y hora de emisión ya escritas (al reimprimir); sin ella, la
// de este momento (la venta se acaba de hacer).
// vehiculo: { placa, marca, modelo, km, proximo_km, proxima_fecha } (módulo
// "Vehículos y kilometraje"); garantías: [{ nombre, texto }] (módulo "Ficha
// del repuesto"). Sin ellos el ticket es el de siempre.
export default function Recibo({
  venta,
  items,
  nombreTienda,
  // Razón social (emisión directa): va debajo del nombre comercial cuando
  // es distinta, como pide SUNAT en la representación impresa.
  razonSocial = null,
  direccion,
  telefono,
  ruc,
  cajero,
  // Rol de quien imprime, junto a su nombre ("Vendedor", "Administrador"...).
  etiquetaCajero = 'Cajero',
  comprobante,
  cliente,
  diasCambio = 0,
  fecha = null,
  vehiculo = null,
  garantias = [],
  // Módulo "Venta sin conexión": venta guardada sin internet ({ tipo }). El
  // ticket es provisional: la boleta o factura se emite al volver la conexión.
  provisional = null,
  // Formato clásico: quién hizo la venta (al reimprimir). Sin él, `cajero`.
  vendedor = null,
  // URL del logo de Configuración. Solo sale con el módulo "Logo en el ticket".
  logo = null,
}) {
  // Módulo "Comprobante formato clásico": sin hora, "Vendedor" y el
  // teléfono del cliente. El pago ya llega solo con su medio (metodoPago.js).
  const clasico = comprobanteClasico();
  const fechaImpresa = fecha || new Date().toLocaleString('es-PE');
  const esComprobanteReal = !!comprobante;
  // La factura también sale en ticket de 80 mm: lleva el RUC del cliente,
  // la forma de pago y la leyenda de representación impresa.
  const esFactura = comprobante?.tipo === 'FACTURA';
  const formaPago = venta.credito || venta.metodoPago === 'CREDITO' ? 'CRÉDITO' : 'CONTADO';
  const pago = pagoParaImprimir(venta);
  const provisionalConComprobante = !comprobante && provisional && provisional.tipo !== 'NINGUNO';
  const encabezado = comprobante
    ? `${comprobante.tipo === 'FACTURA' ? 'FACTURA ELECTRÓNICA' : 'BOLETA DE VENTA ELECTRÓNICA'}`
    : provisionalConComprobante
      ? 'COMPROBANTE PROVISIONAL'
      : 'NOTA DE VENTA (sin comprobante tributario)';
  const numeroDocumento = comprobante ? `${comprobante.serie}-${String(comprobante.numero).padStart(8, '0')}` : null;

  // Se usan los valores REALES devueltos por el backend (los mismos que
  // se firmaron con FacturaLibre) cuando existen; si no (nota simple, o
  // un comprobante viejo del historial sin estos campos todavía), se
  // recalcula localmente solo para mostrar el desglose visual — nunca
  // para el QR, que solo se dibuja si hay datos reales completos.
  const total = comprobante?.total_venta ?? venta.total;
  // Tasa del negocio y totales por tipo de operación (gravado, exonerado,
  // inafecto), tal como se enviaron a SUNAT.
  const desglose = desgloseDeComprobante(comprobante, total);
  const igv = desglose.igv;

  const totalUnidades = formatoCantidad(items.reduce((sum, item) => sum + item.cantidad, 0));
  // Módulo "Dólares": un comprobante en US$ imprime sus montos en dólares
  // (los cobros y el vuelto siguen en soles, que es como se pagó).
  const usd = enDolares(comprobante);
  const sim = simbolo(comprobante, true);
  const itemsImpresos = itemsEnMoneda(items, comprobante);

  // Cambio de prenda: lo que el cliente devolvió y la diferencia.
  const cambioPrenda = venta.cambioPrenda || null;
  // Último día para cambiar lo comprado hoy.
  const limiteCambio = (() => {
    if (!(diasCambio > 0)) return null;
    const fecha = new Date();
    fecha.setDate(fecha.getDate() + diasCambio);
    return fecha.toLocaleDateString('es-PE');
  })();

  // Factura sujeta a detracción (SPOT): lo que se envió a SUNAT.
  const detraccion = comprobante?.detraccion_monto > 0 ? comprobante : null;

  // --- QR oficial de SUNAT ---
  // Solo se genera si tenemos TODOS los datos reales necesarios (RUC
  // emisor, hash, fecha de emisión). Un comprobante viejo reimpreso
  // desde el historial puede no traerlos todavía — en ese caso, el
  // ticket se imprime igual, simplemente sin QR, en vez de mostrar algo
  // roto o inventado.
  const [qrDataUrl, setQrDataUrl] = useState(null);

  const puedeGenerarQr =
    esComprobanteReal && !!comprobante?.ruc_emisor && !!comprobante?.hash && !!comprobante?.fecha_emision;

  useEffect(() => {
    if (!puedeGenerarQr) {
      setQrDataUrl(null);
      return;
    }

    const cadena = construirCadenaQrSunat({
      ruc: comprobante.ruc_emisor,
      tipoDocumento: comprobante.tipo === 'FACTURA' ? '01' : '03',
      serie: comprobante.serie,
      numero: comprobante.numero,
      igv,
      total,
      fechaEmision: comprobante.fecha_emision,
      tipoDocCliente: comprobante.cliente_tipo_documento_codigo || '0',
      numDocCliente: comprobante.cliente_numero_documento || '-',
      hash: comprobante.hash,
    });

    // Con `scale` cada cuadro del QR mide un número entero de píxeles (con
    // `width` salían bordes grises, que la ticketera imprime borrosos).
    QRCode.toDataURL(cadena, { margin: 0, scale: 6 })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [puedeGenerarQr, comprobante?.hash, comprobante?.serie, comprobante?.numero]);

  // El ticket va directo en <body>, fuera del sistema: al imprimir queda
  // arriba a la izquierda del papel sin importar dónde esté el POS en la
  // pantalla (ver utils/imprimirTicket.js).
  return createPortal(
    <div className="recibo-imprimible">
      {logo && logoEnTicket() && <img className="recibo-logo" src={logo} alt="" />}
      <div className="recibo-centro recibo-nombre-tienda">{nombreTienda}</div>
      {/* Razón social (la pide SUNAT cuando es distinta del nombre comercial). */}
      {razonSocial && razonSocial.trim() !== String(nombreTienda || '').trim() && (
        <div className="recibo-centro recibo-dato-tienda recibo-razon">{razonSocial}</div>
      )}
      {/* Establecimiento anexo: la sucursal antes de la dirección fiscal. */}
      {sucursalActual() && <div className="recibo-centro recibo-dato-tienda">Sucursal: {sucursalActual()}</div>}
      {direccion && (
        <div className="recibo-centro recibo-dato-tienda">
          {sucursalActual() ? 'Dir. fiscal: ' : ''}
          {direccion}
        </div>
      )}
      {telefono && <div className="recibo-centro recibo-dato-tienda">Tel: {telefono}</div>}
      {ruc && <div className="recibo-centro recibo-dato-tienda recibo-ruc">RUC {ruc}</div>}

      <div className="recibo-linea"></div>
      <div className="recibo-centro recibo-comprobante-tipo">{encabezado}</div>
      {numeroDocumento && <div className="recibo-centro recibo-comprobante-numero">{numeroDocumento}</div>}
      <div className="recibo-linea"></div>

      {cliente && (
        <>
          <div className="recibo-seccion-titulo">ADQUIRIENTE</div>
          {cliente.numero_documento && (
            <div className="recibo-fila-meta">
              <span>{esFactura ? 'RUC' : 'Doc.'}</span>
              <span>{cliente.numero_documento}</span>
            </div>
          )}
          <div className="recibo-cliente-nombre">{cliente.nombre_razon_social}</div>
          {cliente.direccion && <div className="recibo-cliente-direccion">{cliente.direccion}</div>}
          {clasico && cliente.telefono && (
            <div className="recibo-fila-meta">
              <span>Teléfono</span>
              <span>{cliente.telefono}</span>
            </div>
          )}
          <div className="recibo-linea"></div>
        </>
      )}

      <div className="recibo-fila-meta">
        <span>Venta</span>
        <span>{venta.folio}</span>
      </div>
      <div className="recibo-fila-meta">
        <span>{esFactura ? 'Emisión' : 'Fecha'}</span>
        <span>{clasico ? soloFecha(fechaImpresa) : fechaImpresa}</span>
      </div>
      <div className="recibo-fila-meta">
        <span>Moneda</span>
        <span>{usd ? 'DÓLARES AMERICANOS' : 'SOLES'}</span>
      </div>
      {esFactura && !(clasico && pago) && (
        <div className="recibo-fila-meta">
          <span>Forma de pago</span>
          <span>{formaPago}</span>
        </div>
      )}
      <div className="recibo-fila-meta">
        <span>{clasico ? 'Vendedor' : etiquetaCajero}</span>
        <span>{(clasico && vendedor) || cajero}</span>
      </div>
      {vehiculo?.placa && (
        <>
          <div className="recibo-fila-meta">
            <span>Placa</span>
            <span>
              {vehiculo.placa}
              {[vehiculo.marca, vehiculo.modelo].filter(Boolean).length > 0 && ` · ${[vehiculo.marca, vehiculo.modelo].filter(Boolean).join(' ')}`}
            </span>
          </div>
          {vehiculo.km != null && (
            <div className="recibo-fila-meta">
              <span>Kilometraje</span>
              <span>{Number(vehiculo.km).toLocaleString('es-PE')} km</span>
            </div>
          )}
        </>
      )}

      <div className="recibo-linea"></div>

      {itemsImpresos.map((item, idx) => (
        <div key={idx} className="recibo-item">
          <div className="recibo-item-nombre">{item.nombre}</div>
          {/* Venta en tabla: código interno y precio sin IGV de la línea. */}
          {(item.codigo || item.sinIgv != null) && (
            <div className="recibo-item-codigo">
              {[item.codigo && `Cód. ${item.codigo}`, item.sinIgv != null && `P. sin IGV S/.${Number(item.sinIgv).toFixed(2)}`]
                .filter(Boolean)
                .join(' · ')}
            </div>
          )}
          <div className="recibo-item-detalle">
            <span>
              {formatoCantidad(item.cantidad)} x {sim}
              {formatoPrecio(item.precio)}
            </span>
            <span>
              {sim}
              {(item.totalMoneda ?? subtotalLinea(item.precio, item.cantidad)).toFixed(2)}
            </span>
          </div>
          {/* Descuento de la línea (p. ej. por un paquete); sin descuento no sale nada. */}
          {item.descuento > 0 && (
            <div className="recibo-item-detalle">
              <span>{item.motivoDescuento || 'Descuento'}</span>
              <span>-S/.{item.descuento.toFixed(2)}</span>
            </div>
          )}
        </div>
      ))}

      <div className="recibo-linea"></div>

      <div className="recibo-fila-meta recibo-fila-meta-sutil">
        <span>Ítems</span>
        <span>{items.length} producto{items.length === 1 ? '' : 's'} · {totalUnidades} unid.</span>
      </div>

      {esComprobanteReal && (
        <>
          <div className="recibo-linea"></div>
          <div className="recibo-fila-meta">
            <span>Op. Gravada</span>
            <span>{sim}{desglose.gravadas.toFixed(2)}</span>
          </div>
          {desglose.exoneradas > 0 && (
            <div className="recibo-fila-meta">
              <span>Op. Exonerada</span>
              <span>{sim}{desglose.exoneradas.toFixed(2)}</span>
            </div>
          )}
          {desglose.inafectas > 0 && (
            <div className="recibo-fila-meta">
              <span>Op. Inafecta</span>
              <span>{sim}{desglose.inafectas.toFixed(2)}</span>
            </div>
          )}
          {desglose.gratuitas > 0 && (
            <div className="recibo-fila-meta">
              <span>Op. Gratuita</span>
              <span>{sim}{desglose.gratuitas.toFixed(2)}</span>
            </div>
          )}
          <div className="recibo-fila-meta">
            <span>IGV ({etiquetaTasa(desglose.tasa)}%)</span>
            <span>{sim}{igv.toFixed(2)}</span>
          </div>
        </>
      )}

      <div className="recibo-linea-doble"></div>

      <div className="recibo-total">
        <span>TOTAL</span>
        <span>
          {sim}
          {total.toFixed(2)}
        </span>
      </div>

      {esComprobanteReal && <div className="recibo-importe-letras">SON: {montoEnLetras(total, usd ? 'USD' : 'PEN')}</div>}
      {/* Venta gratuita: leyenda obligatoria (el precio de cada línea es el valor referencial). */}
      {(comprobante?.gratuita || venta.gratuita) && <div className="recibo-importe-letras">{LEYENDA_GRATUITA}</div>}
      {usd && comprobante?.tipo_cambio > 0 && (
        <div className="recibo-fila-meta recibo-fila-meta-sutil">
          <span>T.C. {Number(comprobante.tipo_cambio).toFixed(3)}</span>
          <span>Equivale a S/.{Number(venta?.total > 0 ? venta.total : total * comprobante.tipo_cambio).toFixed(2)}</span>
        </div>
      )}

      {detraccion && (
        <div className="recibo-detraccion">
          <div className="recibo-detraccion-titulo">OPERACIÓN SUJETA A DETRACCIÓN</div>
          <div className="recibo-fila-meta">
            <span>Detracción ({formatoCantidad(detraccion.detraccion_porcentaje)}%)</span>
            <span>S/.{detraccion.detraccion_monto.toFixed(2)}</span>
          </div>
          {detraccion.detraccion_cuenta && (
            <div className="recibo-fila-meta">
              <span>Cta. Bco. de la Nación</span>
              <span>{detraccion.detraccion_cuenta}</span>
            </div>
          )}
          <div className="recibo-fila-meta">
            <span>Neto a pagar</span>
            <span>
              {sim}
              {(usd && comprobante?.tipo_cambio > 0
                ? total - detraccion.detraccion_monto / comprobante.tipo_cambio
                : total - detraccion.detraccion_monto
              ).toFixed(2)}
            </span>
          </div>
        </div>
      )}

      {/* Con qué pagó el cliente: "Yape", o "Pago mixto" con cada parte. */}
      {pago && (
        <>
          <div className="recibo-fila-meta">
            <span>{clasico ? 'Forma de pago' : 'Pago'}</span>
            <span>{pago.titulo}</span>
          </div>
          {pago.partes.map((p, i) => (
            <div className="recibo-detalle-pago" key={i}>
              <span>{p.nombre}</span>
              <span>S/.{p.monto.toFixed(2)}</span>
            </div>
          ))}
        </>
      )}
      {venta.credito && (
        <div className="recibo-detraccion">
          <div className="recibo-detraccion-titulo">VENTA AL CRÉDITO</div>
          {venta.credito.adelantoPedido > 0 && (
            <div className="recibo-fila-meta">
              <span>Adelanto del pedido</span>
              <span>S/.{venta.credito.adelantoPedido.toFixed(2)}</span>
            </div>
          )}
          {venta.credito.adelanto > 0 && (
            <div className="recibo-fila-meta">
              <span>Adelanto ({nombreMetodo(venta.credito.adelantoMetodo)})</span>
              <span>S/.{venta.credito.adelanto.toFixed(2)}</span>
            </div>
          )}
          <div className="recibo-fila-meta">
            <span>Saldo por pagar</span>
            <span>S/.{venta.credito.saldo.toFixed(2)}</span>
          </div>
          <div className="recibo-fila-meta">
            <span>Plazo</span>
            <span>{venta.credito.dias} días</span>
          </div>
          {venta.credito.dias > 0 && (
            <div className="recibo-fila-meta">
              <span>Cuota 1 vence</span>
              <span>
                {(() => {
                  const vence = new Date();
                  vence.setDate(vence.getDate() + Number(venta.credito.dias));
                  return vence.toLocaleDateString('es-PE');
                })()}
              </span>
            </div>
          )}
        </div>
      )}
      {cambioPrenda && (
        <div className="recibo-detraccion">
          <div className="recibo-detraccion-titulo">CAMBIO DE PRENDA</div>
          <div className="recibo-fila-meta">
            <span>Venta original</span>
            <span>{cambioPrenda.folioOriginal}</span>
          </div>
          {cambioPrenda.items.map((i) => (
            <div key={i.detalle_id} className="recibo-item">
              <div className="recibo-item-nombre">Devuelve: {i.nombre}</div>
              <div className="recibo-item-detalle">
                <span>{formatoCantidad(i.cantidad)} x S/.{i.valor_unitario.toFixed(2)}</span>
                <span>- S/.{(i.valor_unitario * i.cantidad).toFixed(2)}</span>
              </div>
            </div>
          ))}
          <div className="recibo-fila-meta">
            <span>{cambioPrenda.aDevolver > 0 ? 'Devuelto al cliente' : 'Diferencia pagada'}</span>
            <span>S/.{(cambioPrenda.aDevolver > 0 ? cambioPrenda.aDevolver : cambioPrenda.aCobrar).toFixed(2)}</span>
          </div>
        </div>
      )}
      {venta.montoRecibido != null && !(cambioPrenda && cambioPrenda.aCobrar === 0) && (
        <div className="recibo-detalle-pago">
          <span>Efectivo</span>
          <span>S/.{venta.montoRecibido.toFixed(2)}</span>
        </div>
      )}
      {venta.cambio != null && !(cambioPrenda && cambioPrenda.aCobrar === 0) && (
        <div className="recibo-detalle-pago">
          <span>{cambioPrenda ? 'Vuelto' : 'Cambio'}</span>
          <span>S/.{venta.cambio.toFixed(2)}</span>
        </div>
      )}
      {/* Módulo "Dólares": pagado en efectivo en dólares. */}
      {venta.pagoDolares && (
        <>
          <div className="recibo-detalle-pago">
            <span>Efectivo</span>
            <span>US${venta.pagoDolares.recibido.toFixed(2)}</span>
          </div>
          <div className="recibo-detalle-pago">
            <span>Cambio</span>
            <span>
              {venta.pagoDolares.vueltoEn === 'PEN'
                ? `S/.${venta.pagoDolares.vueltoSoles.toFixed(2)}`
                : `US$${venta.pagoDolares.vuelto.toFixed(2)}`}
            </span>
          </div>
        </>
      )}

      <div className="recibo-linea-doble"></div>

      {qrDataUrl && (
        <div className="recibo-qr-wrapper">
          <img src={qrDataUrl} alt="Código QR SUNAT" className="recibo-qr" />
        </div>
      )}

      {esComprobanteReal && (
        <div className="recibo-centro recibo-disclaimer">
          Representación impresa de la {esFactura ? 'FACTURA ELECTRÓNICA' : 'BOLETA DE VENTA ELECTRÓNICA'}.
        </div>
      )}

      {esComprobanteReal && (
        <div className="recibo-centro recibo-disclaimer">
          Consulte este comprobante en el portal de SUNAT escaneando el
          código QR, o revise el documento oficial disponible en el
          sistema.
        </div>
      )}

      {vehiculo && (vehiculo.proximo_km || vehiculo.proxima_fecha) && (
        <div className="recibo-centro recibo-disclaimer">
          <strong>PRÓXIMO SERVICIO</strong>
          <br />
          {[
            vehiculo.proximo_km ? `${Number(vehiculo.proximo_km).toLocaleString('es-PE')} km` : null,
            vehiculo.proxima_fecha ? vehiculo.proxima_fecha.split('-').reverse().join('/') : null,
          ]
            .filter(Boolean)
            .join(' o el ')}
          {vehiculo.proximo_km && vehiculo.proxima_fecha ? ', lo que llegue primero.' : ''}
        </div>
      )}

      {garantias.length > 0 && (
        <div className="recibo-centro recibo-disclaimer">
          <strong>GARANTÍA</strong>
          {garantias.map((g, i) => (
            <div key={i}>
              {g.nombre}: {g.texto}
            </div>
          ))}
          Con este comprobante.
        </div>
      )}

      {limiteCambio && (
        <div className="recibo-centro recibo-disclaimer">
          Cambios hasta el {limiteCambio} ({diasCambio} días), con la prenda sin uso y este comprobante.
        </div>
      )}

      {provisionalConComprobante && (
        <div className="recibo-centro recibo-disclaimer">
          <strong>ESTE TICKET NO ES UN COMPROBANTE DE PAGO.</strong>
          <br />
          Venta registrada sin conexión a internet. Su {provisional.tipo === 'FACTURA' ? 'FACTURA ELECTRÓNICA' : 'BOLETA DE VENTA ELECTRÓNICA'} se
          emitirá con la fecha de esta compra apenas vuelva la conexión, y se le puede enviar por WhatsApp.
        </div>
      )}

      <div className="recibo-centro recibo-gracias">¡Gracias por su compra!</div>
    </div>,
    document.body
  );
}