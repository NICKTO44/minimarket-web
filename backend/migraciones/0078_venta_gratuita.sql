-- Módulo VENTA_GRATUITA: transferencia gratuita (obsequios a clientes,
-- entregas a trabajadores). La venta guarda el código del catálogo 07 de
-- SUNAT que eligió el negocio (13 = Retiro, 16 = Entrega a trabajadores...).
-- Su total es 0 y cada línea guarda el valor referencial en precio_unitario.
--
-- Solo ADITIVO: una columna sin valor por defecto. NULL = venta de siempre.
ALTER TABLE ventas ADD COLUMN gratuita TEXT;
