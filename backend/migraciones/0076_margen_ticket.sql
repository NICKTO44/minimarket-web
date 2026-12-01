-- Margen extra a la izquierda del ticket (en mm), por negocio. Para las
-- ticketeras que se comen unos milímetros del borde izquierdo (pasó en La
-- Sazón del Barrio con el driver genérico de Epson). El texto empieza más
-- adentro; el ancho total del ticket no cambia.
--
-- Solo ADITIVO: una columna sin valor por defecto. NULL = 0 = como siempre.
ALTER TABLE configuracion_tienda ADD COLUMN ticket_margen_izq REAL;
