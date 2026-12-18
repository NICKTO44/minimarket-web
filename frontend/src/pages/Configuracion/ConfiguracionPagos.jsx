import { useEffect, useState } from 'react';
import { api } from '../../api/api';
import { aplicarNumeroPagos, numeroPagosLegible } from '../../utils/numeroPagos';

/**
 * Configuración → Pagos por Yape o Plin (migración 0079). El número sale en
 * los WhatsApp que llevan saldo por pagar (órdenes de lavado, encargos,
 * reparaciones y estado de cuenta), solo en su línea y sin espacios, para
 * que el cliente lo copie y lo pegue en Yape o Plin. Vacío = no sale.
 * Lo cambia el administrador; vale para todo el negocio.
 */
export default function ConfiguracionPagos({ onMensaje }) {
  const [cargado, setCargado] = useState(false);
  const [numero, setNumero] = useState('');
  const [titular, setTitular] = useState('');
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    api
      .numeroPagos()
      .then((p) => {
        setNumero(numeroPagosLegible(p?.numero || ''));
        setTitular(p?.titular || '');
        setCargado(true);
      })
      .catch(() => setCargado(false));
  }, []);

  // Sin la migración en el servidor la tarjeta no aparece.
  if (!cargado) return null;

  const guardar = async () => {
    setGuardando(true);
    onMensaje(null);
    try {
      const p = await api.numeroPagosGuardar(numero, titular);
      aplicarNumeroPagos(p?.numero, p?.titular);
      setNumero(numeroPagosLegible(p?.numero || ''));
      setTitular(p?.titular || '');
      onMensaje({
        tipo: 'exito',
        texto: p?.numero
          ? `Listo: los WhatsApp con saldo por pagar llevarán el número ${numeroPagosLegible(p.numero)} para Yape o Plin.`
          : 'Listo: los WhatsApp ya no llevan número para pagos.',
      });
    } catch (e) {
      onMensaje({ tipo: 'error', texto: e.message });
    } finally {
      setGuardando(false);
    }
  };

  const digitos = numero.replace(/\D/g, '');
  const ejemplo = digitos.length === 9 ? ['💳 Paga por Yape o Plin al:', digitos, ...(titular.trim() ? [`A nombre de: ${titular.trim()}`] : [])] : null;

  return (
    <div className="cfg-card">
      <h3 className="cfg-subtitulo-seccion">Pagos por Yape o Plin</h3>
      <p className="cfg-nota-moneda">
        Este número sale en los mensajes de WhatsApp que llevan <strong>saldo por pagar</strong> (órdenes, encargos,
        reparaciones y estado de cuenta). Va solo en su línea y sin espacios, para que tu cliente lo copie y lo pegue en
        Yape o Plin. Déjalo vacío si no quieres que salga.
      </p>
      <div className="cfg-campo-fila">
        <div className="cfg-campo">
          <label>Número de Yape o Plin</label>
          <input
            inputMode="tel"
            placeholder="Ej.: 919 059 247"
            maxLength={15}
            value={numero}
            disabled={guardando}
            onChange={(e) => setNumero(e.target.value.replace(/[^\d\s+]/g, ''))}
          />
        </div>
        <div className="cfg-campo">
          <label>A nombre de (opcional)</label>
          <input
            placeholder="Ej.: Lavandería La Cubana"
            maxLength={60}
            value={titular}
            disabled={guardando}
            onChange={(e) => setTitular(e.target.value)}
          />
        </div>
      </div>
      {ejemplo && (
        <p className="cfg-nota-moneda">
          Así sale en el mensaje:
          <br />
          {ejemplo.map((l) => (
            <span key={l}>
              {l}
              <br />
            </span>
          ))}
        </p>
      )}
      <button className="cfg-boton-guardar" onClick={guardar} disabled={guardando}>
        {guardando ? 'Guardando…' : 'Guardar número para pagos'}
      </button>
    </div>
  );
}
