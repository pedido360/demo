BEGIN;

-- =========================================================
-- 1. COLA INDEPENDIENTE PARA PEDIDOS DE WHATSAPP
-- =========================================================

CREATE TABLE public.whatsapp_print_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL
        REFERENCES public.orders(id) ON DELETE RESTRICT,
    restaurant_id uuid NOT NULL
        REFERENCES public.restaurants(id) ON DELETE RESTRICT,
    destination text NOT NULL
        CHECK (destination IN ('cashier', 'kitchen')),
    status text NOT NULL DEFAULT 'queued'
        CHECK (
            status IN (
                'queued', 'processing', 'submitted',
                'printed', 'failed', 'cancelled'
            )
        ),
    payload jsonb NOT NULL
        CHECK (jsonb_typeof(payload) = 'object'),
    print_agent_id uuid
        REFERENCES public.print_agents(id) ON DELETE RESTRICT,
    claim_token uuid,
    claimed_at timestamptz,
    lease_expires_at timestamptz,
    attempt_count integer NOT NULL DEFAULT 0
        CHECK (attempt_count >= 0),
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    submitted_at timestamptz,
    printed_at timestamptz,
    UNIQUE (order_id, destination)
);

CREATE INDEX whatsapp_print_jobs_queue_idx
    ON public.whatsapp_print_jobs (restaurant_id, status, created_at)
    WHERE status = 'queued';

CREATE INDEX whatsapp_print_jobs_processing_lease_idx
    ON public.whatsapp_print_jobs (lease_expires_at)
    WHERE status = 'processing';

ALTER TABLE public.whatsapp_print_jobs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.whatsapp_print_jobs
    FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.whatsapp_print_jobs TO service_role;


-- =========================================================
-- 2. CONFIRMAR PEDIDO Y ENCOLAR LOS DOS TIQUETES
--    La confirmación y la creación de trabajos son atómicas.
-- =========================================================

