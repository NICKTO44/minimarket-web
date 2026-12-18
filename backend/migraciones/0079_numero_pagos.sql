-- Número para pagos por Yape o Plin (Configuración → Datos del negocio).
-- Sale en los WhatsApp que llevan saldo por pagar (órdenes de lavado,
-- encargos, reparaciones, estado de cuenta), para que el cliente lo copie y
-- pague sin preguntar. Pedido de Lavandería La Cubana (dic-2026).
--
-- Solo ADITIVO: dos columnas sin valor por defecto. NULL = no sale nada.
ALTER TABLE configuracion_tienda ADD COLUMN pagos_numero TEXT;
ALTER TABLE configuracion_tienda ADD COLUMN pagos_titular TEXT;
