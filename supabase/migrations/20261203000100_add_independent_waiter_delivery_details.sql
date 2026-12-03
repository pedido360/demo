BEGIN;

ALTER TABLE public.service_orders
    ADD COLUMN IF NOT EXISTS delivery_method text,
    ADD COLUMN IF NOT EXISTS delivery_address text,
    ADD COLUMN IF NOT EXISTS delivery_phone text,
    ADD COLUMN IF NOT EXISTS informational_payment_method text;

CREATE OR REPLACE FUNCTION public.confirm_service_order_with_delivery(
    p_restaurant_id uuid,
    p_waiter_id uuid,
    p_order_type text,
    p_table_session_id uuid,
    p_customer_name text,
    p_delivery_method text,
    p_delivery_address text,
    p_delivery_phone text,
    p_informational_payment_method text,
    p_items jsonb,
    p_subtotal numeric,
    p_total numeric,
    p_notes text,
    p_idempotency_key uuid,
    p_cashier_payload jsonb,
    p_kitchen_payload jsonb
)
RETURNS TABLE (
    order_id uuid,
    order_number bigint,
    accumulated_table_total numeric,
    was_duplicate boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    v_result record;
    v_order public.service_orders%ROWTYPE;
    v_delivery_method text;
    v_delivery_address text;
    v_delivery_phone text;
    v_payment_method text;
BEGIN
    IF p_order_type = 'takeaway' AND p_table_session_id IS NULL THEN
        v_delivery_method := COALESCE(p_delivery_method, 'pickup');

        IF v_delivery_method NOT IN ('delivery', 'pickup') THEN
            RAISE EXCEPTION 'La modalidad de entrega no es valida.';
        END IF;

        IF v_delivery_method = 'delivery' THEN
            v_delivery_address := NULLIF(btrim(p_delivery_address), '');
            v_delivery_phone := NULLIF(btrim(p_delivery_phone), '');

            IF v_delivery_address IS NULL OR length(v_delivery_address) > 250 THEN
                RAISE EXCEPTION 'La direccion de entrega es obligatoria y debe tener maximo 250 caracteres.';
            END IF;

            IF v_delivery_phone IS NULL OR length(v_delivery_phone) > 30 THEN
                RAISE EXCEPTION 'El telefono de contacto es obligatorio y debe tener maximo 30 caracteres.';
            END IF;
        END IF;

        v_payment_method := COALESCE(p_informational_payment_method, 'cash');

        IF v_payment_method NOT IN ('cash', 'transfer') THEN
            RAISE EXCEPTION 'La forma de pago informativa no es valida.';
        END IF;
    ELSE
        v_delivery_method := NULL;
        v_delivery_address := NULL;
        v_delivery_phone := NULL;
        v_payment_method := NULL;
    END IF;

    -- Reutiliza la confirmacion atomica y el bloqueo de idempotencia existentes.
    SELECT *
      INTO v_result
      FROM public.confirm_service_order(
          p_restaurant_id,
          p_waiter_id,
          p_order_type,
          p_table_session_id,
          p_items,
          p_subtotal,
          p_total,
          p_notes,
          p_idempotency_key,
          p_cashier_payload,
          p_kitchen_payload
      );

    SELECT *
      INTO v_order
      FROM public.service_orders
     WHERE id = v_result.order_id
       AND restaurant_id = p_restaurant_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'No fue posible recuperar el pedido confirmado.';
    END IF;

    -- Los pedidos anteriores a esta mejora tienen estos campos vacios.
    -- Se completan al recuperar su confirmacion pendiente.
    IF v_result.was_duplicate AND v_order.delivery_method IS NOT NULL THEN
        IF v_order.delivery_method IS DISTINCT FROM v_delivery_method
           OR v_order.delivery_address IS DISTINCT FROM v_delivery_address
           OR v_order.delivery_phone IS DISTINCT FROM v_delivery_phone
           OR v_order.informational_payment_method IS DISTINCT FROM v_payment_method THEN
            RAISE EXCEPTION 'La clave de confirmacion ya pertenece a otro pedido.';
        END IF;
    END IF;

    UPDATE public.service_orders
       SET delivery_method = v_delivery_method,
           delivery_address = v_delivery_address,
           delivery_phone = v_delivery_phone,
           informational_payment_method = v_payment_method
     WHERE id = v_result.order_id
       AND restaurant_id = p_restaurant_id;

    -- Los datos informativos se agregan a los tickets existentes.
    -- No se crean pagos ni se alteran transacciones o saldos.
    UPDATE public.print_jobs
       SET payload = COALESCE(payload, '{}'::jsonb) || jsonb_build_object(
           'delivery_method', v_delivery_method,
           'delivery_address', v_delivery_address,
           'delivery_phone', v_delivery_phone,
           'informational_payment_method', v_payment_method
       )
     WHERE service_order_id = v_result.order_id
       AND restaurant_id = p_restaurant_id
       AND destination IN ('cashier', 'kitchen');

    RETURN QUERY
    SELECT
        v_result.order_id,
        v_result.order_number,
        v_result.accumulated_table_total,
        v_result.was_duplicate;
END;
$function$;

REVOKE ALL ON FUNCTION public.confirm_service_order_with_delivery(
    uuid, uuid, text, uuid, text, text, text, text, text,
    jsonb, numeric, numeric, text, uuid, jsonb, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.confirm_service_order_with_delivery(
    uuid, uuid, text, uuid, text, text, text, text, text,
    jsonb, numeric, numeric, text, uuid, jsonb, jsonb
) TO service_role;

COMMIT;
