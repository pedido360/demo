BEGIN;

-- Recuperación auditada de impresiones del módulo de meseros.
-- Esta migración solo se aplicará cuando exista autorización explícita.

CREATE OR REPLACE FUNCTION public.request_waiter_print_reprint(
    p_job_id uuid,
    p_restaurant_id uuid,
    p_profile_id uuid,
    p_waiter_id uuid,
    p_idempotency_key uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_job record;
    v_existing_request uuid;
BEGIN
    IF p_job_id IS NULL
       OR p_restaurant_id IS NULL
       OR p_profile_id IS NULL
       OR p_waiter_id IS NULL
       OR p_idempotency_key IS NULL THEN
        RAISE EXCEPTION 'Faltan datos para solicitar la reimpresión.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.waiter_accounts wa
        WHERE wa.id = p_waiter_id
          AND wa.profile_id = p_profile_id
          AND wa.restaurant_id = p_restaurant_id
          AND wa.status = 'active'
    ) THEN
        RAISE EXCEPTION 'La cuenta de mesero no está activa o no corresponde al restaurante.'
            USING ERRCODE = '42501';
    END IF;

    SELECT
        pj.id,
        pj.service_order_id,
        pj.destination,
        pj.status,
        pj.last_error,
        pj.attempt_count
    INTO v_job
    FROM public.print_jobs pj
    INNER JOIN public.service_orders so
        ON so.id = pj.service_order_id
    WHERE pj.id = p_job_id
      AND so.restaurant_id = p_restaurant_id
      AND so.waiter_id = p_waiter_id
      AND so.status = 'confirmed'
    FOR UPDATE OF pj;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'El trabajo no pertenece a un pedido confirmado de este mesero.'
            USING ERRCODE = '42501';
    END IF;

    -- La fila bloqueada serializa las solicitudes concurrentes del mismo trabajo.
    SELECT sal.entity_id
    INTO v_existing_request
    FROM public.service_audit_logs sal
    WHERE sal.restaurant_id = p_restaurant_id
      AND sal.entity_type = 'print_job'
      AND sal.entity_id = p_job_id
      AND sal.action = 'waiter_print_reprint_requested'
      AND sal.details->>'idempotency_key' = p_idempotency_key::text
    ORDER BY sal.created_at DESC
    LIMIT 1;

    IF v_existing_request IS NOT NULL THEN
        RETURN v_existing_request;
    END IF;

    IF v_job.status NOT IN ('failed', 'submitted')
       OR v_job.last_error IS NULL
       OR btrim(v_job.last_error) = '' THEN
        RAISE EXCEPTION 'Solo se pueden recuperar trabajos con un error registrado.'
            USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.service_audit_logs (
        restaurant_id,
        actor_profile_id,
        actor_waiter_id,
        action,
        entity_type,
        entity_id,
        details,
        created_at
    )
    VALUES (
        p_restaurant_id,
        p_profile_id,
        p_waiter_id,
        'waiter_print_reprint_requested',
        'print_job',
        p_job_id,
        jsonb_build_object(
            'service_order_id', v_job.service_order_id,
            'destination', v_job.destination,
            'previous_status', v_job.status,
            'previous_error', v_job.last_error,
            'previous_attempt_count', v_job.attempt_count,
            'idempotency_key', p_idempotency_key::text,
            'transaction_id', pg_current_xact_id()::text
        ),
        clock_timestamp()
    );

    UPDATE public.print_jobs
    SET status = 'queued',
        last_error = NULL,
        print_agent_id = NULL,
        claim_token = NULL,
        claimed_at = NULL,
        lease_expires_at = NULL,
        submitted_at = NULL,
        printed_at = NULL,
        updated_at = clock_timestamp()
    WHERE id = p_job_id;

    RETURN p_job_id;
END;
$$;

REVOKE ALL ON FUNCTION public.request_waiter_print_reprint(
    uuid, uuid, uuid, uuid, uuid
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.request_waiter_print_reprint(
    uuid, uuid, uuid, uuid, uuid
) TO service_role;
-- REGLA DE TRANSICION CONTROLADA PARA REIMPRESIONES AUDITADAS
-- Conserva las protecciones originales y autoriza submitted -> queued
-- solo cuando existe una solicitud auditada para ese mismo trabajo.
CREATE OR REPLACE FUNCTION public.enforce_waiter_service_state_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
    transition_allowed boolean := false;
BEGIN
    IF TG_TABLE_NAME = 'table_sessions' THEN
        IF OLD.status IN ('paid', 'cancelled') THEN
            IF to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
                RAISE EXCEPTION 'La cuenta cerrada no puede modificarse ni reabrirse.'
                    USING ERRCODE = '55000';
            END IF;
            RETURN NEW;
        END IF;

        transition_allowed :=
            OLD.status = 'open'
            AND NEW.status IN ('paid', 'cancelled');

    ELSIF TG_TABLE_NAME = 'service_orders' THEN
        IF OLD.status = 'cancelled' THEN
            IF to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
                RAISE EXCEPTION 'El pedido cancelado es un registro histórico inmutable.'
                    USING ERRCODE = '55000';
            END IF;
            RETURN NEW;
        END IF;

        transition_allowed :=
            OLD.status = 'confirmed'
            AND NEW.status = 'cancelled';

    ELSIF TG_TABLE_NAME = 'print_jobs' THEN
        IF OLD.status IN ('printed', 'cancelled') THEN
            IF to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
                RAISE EXCEPTION 'El trabajo de impresión terminado no puede modificarse.'
                    USING ERRCODE = '55000';
            END IF;
            RETURN NEW;
        END IF;

        transition_allowed :=
            (OLD.status = 'queued' AND NEW.status IN ('processing', 'cancelled'))
            OR (OLD.status = 'processing' AND NEW.status IN ('submitted', 'printed', 'failed'))
            OR (OLD.status = 'submitted' AND NEW.status IN ('printed', 'failed'))
            OR (OLD.status = 'failed' AND NEW.status = 'queued')
            OR (
                OLD.status = 'submitted'
                AND NEW.status = 'queued'
                AND EXISTS (
                    SELECT 1
                    FROM public.service_audit_logs sal
                    WHERE sal.restaurant_id = (
                        SELECT so.restaurant_id
                        FROM public.service_orders so
                        WHERE so.id = OLD.service_order_id
                    )
                      AND sal.entity_type = 'print_job'
                      AND sal.entity_id = OLD.id
                      AND sal.action = 'waiter_print_reprint_requested'
                      AND sal.details->>'previous_status' = 'submitted'
                      AND sal.details->>'previous_error' = OLD.last_error
                      AND sal.details->>'transaction_id' = pg_current_xact_id()::text
                )
            );
    END IF;

    IF TG_TABLE_NAME = 'table_sessions' AND transition_allowed THEN
        IF NEW.closed_by_waiter_id IS DISTINCT FROM OLD.opened_by_waiter_id THEN
            RAISE EXCEPTION
                'Solo el mesero responsable puede cerrar esta cuenta.'
                USING ERRCODE = '55000';
        END IF;
    END IF;

    IF NOT transition_allowed THEN
        RAISE EXCEPTION
            'Transicion de estado no permitida en %.%: % -> %.',
            TG_TABLE_SCHEMA, TG_TABLE_NAME, OLD.status, NEW.status
            USING ERRCODE = '55000';
    END IF;

    RETURN NEW;
END;
$function$;

COMMIT;