CREATE OR REPLACE FUNCTION public.confirm_whatsapp_order_and_enqueue(
    p_order_id uuid,
    p_restaurant_id uuid,
    p_cashier_payload jsonb,
    p_kitchen_payload jsonb
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    v_order public.orders%ROWTYPE;
    v_already_confirmed boolean := false;
BEGIN
    IF jsonb_typeof(p_cashier_payload) IS DISTINCT FROM 'object'
       OR jsonb_typeof(p_kitchen_payload) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Los tiquetes de impresión no tienen un formato válido.';
    END IF;

    SELECT *
      INTO v_order
      FROM public.orders
     WHERE id = p_order_id
       AND restaurant_id = p_restaurant_id
       AND source = 'whatsapp'
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'El pedido no existe o no pertenece a este restaurante.';
    END IF;

    IF v_order.status = 'confirmed' THEN
        v_already_confirmed := true;
    ELSIF v_order.status = 'pending' THEN
        UPDATE public.orders
           SET status = 'confirmed',
               updated_at = now()
         WHERE id = p_order_id
           AND restaurant_id = p_restaurant_id;
    ELSE
        RAISE EXCEPTION 'El pedido no está pendiente de confirmación.';
    END IF;

    INSERT INTO public.whatsapp_print_jobs (
        order_id,
        restaurant_id,
        destination,
        payload
    )
    VALUES
        (p_order_id, p_restaurant_id, 'cashier', p_cashier_payload),
        (p_order_id, p_restaurant_id, 'kitchen', p_kitchen_payload)
    ON CONFLICT (order_id, destination) DO NOTHING;

    RETURN CASE
        WHEN v_already_confirmed THEN 'already_confirmed'
        ELSE 'queued'
    END;
END;
$function$;


-- =========================================================
-- 3. RECLAMAR TRABAJOS DE AMBAS COLAS
--    Devuelve el mismo contrato que consume el agente.
--    Selecciona los trabajos más antiguos entre ambas colas.
-- =========================================================

CREATE OR REPLACE FUNCTION public.claim_all_print_jobs(
    p_agent_id uuid,
    p_limit integer DEFAULT 5,
    p_lease_seconds integer DEFAULT 60
)
RETURNS TABLE (
    job_id uuid,
    service_order_id uuid,
    destination text,
    payload jsonb,
    claim_token uuid,
    attempt_count integer,
    lease_expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    v_restaurant_id uuid;
    v_limit integer;
    v_lease integer;
BEGIN
    SELECT pa.restaurant_id
      INTO v_restaurant_id
      FROM public.print_agents pa
     WHERE pa.id = p_agent_id
       AND pa.is_active = true;

    IF v_restaurant_id IS NULL THEN
        RAISE EXCEPTION 'Agente de impresión inexistente o inactivo.';
    END IF;

    -- Evita reclamos simultáneos de la cola del mismo restaurante.
    PERFORM pg_advisory_xact_lock(
        hashtextextended('print-queue:' || v_restaurant_id::text, 0)
    );

    v_limit := LEAST(GREATEST(COALESCE(p_limit, 5), 1), 25);
    v_lease := LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 15), 300);

    RETURN QUERY
    WITH
    combined AS MATERIALIZED (
        SELECT pj.id, pj.created_at, 'waiter'::text AS queue_source
          FROM public.print_jobs pj
         WHERE pj.restaurant_id = v_restaurant_id
           AND pj.status = 'queued'
        UNION ALL
        SELECT wj.id, wj.created_at, 'whatsapp'::text AS queue_source
          FROM public.whatsapp_print_jobs wj
         WHERE wj.restaurant_id = v_restaurant_id
           AND wj.status = 'queued'
    ),
    selected AS MATERIALIZED (
        SELECT c.id, c.queue_source
          FROM combined c
         ORDER BY c.created_at, c.id
         LIMIT v_limit
    ),
    waiter_locked AS MATERIALIZED (
        SELECT pj.id
          FROM public.print_jobs pj
          JOIN selected s ON s.id = pj.id AND s.queue_source = 'waiter'
         WHERE pj.restaurant_id = v_restaurant_id AND pj.status = 'queued'
         ORDER BY pj.created_at, pj.id
         FOR UPDATE OF pj SKIP LOCKED
    ),
    whatsapp_locked AS MATERIALIZED (
        SELECT wj.id
          FROM public.whatsapp_print_jobs wj
          JOIN selected s ON s.id = wj.id AND s.queue_source = 'whatsapp'
         WHERE wj.restaurant_id = v_restaurant_id AND wj.status = 'queued'
         ORDER BY wj.created_at, wj.id
         FOR UPDATE OF wj SKIP LOCKED
    ),
    claimed_waiter AS (
        UPDATE public.print_jobs pj
           SET status = 'processing',
               print_agent_id = p_agent_id,
               claim_token = gen_random_uuid(),
               claimed_at = now(),
               lease_expires_at = now() + make_interval(secs => v_lease),
               attempt_count = pj.attempt_count + 1,
               updated_at = now()
          FROM waiter_locked l
         WHERE pj.id = l.id
           AND pj.restaurant_id = v_restaurant_id
           AND pj.status = 'queued'
        RETURNING
            pj.id AS job_id,
            pj.service_order_id,
            pj.destination,
            pj.payload,
            pj.claim_token,
            pj.attempt_count,
            pj.lease_expires_at
    ),
    claimed_whatsapp AS (
        UPDATE public.whatsapp_print_jobs wj
           SET status = 'processing',
               print_agent_id = p_agent_id,
               claim_token = gen_random_uuid(),
               claimed_at = now(),
               lease_expires_at = now() + make_interval(secs => v_lease),
               attempt_count = wj.attempt_count + 1,
               updated_at = now()
          FROM whatsapp_locked l
         WHERE wj.id = l.id
           AND wj.restaurant_id = v_restaurant_id
           AND wj.status = 'queued'
        RETURNING
            wj.id AS job_id,
            wj.order_id AS service_order_id,
            wj.destination,
            wj.payload,
            wj.claim_token,
            wj.attempt_count,
            wj.lease_expires_at
    )
    SELECT * FROM claimed_waiter
    UNION ALL
    SELECT * FROM claimed_whatsapp;
END;
$function$;


-- =========================================================
-- 4. RECONOCER EL RESULTADO EN LA COLA CORRECTA
--    La función original de meseros permanece intacta.
-- =========================================================

