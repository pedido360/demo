import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const runtime = "nodejs";

type Row = Record<string, unknown>;

function isUuid(value: string) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function text(value: unknown, fallback = ""): string {
    return typeof value === "string" ? value.trim() : fallback;
}

function number(value: unknown, fallback = 0): number {
    const result = Number(value);
    return Number.isFinite(result) ? result : fallback;
}

function option(value: unknown) {
    if (!value || typeof value !== "object") return null;
    const item = value as Row;
    if (!text(item.name)) return null;
    return { id: text(item.id), name: text(item.name) };
}

function buildItems(rawItems: unknown[]) {
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
        throw new Error("El pedido no contiene productos.");
    }

    return rawItems.map((raw) => {
        if (!raw || typeof raw !== "object") {
            throw new Error("Hay un producto con formato inválido.");
        }

        const item = raw as Row;
        const product = item.product as Row | undefined;
        if (!product || !text(product.name)) {
            throw new Error("Hay un producto sin nombre.");
        }

        const quantity = Math.max(1, Math.floor(number(item.quantity, 1)));
        const productInfo = {
            id: text(product.id),
            name: text(product.name),
        };

        if (item.dailyMenu && typeof item.dailyMenu === "object") {
            const menu = item.dailyMenu as Row;
            const size = menu.size as Row | undefined;
            if (!size || !text(size.label)) {
                throw new Error(`Falta el tamaño del menú ${productInfo.name}.`);
            }

            const unitPrice = number(size.price);
            const dailyMenu = {
                size: {
                    id: text(size.id),
                    label: text(size.label),
                    price: unitPrice,
                    pricingMode: text(size.pricingMode, "fixed"),
                },
                soup: option(menu.soup),
                secos: Array.isArray(menu.secos)
                    ? menu.secos.map(option).filter(Boolean)
                    : [],
                principle: option(menu.principle),
                protein: option(menu.protein),
                drink: option(menu.drink),
                dessert: option(menu.dessert),
                quantity,
                notes: text(menu.notes ?? item.notes),
            };

            return {
                product: { ...productInfo, productType: "daily_menu" as const },
                quantity,
                dailyMenu,
                unitPrice,
                total: unitPrice * quantity,
            };
        }

        const variant = item.variant as Row | undefined;
        const extras = Array.isArray(item.extras) ? item.extras as Row[] : [];
        const extraTotal = extras.reduce((sum, extra) => sum + number(extra.price), 0);
        const unitPrice = number(variant?.price, number(product.price)) + extraTotal;

        return {
            product: {
                ...productInfo,
                productType: text(product.productType, "normal"),
                price: number(product.price),
            },
            variant: variant ? {
                id: text(variant.id),
                label: text(variant.label),
                price: number(variant.price),
            } : null,
            quantity,
            ingredients: [],
            extras: extras.map((extra) => ({
                id: text(extra.id),
                name: text(extra.name),
                price: number(extra.price),
            })),
            notes: text(item.notes),
            unitPrice,
            total: unitPrice * quantity,
        };
    });
}

export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ orderId: string }> }
) {
    try {
        const { orderId } = await params;
        if (!isUuid(orderId)) {
            return NextResponse.json({ error: "Identificador de pedido inválido." }, { status: 400 });
        }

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
            return NextResponse.json({ error: "No tienes permisos para confirmar pedidos." }, { status: 403 });
        }

        const { data: order, error: orderError } = await supabaseAdmin
            .from("orders")
            .select("id, restaurant_id, order_number, status, source, customer_name, customer_phone, neighborhood, delivery_method, address, payment_method, cash_change, observations, items, subtotal, total, created_at")
            .eq("id", orderId)
            .eq("restaurant_id", profile.restaurant_id)
            .eq("source", "whatsapp")
            .maybeSingle();

        if (orderError) throw orderError;
        if (!order) {
            return NextResponse.json({ error: "Pedido no encontrado en este restaurante." }, { status: 404 });
        }
        if (order.status !== "pending" && order.status !== "confirmed") {
            return NextResponse.json({ error: "El pedido ya no está pendiente." }, { status: 409 });
        }

        const { data: restaurant, error: restaurantError } = await supabaseAdmin
            .from("restaurants")
            .select("name")
            .eq("id", profile.restaurant_id)
            .single();

        if (restaurantError) throw restaurantError;

        const items = buildItems(order.items as unknown[]);
        const observations = text(order.observations);
        const isDelivery = order.delivery_method === "Domicilio";
        const common = {
            channel: "whatsapp" as const,
            delivery_method: text(order.delivery_method) === "Domicilio"
                ? "Domicilio" as const
                : "Recoger" as const,
            restaurant_name: text(restaurant.name),
            order_number: order.order_number,
            order_created_at: order.created_at,
            customer_name: text(order.customer_name),
            delivery_phone: text(order.customer_phone),
            delivery_neighborhood: text(order.neighborhood),
            delivery_address: isDelivery ? text(order.address) : null,
            items,
            notes: observations,
        };

        const cashierPayload = {
            ...common,
            ticket_type: "CASHIER_CONTROL",
            title: "CONTROL DE CAJA",
            copy_label: "PEDIDO WHATSAPP",
            subtotal: number(order.subtotal),
            total: number(order.total),
            ...(isDelivery ? {
                delivery_details: {
                    address: text(order.address),
                    product_value: number(order.subtotal),
                },
            } : {}),
            warning: `Pago: ${text(order.payment_method)}${text(order.cash_change) ? ` | Cambio: ${text(order.cash_change)}` : ""}`,
        };

        const kitchenPayload = {
            ...common,
            ticket_type: "KITCHEN_ORDER",
            title: "COMANDA DE COCINA",
        };

        const { data: result, error: enqueueError } = await supabaseAdmin.rpc(
            "confirm_whatsapp_order_and_enqueue",
            {
                p_order_id: orderId,
                p_restaurant_id: profile.restaurant_id,
                p_cashier_payload: cashierPayload,
                p_kitchen_payload: kitchenPayload,
            }
        );

        if (enqueueError) throw enqueueError;

        return NextResponse.json({
            success: true,
            status: result,
            message: result === "already_confirmed"
                ? "El pedido ya estaba confirmado."
                : "Pedido confirmado y trabajos enviados a la cola de impresión.",
        });
    } catch (error) {
        console.error("Confirmación de pedido WhatsApp:", error);
        return NextResponse.json(
            { error: error instanceof Error ? error.message : "No se pudo confirmar el pedido." },
            { status: 500 }
        );
    }
}
