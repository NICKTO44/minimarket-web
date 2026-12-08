import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/api';

const usd = (n) => `US$ ${Number(n || 0).toFixed(2)}`;

/**
 * Módulo "Dólares" con caja en dólares (Configuración → Dólares): los US$ en
 * efectivo de la caja abierta. Las ventas cobradas en dólares no tocan el
 * efectivo en soles (el sistema las compensa solo); aquí se cuadran los
 * dólares: lo inicial, lo recibido, los vueltos y lo contado al cerrar.
 */
export default function CajaDolares({ cajaId }) {
  const [activa, setActiva] = useState(false);
  const [resumen, setResumen] = useState(null);
  const [inicial, setInicial] = useState('');
  const [contado, setContado] = useState('');
  const [aviso, setAviso] = useState(null);
  const [guardando, setGuardando] = useState(false);

  const cargar = useCallback(() => {
    api
      .dolaresCaja()
      .then((r) => {
        setResumen(r);
        setInicial(r.monto_inicial ? String(r.monto_inicial) : '');
        if (r.contado != null) setContado(String(r.contado));
      })
      .catch(() => setResumen(null));
  }, []);

  useEffect(() => {
    api
      .dolaresConfiguracion()
      .then((c) => {
        setActiva(!!c.caja_dolares);
        if (c.caja_dolares) cargar();
      })
      .catch(() => setActiva(false));
  }, [cargar, cajaId]);

  if (!activa || !resumen) return null;

  const guardar = async (datos, texto) => {
    setGuardando(true);
    setAviso(null);
    try {
      const r = await api.dolaresCajaGuardar(datos);
      setResumen(r);
      setAviso({ tipo: 'exito', texto });
    } catch (e) {
      setAviso({ tipo: 'error', texto: e.message });
    } finally {
      setGuardando(false);
    }
  };

  const contadoNum = parseFloat(contado);
  const diferencia = Number.isFinite(contadoNum) ? Math.round((contadoNum - resumen.esperado) * 100) / 100 : null;

  return (
    <div className="caja-dolares">
      <h3 className="caja-subtitulo-cierre">Caja en dólares</h3>
      <div className="caja-dolares-fila">
        <span>Inicial</span>
        <span>
          <input type="number" min="0" step="0.01" value={inicial} onChange={(e) => setInicial(e.target.value)} placeholder="0.00" />
          <button
            type="button"
            disabled={guardando || !(parseFloat(inicial) >= 0)}
            onClick={() => guardar({ monto_inicial: parseFloat(inicial) || 0 }, 'Inicial en dólares guardado.')}
          >
            Guardar
          </button>
        </span>
      </div>
      <div className="caja-dolares-fila">
        <span>Recibido por ventas</span>
        <strong>{usd(resumen.ventas)}</strong>
      </div>
      <div className="caja-dolares-fila">
        <span>Vueltos en dólares</span>
        <strong>- {usd(resumen.vueltos)}</strong>
      </div>
      <div className="caja-dolares-fila caja-dolares-total">
        <span>Debe haber</span>
        <strong>{usd(resumen.esperado)}</strong>
      </div>
      <label className="caja-label">Dólares contados al cerrar</label>
      <div className="caja-dolares-fila">
        <input type="number" min="0" step="0.01" value={contado} onChange={(e) => setContado(e.target.value)} placeholder="0.00" />
        <button
          type="button"
          disabled={guardando || !Number.isFinite(contadoNum)}
          onClick={() => guardar({ contado: contadoNum }, 'Conteo de dólares guardado.')}
        >
          Guardar conteo
        </button>
      </div>
      {diferencia !== null && (
        <p className={`caja-diferencia-preview ${Math.abs(diferencia) < 0.01 ? 'ok' : 'alerta'}`}>
          Diferencia: {diferencia > 0 ? '+' : ''}
          {usd(diferencia)}
        </p>
      )}
      <p className="caja-dolares-nota">Antes de cerrar la caja, cuenta los dólares y guarda el conteo.</p>
      {aviso && <p className={`caja-mensaje caja-mensaje-${aviso.tipo}`}>{aviso.texto}</p>}
    </div>
  );
}
