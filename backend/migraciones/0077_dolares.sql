-- Módulo "Dólares" (DOLARES): compras, ventas y caja en US$.
-- Todo el sistema sigue en soles: cada monto en US$ se guarda también con su
-- tipo de cambio y su equivalente en soles (caja, ganancias y reportes no cambian).

-- Tipo de cambio oficial (SUNAT/SBS) por fecha consultada. fecha_publicada:
-- la fecha cuyo valor se usó (fin de semana o feriado = el último publicado).
CREATE TABLE IF NOT EXISTS tipos_cambio (
  fecha TEXT PRIMARY KEY,
  fecha_publicada TEXT NOT NULL,
  compra REAL NOT NULL CHECK (compra > 0),
  venta REAL NOT NULL CHECK (venta > 0),
  fuente TEXT NOT NULL DEFAULT 'FACTILIZA',
  fecha_registro TEXT DEFAULT (datetime('now', 'localtime'))
);

-- Opciones del módulo que configura cada negocio (una sola fila).
--   precio_fijo_usd: 1 = los productos pueden tener un precio fijo en US$.
--   tc_cobro: OFICIAL = para cobrar en soles una venta en US$ se usa el T.C.
--             oficial; PROPIO = el oficial + tc_cobro_margen (ej. 0.03).
--   caja_dolares: 1 = los US$ se cuadran en su propia caja.
CREATE TABLE IF NOT EXISTS configuracion_dolares (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  precio_fijo_usd INTEGER NOT NULL DEFAULT 0,
  tc_cobro TEXT NOT NULL DEFAULT 'OFICIAL' CHECK (tc_cobro IN ('OFICIAL', 'PROPIO')),
  tc_cobro_margen REAL NOT NULL DEFAULT 0 CHECK (tc_cobro_margen >= 0 AND tc_cobro_margen <= 1),
  caja_dolares INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO configuracion_dolares (id) VALUES (1);

-- Compras: moneda del comprobante del proveedor. Los montos de siempre
-- (subtotal, total, precio_compra) quedan en soles; en US$ van aparte.
ALTER TABLE compras ADD COLUMN moneda TEXT NOT NULL DEFAULT 'PEN';
ALTER TABLE compras ADD COLUMN tipo_cambio REAL;
ALTER TABLE compras ADD COLUMN total_moneda REAL;
ALTER TABLE compras ADD COLUMN descuento_moneda REAL;
ALTER TABLE compras ADD COLUMN fecha_comprobante TEXT;
ALTER TABLE detalles_compra ADD COLUMN precio_moneda REAL;

-- Ventas en US$ (fase 2). La venta sigue en soles (caja, stock, ganancias y
-- reportes de siempre). tipo_cambio: el oficial de venta de la fecha (el del
-- comprobante); tipo_cambio_cobro: con el que se cobra en soles (oficial o el
-- propio del negocio). precio_moneda: precio unitario en US$ de cada línea.
ALTER TABLE ventas ADD COLUMN moneda TEXT NOT NULL DEFAULT 'PEN';
ALTER TABLE ventas ADD COLUMN tipo_cambio REAL;
ALTER TABLE ventas ADD COLUMN tipo_cambio_cobro REAL;
ALTER TABLE ventas ADD COLUMN total_moneda REAL;
ALTER TABLE detalles_venta ADD COLUMN precio_moneda REAL;

-- Precio fijo en US$ de un producto (opción "precio fijo en dólares").
ALTER TABLE productos ADD COLUMN precio_usd REAL;

-- Moneda del comprobante emitido (para listarlo y reimprimirlo igual).
ALTER TABLE comprobantes_electronicos ADD COLUMN moneda TEXT NOT NULL DEFAULT 'PEN';
ALTER TABLE comprobantes_electronicos ADD COLUMN tipo_cambio REAL;
ALTER TABLE comprobantes_electronicos ADD COLUMN total_moneda REAL;

-- Caja en dólares (fase 3, opción caja_dolares): una por cada caja en soles
-- (con VARIAS_CAJAS, una por vendedor). Los US$ en efectivo se cuadran aquí.
CREATE TABLE IF NOT EXISTS cajas_dolares (
  caja_id INTEGER PRIMARY KEY,
  monto_inicial REAL NOT NULL DEFAULT 0 CHECK (monto_inicial >= 0),
  contado REAL,
  diferencia REAL,
  fecha_cierre TEXT,
  FOREIGN KEY (caja_id) REFERENCES cajas(id) ON DELETE CASCADE
);

-- Entradas y salidas de US$: VENTA (+ lo recibido) y VUELTO (- lo devuelto
-- en dólares). monto en US$; tipo_cambio: el de cobro de esa venta.
CREATE TABLE IF NOT EXISTS movimientos_dolares (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  caja_id INTEGER NOT NULL,
  venta_id INTEGER,
  tipo TEXT NOT NULL CHECK (tipo IN ('VENTA', 'VUELTO')),
  monto REAL NOT NULL,
  tipo_cambio REAL,
  usuario_id INTEGER NOT NULL,
  fecha_hora TEXT DEFAULT (datetime('now', 'localtime')),
  FOREIGN KEY (caja_id) REFERENCES cajas(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_movimientos_dolares_caja ON movimientos_dolares(caja_id);
