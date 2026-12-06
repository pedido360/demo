BEGIN;

ALTER TABLE public.orders
    ADD COLUMN IF NOT EXISTS customer_phone text,
    ADD COLUMN IF NOT EXISTS neighborhood text;

COMMENT ON COLUMN public.orders.customer_phone IS
    'Telefono de contacto del cliente para pedidos online de WhatsApp.';

COMMENT ON COLUMN public.orders.neighborhood IS
    'Barrio de entrega para pedidos online de WhatsApp.';

COMMIT;
