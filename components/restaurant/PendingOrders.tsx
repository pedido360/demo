"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, Search } from "lucide-react";

import OrdersConsolidated from "./OrdersConsolidated";

import {
    archiveOrder,
    getConfirmedOrders,
    getPendingOrders,
} from "@/lib/repositories/order.repository";

interface OrderItem {
    product?: {
        name?: string;
        price?: number;
    };
    variant?: {
        label?: string;
        price?: number;
    };
    quantity?: number;
    ingredients?: {
        name?: string;
    }[];
    extras?: {
        name?: string;
        price?: number;
    }[];
    notes?: string;
}

interface WhatsAppPrintJob {
    id: string;
    order_id: string;
    destination: "cashier" | "kitchen";
    status: "queued" | "processing" | "submitted" | "printed" | "failed" | "cancelled";
    attempt_count: number;
    last_error: string | null;
}

interface WhatsAppPrintReprintHistory {
    id: string;
    job_id: string;
    requested_at: string;
    previous_status: string;
    attempt_count_at_request: number;
    requested_by: string;
}

export interface PendingOrder {
    id: string;
    order_number?: number | null;
    customer_name: string;
    customer_phone: string | null;
    neighborhood: string | null;
    delivery_method: string;
    address: string | null;
    payment_method: string;
    cash_change: string | null;
    observations: string | null;
    items: OrderItem[];
    subtotal: number;
    delivery_fee: number;
    total: number;
    created_at: string;
}

interface PendingOrdersProps {
    restaurantId: string;
    restaurantName: string;
    showConsolidated?: boolean;
    onConfirmedOrdersChange?: (orders: PendingOrder[]) => void;
}

function formatCurrency(value: number) {
    return new Intl.NumberFormat("es-CO", {
        style: "currency",
        currency: "COP",
        maximumFractionDigits: 0,
    }).format(value);
}

function formatTime(value: string) {
    return new Intl.DateTimeFormat("es-CO", {
        hour: "2-digit",
        minute: "2-digit",
    }).format(new Date(value));
}

function getItemSummary(items: OrderItem[]) {
    return items
        .map((item) => {
            const quantity = item.quantity ?? 1;
            const name = item.product?.name ?? "Producto";
            return `${name} ×${quantity}`;
        })
        .join(" · ");
}

function matchesSearch(order: PendingOrder, value: string) {
    if (!value) return true;

    const normalized = value
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim();

    const searchable = [
        String(order.order_number ?? ""),
        order.customer_name,
        order.customer_phone ?? "",
        order.neighborhood ?? "",
        order.address ?? "",
        order.observations ?? "",
        order.payment_method,
        ...order.items.map((item) => item.product?.name ?? ""),
    ]
        .join(" ")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();

    return searchable.includes(normalized);
}

