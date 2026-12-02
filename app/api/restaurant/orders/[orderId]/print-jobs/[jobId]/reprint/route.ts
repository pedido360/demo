import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const runtime = "nodejs";

function isUuid(value: unknown): value is string {
    return typeof value === "string"
        && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ orderId: string; jobId: string }> }
) {
    try {
        const { orderId, jobId } = await params;

        if (!isUuid(orderId) || !isUuid(jobId)) {
            return NextResponse.json(
                { error: "Identificador de pedido o impresión inválido." },
                { status: 400 }
            );
        }

        let body: { idempotencyKey?: unknown };
        try {
            body = await request.json();
        } catch {
            return NextResponse.json(
                { error: "La solicitud no contiene datos válidos." },
                { status: 400 }
            );
        }

        if (!isUuid(body.idempotencyKey)) {
            return NextResponse.json(
                { error: "Falta una clave válida para proteger la solicitud duplicada." },
                { status: 400 }
            );
        }

        const supabase = await createClient();
        const { data: { user }, error: authError } = await supabase.auth.getUser();

        if (authError || !user) {
            return NextResponse.json(
                { error: "Debes iniciar sesión." },
                { status: 401 }
            );
        }

        const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("id, role, restaurant_id")
            .eq("id", user.id)
            .maybeSingle();

        if (profileError) throw profileError;

        if (!profile || profile.role !== "restaurant_admin" || !profile.restaurant_id) {
            return NextResponse.json(
                { error: "No tienes permisos para solicitar reimpresiones." },
                { status: 403 }
            );
        }

        const { data: job, error: jobError } = await supabaseAdmin
            .from("whatsapp_print_jobs")
            .select("id, order_id, restaurant_id")
            .eq("id", jobId)
            .eq("order_id", orderId)
            .eq("restaurant_id", profile.restaurant_id)
            .maybeSingle();

        if (jobError) throw jobError;

        if (!job) {
            return NextResponse.json(
                { error: "El ticket no existe o no pertenece a este pedido y restaurante." },
                { status: 404 }
            );
        }

        const { data: requestId, error: rpcError } = await supabaseAdmin.rpc(
            "request_whatsapp_print_reprint",
            {
                p_job_id: jobId,
                p_restaurant_id: profile.restaurant_id,
                p_profile_id: profile.id,
                p_idempotency_key: body.idempotencyKey,
            }
        );

        if (rpcError) {
            const message = rpcError.message || "No fue posible solicitar la reimpresión.";
            const conflict = /Solo se puede reimprimir|no está confirmado|no pertenece/i.test(message);

            return NextResponse.json(
                { error: message },
                { status: conflict ? 409 : 400 }
            );
        }

        return NextResponse.json({
            success: true,
            requestId,
            message: "Reimpresión agregada a la cola.",
        });
    } catch (error) {
        console.error("Error solicitando reimpresión WhatsApp:", error);
        return NextResponse.json(
            { error: "Ocurrió un error al solicitar la reimpresión." },
            { status: 500 }
        );
    }
}