CREATE OR REPLACE FUNCTION public.acknowledge_any_print_job(
    p_job_id uuid,
    p_agent_id uuid,
    p_claim_token uuid,
    p_result text,
    p_error text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
    IF p_result NOT IN ('submitted', 'printed', 'failed') THEN
        RAISE EXCEPTION 'Resultado de impresión no válido.';
    END IF;

    UPDATE public.whatsapp_print_jobs wj
       SET status = p_result,
           last_error = CASE
               WHEN p_result = 'failed' THEN COALESCE(p_error, 'Error de impresion sin detalle.')
               WHEN p_result = 'submitted' THEN p_error
               ELSE NULL
           END,
           submitted_at = CASE
               WHEN p_result IN ('submitted', 'printed') THEN now()
               ELSE wj.submitted_at
           END,
           printed_at = CASE
               WHEN p_result = 'printed' THEN now()
               ELSE wj.printed_at
           END,
           claim_token = NULL,
           claimed_at = NULL,
           lease_expires_at = NULL,
           updated_at = now()
     WHERE wj.id = p_job_id
       AND wj.print_agent_id = p_agent_id
       AND wj.claim_token = p_claim_token
       AND wj.status = 'processing'
       AND wj.lease_expires_at > now()
       AND EXISTS (
           SELECT 1
             FROM public.print_agents pa
            WHERE pa.id = p_agent_id
              AND pa.restaurant_id = wj.restaurant_id
              AND pa.is_active = true
       );

    IF FOUND THEN
        RETURN;
    END IF;

    -- Si no es un trabajo de WhatsApp, conserva el flujo original.
    PERFORM public.acknowledge_print_job(
        p_job_id,
        p_agent_id,
        p_claim_token,
        p_result,
        p_error
    );
END;
$function$;


-- =========================================================
-- 5. PERMISOS: SOLO SERVICE ROLE PUEDE EJECUTAR RPC
-- =========================================================

REVOKE ALL ON FUNCTION public.confirm_whatsapp_order_and_enqueue(
    uuid, uuid, jsonb, jsonb
) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.claim_all_print_jobs(
    uuid, integer, integer
) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.acknowledge_any_print_job(
    uuid, uuid, uuid, text, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.confirm_whatsapp_order_and_enqueue(
    uuid, uuid, jsonb, jsonb
) TO service_role;

GRANT EXECUTE ON FUNCTION public.claim_all_print_jobs(
    uuid, integer, integer
) TO service_role;

GRANT EXECUTE ON FUNCTION public.acknowledge_any_print_job(
    uuid, uuid, uuid, text, text
) TO service_role;


CREATE OR REPLACE FUNCTION public.recover_expired_print_jobs()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    v_count integer;
BEGIN
    UPDATE public.print_jobs
       SET status = 'failed',
           last_error = 'La reserva de impresion vencio. Verificar fisicamente la impresora antes de reintentar.',
           claim_token = NULL,
           claimed_at = NULL,
           lease_expires_at = NULL,
           updated_at = now()
     WHERE status = 'processing'
       AND lease_expires_at <= now();

    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.recover_expired_print_jobs()
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recover_expired_print_jobs()
    TO service_role;

CREATE OR REPLACE FUNCTION public.recover_expired_whatsapp_print_jobs()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    v_count integer;
BEGIN
    UPDATE public.whatsapp_print_jobs
       SET status = 'failed',
           last_error = 'La reserva de impresion vencio. Verificar fisicamente la impresora antes de reintentar.',
           claim_token = NULL,
           claimed_at = NULL,
           lease_expires_at = NULL,
           updated_at = now()
     WHERE status = 'processing'
       AND lease_expires_at <= now();

    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.recover_expired_whatsapp_print_jobs()
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recover_expired_whatsapp_print_jobs()
    TO service_role;

-- Recupera reservas vencidas cada minuto sin reimprimir automaticamente.
DO $cron$
DECLARE
    v_job_id bigint;
BEGIN
    SELECT jobid INTO v_job_id
    FROM cron.job
    WHERE jobname = 'pedidos360-recover-expired-whatsapp-print-jobs';

    IF v_job_id IS NOT NULL THEN
        PERFORM cron.unschedule(v_job_id);
    END IF;

    PERFORM cron.schedule(
        'pedidos360-recover-expired-whatsapp-print-jobs',
        '* * * * *',
        'SELECT public.recover_expired_whatsapp_print_jobs();'
    );
END;
$cron$;


-- =========================================================
-- 8. HISTORIAL Y SOLICITUD SEGURA DE REIMPRESIONES WHATSAPP
-- =========================================================

CREATE TABLE public.whatsapp_print_reprint_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id uuid NOT NULL REFERENCES public.whatsapp_print_jobs(id) ON DELETE RESTRICT,
    order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
    restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE RESTRICT,
    requested_by_profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    idempotency_key uuid NOT NULL,
    previous_status text NOT NULL CHECK (previous_status IN ('failed', 'printed')),
    attempt_count_at_request integer NOT NULL CHECK (attempt_count_at_request >= 0),
    UNIQUE (job_id, idempotency_key),
    requested_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX whatsapp_print_reprint_requests_job_idx
    ON public.whatsapp_print_reprint_requests (job_id, requested_at DESC);

ALTER TABLE public.whatsapp_print_reprint_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.whatsapp_print_reprint_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.whatsapp_print_reprint_requests TO service_role;

CREATE OR REPLACE FUNCTION public.request_whatsapp_print_reprint(
    p_job_id uuid,
    p_restaurant_id uuid,
    p_profile_id uuid,
    p_idempotency_key uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    v_job public.whatsapp_print_jobs%ROWTYPE;
    v_existing_id uuid;
    v_request_id uuid;
BEGIN
    IF p_idempotency_key IS NULL THEN
        RAISE EXCEPTION 'Falta la clave de solicitud.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = p_profile_id
          AND restaurant_id = p_restaurant_id
          AND role = 'restaurant_admin'
    ) THEN
        RAISE EXCEPTION 'No tienes permisos para solicitar esta reimpresión.';
    END IF;

    SELECT id INTO v_existing_id
    FROM public.whatsapp_print_reprint_requests
    WHERE job_id = p_job_id
      AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
        RETURN v_existing_id;
    END IF;

    SELECT * INTO v_job
    FROM public.whatsapp_print_jobs
    WHERE id = p_job_id AND restaurant_id = p_restaurant_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'El trabajo no existe en este restaurante.';
    END IF;

    -- Revisión posterior al bloqueo: evita duplicados concurrentes.
    SELECT id INTO v_existing_id
    FROM public.whatsapp_print_reprint_requests
    WHERE job_id = p_job_id
      AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
        RETURN v_existing_id;
    END IF;

    IF v_job.status NOT IN ('failed', 'printed') THEN
        RAISE EXCEPTION 'Solo se puede reimprimir un ticket con estado impreso o fallido.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.orders o
        WHERE o.id = v_job.order_id
          AND o.restaurant_id = p_restaurant_id
          AND o.source = 'whatsapp'
          AND o.status = 'confirmed'
    ) THEN
        RAISE EXCEPTION 'El pedido WhatsApp no está confirmado o no pertenece al restaurante.';
    END IF;

    INSERT INTO public.whatsapp_print_reprint_requests (
        job_id, order_id, restaurant_id, requested_by_profile_id,
        idempotency_key, previous_status, attempt_count_at_request
    )
    VALUES (
        v_job.id, v_job.order_id, v_job.restaurant_id, p_profile_id,
        p_idempotency_key, v_job.status, v_job.attempt_count
    )
    RETURNING id INTO v_request_id;

    UPDATE public.whatsapp_print_jobs
    SET status = 'queued',
        claim_token = NULL,
        claimed_at = NULL,
        lease_expires_at = NULL,
        last_error = NULL,
        submitted_at = NULL,
        printed_at = NULL,
        print_agent_id = NULL,
        updated_at = now()
    WHERE id = v_job.id AND restaurant_id = p_restaurant_id;

    RETURN v_request_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.request_whatsapp_print_reprint(uuid, uuid, uuid, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_whatsapp_print_reprint(uuid, uuid, uuid, uuid)
    TO service_role;

COMMIT;