export default function PendingOrders({
    restaurantId,
    restaurantName,
    showConsolidated = true,
    onConfirmedOrdersChange,
}: PendingOrdersProps) {
    const [orders, setOrders] = useState<PendingOrder[]>([]);
    const [confirmedOrders, setConfirmedOrders] =
        useState<PendingOrder[]>([]);
    const [confirmedOpen, setConfirmedOpen] = useState(false);
    const [whatsappPrintJobs, setWhatsappPrintJobs] = useState<WhatsAppPrintJob[]>([]);
    const [whatsappReprintHistory, setWhatsappReprintHistory] = useState<WhatsAppPrintReprintHistory[]>([]);
    const [reprintingJobId, setReprintingJobId] = useState<string | null>(null);
    const [search, setSearch] = useState("");
    const [expandedOrderId, setExpandedOrderId] = useState<string | null>(
        null
    );
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [confirmingOrderId, setConfirmingOrderId] = useState<string | null>(
        null
    );
    const [archivingOrderId, setArchivingOrderId] = useState<string | null>(
        null
    );
    const [errorMessage, setErrorMessage] = useState("");
    const [successMessage, setSuccessMessage] = useState("");
    const loadingOrdersRef = useRef(false);

    const loadOrders = useCallback(
        async (showRefreshState = false, silent = false) => {
            if (loadingOrdersRef.current) return;

            loadingOrdersRef.current = true;

            if (showRefreshState) {
                setRefreshing(true);
            } else if (!silent) {
                setLoading(true);
            }

            if (!silent) setErrorMessage("");

            try {
                const [pendingData, confirmedData] = await Promise.all([
                    getPendingOrders(restaurantId),
                    getConfirmedOrders(restaurantId),
                ]);

                const printResponse = await fetch("/api/restaurant/orders/print-jobs");
                if (printResponse.ok) {
                    const printResult = await printResponse.json();
                    if (printResult.success && Array.isArray(printResult.jobs)) {
                        setWhatsappPrintJobs(printResult.jobs as WhatsAppPrintJob[]);
                        setWhatsappReprintHistory(
                            Array.isArray(printResult.history)
                                ? printResult.history as WhatsAppPrintReprintHistory[]
                                : []
                        );
                    }
                }

                setOrders(pendingData as PendingOrder[]);
                setConfirmedOrders(confirmedData as PendingOrder[]);
                onConfirmedOrdersChange?.(confirmedData as PendingOrder[]);
            } catch (error) {
                console.error(error);
                if (!silent) {
                    setErrorMessage(
                        "No fue posible cargar los pedidos pendientes."
                    );
                }
            } finally {
                loadingOrdersRef.current = false;
                setLoading(false);
                setRefreshing(false);
            }
        },
        [restaurantId, onConfirmedOrdersChange]
    );

    useEffect(() => {
        const initialLoad = window.setTimeout(() => {
            void loadOrders();
        }, 0);

        const interval = window.setInterval(() => {
            if (document.visibilityState === "visible") {
                void loadOrders(false, true);
            }
        }, 15000);

        return () => {
            window.clearTimeout(initialLoad);
            window.clearInterval(interval);
        };
    }, [loadOrders]);

    async function handleConfirmAndPrint(order: PendingOrder) {
        if (confirmingOrderId) return;

        setConfirmingOrderId(order.id);
        setErrorMessage("");
        setSuccessMessage("");

        try {
            const response = await fetch(
                `/api/restaurant/orders/${order.id}/confirm-and-queue`,
                { method: "POST" }
            );
            const result = await response.json();

            if (!response.ok || !result.success) {
                throw new Error(
                    result.error || "No fue posible enviar el pedido a impresión."
                );
            }

            setOrders((current) =>
                current.filter((item) => item.id !== order.id)
            );
            setExpandedOrderId(null);
            setSuccessMessage(
                "Pedido confirmado y enviado a la cola de impresión de la PC principal."
            );
            void loadOrders(true);
        } catch (error) {
            console.error("Error al confirmar pedido WhatsApp:", error);
            setErrorMessage(
                error instanceof Error
                    ? error.message
                    : "No fue posible confirmar y enviar el pedido a impresión."
            );
        } finally {
            setConfirmingOrderId(null);
        }
    }

    async function handleArchiveOrder(order: PendingOrder) {
        if (confirmingOrderId || archivingOrderId) return;

        const confirmed = window.confirm(
            `¿Archivar el pedido de ${order.customer_name}? El pedido se conservará en el historial y dejará de aparecer en Pendientes.`
        );

        if (!confirmed) return;

        setArchivingOrderId(order.id);
        setErrorMessage("");

        try {
            await archiveOrder(order.id, restaurantId);
            setOrders((current) =>
                current.filter((item) => item.id !== order.id)
            );
            setExpandedOrderId(null);
        } catch (error) {
            console.error(error);
            setErrorMessage(
                "No fue posible archivar el pedido. Intenta actualizar la lista."
            );
        } finally {
            setArchivingOrderId(null);
        }
    }

    async function handleRequestReprint(order: PendingOrder, job: WhatsAppPrintJob) {
        if (reprintingJobId) return;

        const destination = job.destination === "cashier" ? "CAJA" : "COCINA";
        const confirmed = window.confirm(
            `¿Solicitar reimpresión de ${destination}?\\n\\nEsta acción generará una nueva copia del ticket seleccionado. Úsala únicamente si no encontraste el ticket físico.`
        );

        if (!confirmed) return;

        setReprintingJobId(job.id);
        setErrorMessage("");
        setSuccessMessage("");

        try {
            const response = await fetch(
                `/api/restaurant/orders/${order.id}/print-jobs/${job.id}/reprint`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ idempotencyKey: crypto.randomUUID() }),
                }
            );
            const result = await response.json();

            if (!response.ok || !result.success) {
                throw new Error(result.error || "No fue posible solicitar la reimpresión.");
            }

            setSuccessMessage(`Reimpresión de ${destination.toLowerCase()} enviada a la cola.`);
            await loadOrders(false, true);
        } catch (error) {
            setErrorMessage(
                error instanceof Error ? error.message : "No fue posible solicitar la reimpresión."
            );
        } finally {
            setReprintingJobId(null);
        }
    }

    function printStatusLabel(status: WhatsAppPrintJob["status"]) {
        const labels: Record<WhatsAppPrintJob["status"], string> = {
            queued: "En cola",
            processing: "Imprimiendo",
            submitted: "Enviado al sistema de impresión",
            printed: "Impresión reportada",
            failed: "Impresión fallida",
            cancelled: "Cancelado",
        };
        return labels[status];
    }

    const filteredOrders = useMemo(
        () => orders.filter((order) => matchesSearch(order, search)),
        [orders, search]
    );

    const filteredConfirmedOrders = useMemo(
        () =>
            confirmedOrders.filter((order) =>
                matchesSearch(order, search)
            ),
        [confirmedOrders, search]
    );

    return (
        <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-amber-200 bg-white shadow-sm">
            <div className="border-b border-amber-600 bg-amber-600 px-5 py-5">
                <h2 className="text-2xl font-extrabold tracking-wide text-white">
                    🛎️ MÓDULO PEDIDOS
                </h2>
                <p className="mt-1 text-sm text-amber-50">
                    Pedidos pendientes de confirmar con WhatsApp.
                </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 border-b border-gray-200 bg-white px-5 py-4">
                <button
                    type="button"
                    onClick={() => void loadOrders(true)}
                    disabled={loading || refreshing}
                    className="inline-flex items-center gap-2 rounded-xl border border-amber-300 bg-white px-4 py-2 text-sm font-semibold text-amber-800 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-60"
                >
                    <RefreshCw
                        size={16}
                        className={refreshing ? "animate-spin" : ""}
                    />
                    Actualizar
                </button>

                <span className="rounded-full bg-amber-600 px-3 py-1 text-sm font-bold text-white">
                    Pendientes: {orders.length}
                </span>

                <div className="relative min-w-[220px] flex-1">
                    <Search
                        size={18}
                        className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
                    />
                    <input
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder="Buscar cliente, dirección o producto..."
                        className="w-full rounded-xl border border-gray-200 bg-white py-2.5 pl-10 pr-4 text-sm outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
                    />
                </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-5">
                {errorMessage && (
                    <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                        {errorMessage}
                    </div>
                )}
                {successMessage && (
                    <div className="mb-4 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700">
                        {successMessage}
                    </div>
                )}

                <div className="grid gap-5 lg:grid-cols-2">
                    <div>
                        <div className="mb-3 flex items-center justify-between">
                            <h3 className="text-lg font-bold text-amber-800">
                                Pendientes
                            </h3>
                            <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-800">
                                {filteredOrders.length}
                            </span>
                        </div>

                        {loading ? (
                            <div className="rounded-xl border border-dashed border-gray-300 p-8 text-center text-sm text-gray-500">
                                Cargando pedidos...
                            </div>
                ) : filteredOrders.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-gray-300 bg-gray-50 p-8 text-center">
                        <p className="font-semibold text-gray-700">
                            {search
                                ? "No se encontraron pedidos."
                                : "No hay pedidos pendientes."}
                        </p>

                        {!search && (
                            <p className="mt-1 text-sm text-gray-500">
                                Los nuevos pedidos aparecerán aquí.
                            </p>
                        )}
                    </div>
                ) : (
                    <div className="space-y-3">
                        {filteredOrders.map((order) => {
                            const expanded =
                                expandedOrderId === order.id;

                            return (
                                <article
                                    key={order.id}
                                    className="overflow-hidden rounded-xl border border-gray-200 bg-white"
                                >
                                    <button
                                        type="button"
                                        onClick={() =>
                                            setExpandedOrderId(
                                                expanded
                                                    ? null
                                                    : order.id
                                            )
                                        }
                                        className="w-full px-4 py-4 text-left hover:bg-gray-50"
                                    >
                                        <div className="flex flex-wrap items-start justify-between gap-3">
                                            <div className="min-w-0">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span className="text-sm font-bold text-amber-700">
                                                        🟠 {formatTime(order.created_at)}
                                                    </span>

                                                    <span className="font-bold text-gray-900">
                                                        {order.customer_name}
                                                    </span>
                                                </div>

                                                <p className="mt-1 truncate text-sm text-gray-600">
                                                    {getItemSummary(order.items)}
                                                </p>

                                                <p className="mt-1 text-xs text-gray-500">
                                                    📍 {order.delivery_method}
                                                    {" · "}
                                                    💳 {order.payment_method}
                                                </p>
                                            </div>

                                            <div className="text-right">
                                                <p className="font-bold text-gray-900">
                                                    {formatCurrency(order.total)}
                                                </p>

                                                <span className="mt-2 inline-flex rounded-lg bg-[#FF6900] px-3 py-2 text-xs font-bold text-white shadow-sm">
                                                    {expanded
                                                        ? "OCULTAR DETALLE"
                                                        : "VER DETALLE PRODUCTOS"}
                                                </span>
                                            </div>
                                        </div>
                                    </button>

                                    {expanded && (
                                        <div className="border-t border-gray-200 bg-gray-50 px-4 py-5">
                                            <div className="grid gap-4 md:grid-cols-2">
                                                <div>
                                                    <h3 className="text-sm font-bold text-gray-800">
                                                        Datos del cliente
                                                    </h3>

                                                    <div className="mt-2 space-y-1 text-sm text-gray-600">
                                                        <p>
                                                            👤{" "}
                                                            {order.customer_name}
                                                        </p>

                                                        <p>
                                                            📱 Teléfono:{" "}
                                                            {order.customer_phone || "Sin teléfono"}
                                                        </p>

                                                        {order.delivery_method === "Domicilio" && (
                                                            <>
                                                                <p>
                                                                    📍 Dirección:{" "}
                                                                    {order.address || "Sin dirección"}
                                                                </p>
                                                                <p>
                                                                    🏘️ Barrio:{" "}
                                                                    {order.neighborhood || "Sin barrio"}
                                                                </p>
                                                            </>
                                                        )}

                                                        <p>
                                                            💳{" "}
                                                            {order.payment_method}
                                                        </p>

                                                        {order.cash_change && (
                                                            <p>
                                                                💵 Cambio para:{" "}
                                                                {
                                                                    order.cash_change
                                                                }
                                                            </p>
                                                        )}
                                                    </div>
                                                </div>

                                                <div>
                                                    <h3 className="text-sm font-bold text-gray-800">
                                                        Pedido
                                                    </h3>

                                                    <div className="mt-2 space-y-3">
                                                        {order.items.map(
                                                            (item, index) => (
                                                                <div
                                                                    key={`${order.id}-${index}`}
                                                                    className="rounded-lg border border-gray-200 bg-white p-3"
                                                                >
                                                                    <p className="font-semibold text-gray-900">
                                                                        {item.quantity ??
                                                                            1}{" "}
                                                                        ×{" "}
                                                                        {item.product
                                                                            ?.name ??
                                                                            "Producto"}
                                                                    </p>

                                                                    {item.variant?.label && (
                                                                        <p className="text-sm text-gray-600">
                                                                            Variante:{" "}
                                                                            {
                                                                                item
                                                                                    .variant
                                                                                    .label
                                                                            }
                                                                        </p>
                                                                    )}

                                                                    {item.extras &&
                                                                        item.extras.length >
                                                                            0 && (
                                                                            <p className="text-sm text-gray-600">
                                                                                Extras:{" "}
                                                                                {item.extras
                                                                                    .map(
                                                                                        (
                                                                                            extra
                                                                                        ) =>
                                                                                            extra.name
                                                                                    )
                                                                                    .join(
                                                                                        ", "
                                                                                    )}
                                                                            </p>
                                                                        )}

                                                                    {item.ingredients &&
                                                                        item.ingredients.length >
                                                                            0 && (
                                                                            <p className="text-sm text-gray-600">
                                                                                Ingredientes:{" "}
                                                                                {item.ingredients
                                                                                    .map(
                                                                                        (
                                                                                            ingredient
                                                                                        ) =>
                                                                                            ingredient.name
                                                                                    )
                                                                                    .join(
                                                                                        ", "
                                                                                    )}
                                                                            </p>
                                                                        )}

                                                                    {item.notes && (
                                                                        <p className="mt-1 text-sm text-gray-600">
                                                                            📝{" "}
                                                                            {
                                                                                item.notes
                                                                            }
                                                                        </p>
                                                                    )}
                                                                </div>
                                                            )
                                                        )}
                                                    </div>
                                                </div>
                                            </div>

                                            {order.observations && (
                                                <div className="mt-4 rounded-lg border border-blue-200 bg-blue-50 p-3">
                                                    <p className="text-xs font-bold uppercase tracking-wide text-blue-700">
                                                        Observaciones
                                                    </p>

                                                    <p className="mt-1 text-sm text-blue-900">
                                                        {order.observations}
                                                    </p>
                                                </div>
                                            )}

                                            <div className="mt-4 flex flex-wrap items-end justify-between gap-4 border-t border-gray-200 pt-4">
                                                <div className="space-y-1 text-sm text-gray-600">
                                                    <p>
                                                        Subtotal:{" "}
                                                        <span className="font-semibold text-gray-900">
                                                            {formatCurrency(
                                                                order.subtotal
                                                            )}
                                                        </span>
                                                    </p>

                                                    {order.delivery_fee > 0 && (
                                                        <p>
                                                            Domicilio:{" "}
                                                            <span className="font-semibold text-gray-900">
                                                                {formatCurrency(
                                                                    order.delivery_fee
                                                                )}
                                                            </span>
                                                        </p>
                                                    )}

                                                    <p className="text-lg font-bold text-gray-900">
                                                        Total:{" "}
                                                        {formatCurrency(
                                                            order.total
                                                        )}
                                                    </p>
                                                </div>

                                                <div className="flex flex-wrap gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            void handleArchiveOrder(order)
                                                        }
                                                        disabled={
                                                            confirmingOrderId !== null ||
                                                            archivingOrderId !== null
                                                        }
                                                        className="rounded-xl border border-red-300 bg-white px-4 py-3 font-bold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-60"
                                                    >
                                                        {archivingOrderId === order.id
                                                            ? "Archivando..."
                                                            : "Archivar pedido"}
                                                    </button>

                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            void handleConfirmAndPrint(
                                                                order
                                                            )
                                                        }
                                                        disabled={
                                                            confirmingOrderId !== null ||
                                                            archivingOrderId !== null
                                                        }
                                                        className="rounded-xl bg-green-600 px-5 py-3 font-bold text-white hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-60"
                                                    >
                                                        {confirmingOrderId === order.id
                                                            ? "Enviando a impresión..."
                                                            : "✓ Confirmar y enviar a impresión"}
                                                    </button>
                                                </div>
                                            </div>

                                            <div className="print-only" data-order-print-id={order.id}>
                                                <div className="order-print">
                                                    <div className="print-center print-title">
                                                        PEDIDOS360
                                                    </div>

                                                    <div className="print-center print-restaurant-name">
                                                        {restaurantName}
                                                    </div>

                                                    <div className="print-center print-subtitle">
                                                        COMANDA
                                                    </div>

                                                    <div className="print-divider" />

                                                    <div className="print-row">
                                                        <span>Fecha:</span>
                                                        <span>
                                                            {new Date(
                                                                order.created_at
                                                            ).toLocaleDateString(
                                                                "es-CO"
                                                            )}
                                                        </span>
                                                    </div>

                                                    <div className="print-row">
                                                        <span>Hora:</span>
                                                        <span>
                                                            {formatTime(
                                                                order.created_at
                                                            )}
                                                        </span>
                                                    </div>

                                                    {order.order_number ? (
                                                        <div className="print-row">
                                                            <span>Pedido:</span>
                                                            <span>
                                                                #{order.order_number}
                                                            </span>
                                                        </div>
                                                    ) : null}

                                                    <div className="print-divider" />

                                                    <div className="print-section-title">
                                                        DETALLE DEL PEDIDO
                                                    </div>

                                                    {order.items.map(
                                                        (item, index) => (
                                                            <div
                                                                key={`${order.id}-print-${index}`}
                                                                className="print-item"
                                                            >
                                                                <div className="print-item-main">
                                                                    <strong>
                                                                        {item.quantity} x{" "}
                                                                        {item.product?.name ??
                                                                            "Producto"}
                                                                    </strong>
                                                                </div>

                                                                {item.variant?.label ? (
                                                                    <div>
                                                                        Variante:{" "}
                                                                        {
                                                                            item.variant
                                                                                .label
                                                                        }
                                                                    </div>
                                                                ) : null}

                                                                {item.extras?.length ? (
                                                                    <div>
                                                                        Extras:{" "}
                                                                        {item.extras
                                                                            .map(
                                                                                (
                                                                                    extra
                                                                                ) =>
                                                                                    extra.name
                                                                            )
                                                                            .join(
                                                                                ", "
                                                                            )}
                                                                    </div>
                                                                ) : null}

                                                                {item.ingredients?.length ? (
                                                                    <div>
                                                                        Ingredientes:{" "}
                                                                        {item.ingredients
                                                                            .map(
                                                                                (
                                                                                    ingredient
                                                                                ) =>
                                                                                    ingredient.name
                                                                            )
                                                                            .join(
                                                                                ", "
                                                                            )}
                                                                    </div>
                                                                ) : null}

                                                                {item.notes ? (
                                                                    <div>
                                                                        Nota:{" "}
                                                                        {
                                                                            item.notes
                                                                        }
                                                                    </div>
                                                                ) : null}
                                                            </div>
                                                        )
                                                    )}

                                                    {order.observations ? (
                                                        <>
                                                            <div className="print-divider" />

                                                            <div className="print-section-title">
                                                                OBSERVACIONES
                                                            </div>

                                                            <div>
                                                                {
                                                                    order.observations
                                                                }
                                                            </div>
                                                        </>
                                                    ) : null}

                                                    <div className="print-divider" />

                                                    <div className="print-row">
                                                        <span>Subtotal:</span>
                                                        <strong>
                                                            {formatCurrency(
                                                                order.subtotal
                                                            )}
                                                        </strong>
                                                    </div>

                                                    {Number(
                                                        order.delivery_fee
                                                    ) > 0 ? (
                                                        <div className="print-row">
                                                            <span>
                                                                Domicilio:
                                                            </span>
                                                            <strong>
                                                                {formatCurrency(
                                                                    order.delivery_fee
                                                                )}
                                                            </strong>
                                                        </div>
                                                    ) : null}

                                                    <div className="print-row print-total">
                                                        <span>TOTAL:</span>
                                                        <strong>
                                                            {formatCurrency(
                                                                order.total
                                                            )}
                                                        </strong>
                                                    </div>

                                                    <div className="print-divider" />

                                                    <div className="print-section-title">
                                                        DATOS DEL CLIENTE
                                                    </div>

                                                    <div className="print-customer-name">
                                                        Nombre:{" "}
                                                        {order.customer_name ||
                                                            "Sin nombre"}
                                                    </div>

                                                    <div>
                                                        Teléfono:{" "}
                                                        {order.customer_phone || "Sin teléfono"}
                                                    </div>

                                                    <div>
                                                        Entrega:{" "}
                                                        {order.delivery_method}
                                                    </div>

                                                    {order.delivery_method ===
                                                        "Domicilio" &&
                                                    order.address ? (
                                                        <>
                                                            <div>
                                                                Dirección:{" "}
                                                                {order.address}
                                                            </div>
                                                            <div>
                                                                Barrio:{" "}
                                                                {order.neighborhood || "Sin barrio"}
                                                            </div>
                                                        </>
                                                    ) : null}

                                                    <div>
                                                        Pago:{" "}
                                                        {order.payment_method}
                                                    </div>

                                                    {order.cash_change ? (
                                                        <div>
                                                            Cambio:{" "}
                                                            {
                                                                order.cash_change
                                                            }
                                                        </div>
                                                    ) : null}

                                                    {order.delivery_method ===
                                                    "Domicilio" ? (
                                                        <div className="print-manual-totals">
                                                            <div className="print-manual-box">
                                                                VALOR DOMICILIO:
                                                                <div className="print-manual-line" />
                                                            </div>
                                                            <div className="print-manual-box">
                                                                TOTAL:
                                                                <div className="print-manual-line" />
                                                            </div>
                                                        </div>
                                                    ) : null}

                                                    <div className="print-divider" />

                                                    <div className="print-center print-footer">
                                                        PEDIDOS360
                                                    </div>
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                </article>
                            );
                        })}
                    </div>
                )}
                    </div>

                    <div>
                        <button
                            type="button"
                            onClick={() =>
                                setConfirmedOpen((open) => !open)
                            }
                            className="mb-3 flex w-full items-center justify-between rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-left hover:bg-green-100"
                        >
                            <span className="flex items-center gap-2">
                                <span className="text-lg font-bold text-green-800">
                                    Confirmados
                                </span>
                                <span className="rounded-full bg-green-100 px-3 py-1 text-xs font-bold text-green-800">
                                    {filteredConfirmedOrders.length}
                                </span>
                            </span>

                            <span
                                className={`text-green-700 transition-transform ${
                                    confirmedOpen ? "rotate-180" : ""
                                }`}
                            >
                                ▼
                            </span>
                        </button>

                        {confirmedOpen && (
                            <>
                                {filteredConfirmedOrders.length === 0 ? (
                            <div className="rounded-xl border border-dashed border-gray-300 bg-gray-50 p-8 text-center">
                                <p className="font-semibold text-gray-700">
                                    {search
                                        ? "No se encontraron pedidos."
                                        : "No hay pedidos confirmados."}
                                </p>
                            </div>
                        ) : (
                            <div className="space-y-3">
                                {filteredConfirmedOrders.map((order) => (
                                    <article
                                        key={order.id}
                                        className="overflow-hidden rounded-xl border border-green-200 bg-green-50"
                                    >
                                        <div className="px-4 py-4">
                                            <div className="flex flex-wrap items-start justify-between gap-3">
                                                <div className="min-w-0">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <span className="text-sm font-bold text-green-700">
                                                            🟢 {formatTime(order.created_at)}
                                                        </span>
                                                        <span className="font-bold text-gray-900">
                                                            {order.customer_name}
                                                        </span>
                                                    </div>

                                                    <p className="mt-1 truncate text-sm text-gray-600">
                                                        {getItemSummary(order.items)}
                                                    </p>

                                                    <p className="mt-1 text-xs text-gray-500">
                                                        📍 {order.delivery_method}
                                                        {" · "}
                                                        💳 {order.payment_method}
                                                    </p>
                                                </div>

                                                <div className="text-right">
                                                    <p className="font-bold text-gray-900">
                                                        {formatCurrency(order.total)}
                                                    </p>
                                                    <p className="mt-1 text-xs font-semibold text-green-700">
                                                        ✓ Confirmado
                                                    </p>
                                                </div>
                                            </div>

                                            <div className="mt-4 grid gap-3 border-t border-green-200 pt-3 sm:grid-cols-2">
                                                {(["cashier", "kitchen"] as const).map((destination) => {
                                                    const job = whatsappPrintJobs.find(
                                                        (item) => item.order_id === order.id && item.destination === destination
                                                    );
                                                    const label = destination === "cashier" ? "Caja" : "Cocina";

                                                    return (
                                                        <div key={destination} className="rounded-lg border border-gray-200 bg-white p-3">
                                                            <p className="text-sm font-semibold text-gray-800">
                                                                Ticket de {label}
                                                            </p>
                                                            <p className={`mt-1 text-xs font-medium ${
                                                                job?.status === "failed" ? "text-red-700" :
                                                                job?.status === "printed" ? "text-green-700" :
                                                                job ? "text-blue-700" : "text-gray-500"
                                                            }`}>
                                                                {job ? printStatusLabel(job.status) : "Estado no disponible"}
                                                            </p>
                                                            {job && (
                                                                <p className="mt-1 text-xs text-gray-600">
                                                                    Intentos de impresión: {job.attempt_count}
                                                                </p>
                                                            )}
                                                            {job?.last_error && (
                                                                <p className="mt-1 break-words text-xs text-red-700">
                                                                    {job.last_error}
                                                                </p>
                                                            )}
                                                            {job && whatsappReprintHistory.some((item) => item.job_id === job.id) && (
                                                                <div className="mt-3 border-t border-gray-100 pt-2">
                                                                    <p className="text-xs font-bold text-gray-700">
                                                                        Historial de reimpresiones
                                                                    </p>
                                                                    <ul className="mt-2 space-y-2">
                                                                        {whatsappReprintHistory
                                                                            .filter((item) => item.job_id === job.id)
                                                                            .map((item) => (
                                                                                <li key={item.id} className="rounded-md bg-gray-50 p-2 text-xs text-gray-600">
                                                                                    <p className="font-semibold text-gray-800">
                                                                                        {item.requested_by}
                                                                                    </p>
                                                                                    <p>
                                                                                        {new Date(item.requested_at).toLocaleString("es-CO")}
                                                                                    </p>
                                                                                    <p>
                                                                                        Estado anterior: {printStatusLabel(item.previous_status as WhatsAppPrintJob["status"])}
                                                                                    </p>
                                                                                    <p>
                                                                                        Intentos acumulados: {item.attempt_count_at_request}
                                                                                    </p>
                                                                                </li>
                                                                            ))}
                                                                    </ul>
                                                                </div>
                                                            )}
                                                            {job && (job.status === "failed" || job.status === "printed") && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => void handleRequestReprint(order, job)}
                                                                    disabled={reprintingJobId !== null}
                                                                    className="mt-3 rounded-lg bg-amber-600 px-3 py-2 text-xs font-bold text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50"
                                                                >
                                                                    {reprintingJobId === job.id ? "Solicitando..." : "No salió la impresión"}
                                                                </button>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    </article>
                                ))}
                            </div>
                                )}
                            </>
                        )}
                    </div>
                </div>

                {showConsolidated && (
                    <OrdersConsolidated orders={confirmedOrders} />
                )}
            </div>
        </section>
    );
}
