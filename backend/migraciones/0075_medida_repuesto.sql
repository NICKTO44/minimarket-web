-- Módulo FICHA_REPUESTO: la MEDIDA del repuesto ("14x13.5x200", "38x58x10",
-- "4PK1200"), aparte del nombre. Se ve y se busca en el sistema (punto de
-- venta, Productos, Catálogo) pero NO sale en boletas ni facturas: ahí va
-- solo el nombre del producto. Pedido de PFASA (antes la escribían en el
-- nombre y salía en la factura).
--
-- Solo ADITIVO: una columna sin valor por defecto.
ALTER TABLE producto_repuesto ADD COLUMN medida TEXT;
