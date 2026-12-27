-- Índices para leer menos filas en Turso (27-dic-2026).
-- El 26-dic se llenó la cuota de lecturas. Turso cuenta cada fila que la base
-- RECORRE, y estas consultas se repiten solas todo el día:
--
-- 1) Impresión de comandas: cada 4 s se buscan los platos enviados y aún sin
--    imprimir. Un plato queda en estado 'ENVIADO' para siempre, así que el
--    índice por estado obligaba a recorrer todos los platos de la historia.
--    Este índice parcial solo guarda los que faltan imprimir (0 o pocos).
--
-- 2) Reintentos a SUNAT: cada 10 min se buscan los comprobantes pendientes.
--    Sin índice por estado se recorrían todos los comprobantes del negocio.
--    Este índice parcial solo guarda los pendientes.
--
-- Solo ADITIVO: no cambia ni borra datos. Las consultas siguen iguales.
CREATE INDEX IF NOT EXISTS idx_pedido_items_por_imprimir
  ON pedido_items(fecha_envio)
  WHERE estado = 'ENVIADO' AND comanda_impresa IS NULL;

CREATE INDEX IF NOT EXISTS idx_comprobantes_pendientes
  ON comprobantes_electronicos(id)
  WHERE estado = 'PENDIENTE';
