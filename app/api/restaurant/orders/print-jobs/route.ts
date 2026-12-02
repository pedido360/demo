import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const runtime = "nodejs";

export async function GET() {
    try {
        const supabase = await createClient();
        const { data: { user }, error: authError } = await supabase.auth.getUser();

        if (authError || !user) {
            return NextResponse.json({ error: "Debes iniciar sesión." }, { status: 401 });
        }

        const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("id, role, restaurant_id")
            .eq("id", user.id)
            .maybeSingle();

        if (profileError) throw profileError;

        if (!profile || profile.role !== "restaurant_admin" || !profile.restaurant_id) {
            return NextResponse.json({ error: "No tienes permisos para consultar estas impresiones." }, { status: 403 });
        }

        const { data: jobs, error: jobsError } = await supabaseAdmin
            .from("whatsapp_print_jobs")
            .select("id, order_id, destination, status, attempt_count, last_error, created_at, updated_at, submitted_at, printed_at")
            .eq("restaurant_id", profile.restaurant_id)
            .order("created_at", { ascending: false });

        if (jobsError) throw jobsError;

        const jobIds = (jobs ?? []).map((job) => job.id);
        let history: {
            id: string;
            job_id: string;
            requested_at: string;
            previous_status: string;
            attempt_count_at_request: number;
            requested_by: string;
        }[] = [];

        if (jobIds.length > 0) {
            const { data: requests, error: historyError } = await supabaseAdmin
                .from("whatsapp_print_reprint_requests")
                .select("id, job_id, requested_at, previous_status, attempt_count_at_request, requested_by_profile_id")
                .eq("restaurant_id", profile.restaurant_id)
                .in("job_id", jobIds)
                .order("requested_at", { ascending: false });

            if (historyError) throw historyError;

            const profileIds = [...new Set((requests ?? []).map((item) => item.requested_by_profile_id))];
            let namesById = new Map<string, string>();

            if (profileIds.length > 0) {
                const { data: profiles, error: namesError } = await supabaseAdmin
                    .from("profiles")
                    .select("id, full_name")
                    .in("id", profileIds)
                    .eq("restaurant_id", profile.restaurant_id);

                if (namesError) throw namesError;

                namesById = new Map(
                    (profiles ?? []).map((item) => [item.id, item.full_name || "Administrador"])
                );
            }

            history = (requests ?? []).map((item) => ({
                id: item.id,
                job_id: item.job_id,
                requested_at: item.requested_at,
                previous_status: item.previous_status,
                attempt_count_at_request: item.attempt_count_at_request,
                requested_by: namesById.get(item.requested_by_profile_id) ?? "Administrador",
            }));
        }

        return NextResponse.json({ success: true, jobs: jobs ?? [], history });
    } catch (error) {
        console.error("Error consultando estados de impresión WhatsApp:", error);
        return NextResponse.json(
            { error: "No fue posible consultar los estados de impresión." },
            { status: 500 }
        );
    }
}
