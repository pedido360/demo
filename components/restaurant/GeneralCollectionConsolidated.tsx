"use client";

import { useState } from "react";
import type { PendingOrder } from "@/components/restaurant/PendingOrders";

interface Props {
    orders: PendingOrder[];
    waiterSalesReport: any;
}

const money = (value: number) =>
    new Intl.NumberFormat("es-CO", {
        style: "currency",
        currency: "COP",
        maximumFractionDigits: 0,
    }).format(value);

export default function GeneralCollectionConsolidated({
    orders,
    waiterSalesReport,
}: Props) {
    const [visible, setVisible] = useState(false);

    const openedAt = waiterSalesReport?.journey?.opened_at;
    const journeyStart = openedAt ? new Date(openedAt).getTime() : null;

    const journeyOrders = orders.filter((order) => {
        if (journeyStart === null || !Number.isFinite(journeyStart)) {
            return false;
        }

        const createdAt = new Date(order.created_at).getTime();
        return Number.isFinite(createdAt) && createdAt >= journeyStart;
    });

    const pedidosCash = journeyOrders
        .filter((order) => order.payment_method === "Efectivo")
        .reduce((sum, order) => sum + Number(order.total || 0), 0);

    const pedidosTransfer = journeyOrders
        .filter((order) => order.payment_method === "Transferencia")
        .reduce((sum, order) => sum + Number(order.total || 0), 0);

    const meserosCash = Number(
        waiterSalesReport?.totals?.reportedCash ?? 0
    );

    const meserosTransfer = Number(
        waiterSalesReport?.totals?.reportedTransfer ?? 0
    );

    const totalCash = pedidosCash + meserosCash;
    const totalTransfer = pedidosTransfer + meserosTransfer;
    const grandTotal = totalCash + totalTransfer;

    return (
        <section className="mt-5 rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
            <button
                type="button"
                onClick={() => setVisible((current) => !current)}
                aria-expanded={visible}
                className="w-full rounded-lg border border-gray-300 bg-gray-50 px-4 py-3 text-sm font-bold tracking-wide text-gray-800 transition hover:bg-gray-100"
            >
                {visible ? "OCULTAR CONSOLIDADO GENERAL DE RECAUDO" : "CONSOLIDADO GENERAL DE RECAUDO"}
            </button>

            {visible && (
                <div className="mt-4 space-y-3">
                    <h3 className="text-center text-sm font-bold text-gray-700">
                        CONSOLIDADO DE LA JORNADA ACTUAL
                    </h3>

                    <p className="text-center text-xs text-gray-500">Pedidos: ventas confirmadas según el medio de pago declarado. Meseros: pagos reportados, sujetos a verificación.</p>

                    <div className="divide-y divide-gray-100 rounded-lg border border-gray-100 px-3">
                        <div className="flex items-center justify-between gap-3 py-3 text-sm">
                            <span className="text-gray-600">Pedidos — Efectivo</span>
                            <strong className="text-gray-900">{money(pedidosCash)}</strong>
                        </div>
                        <div className="flex items-center justify-between gap-3 py-3 text-sm">
                            <span className="text-gray-600">Pedidos — Transferencia</span>
                            <strong className="text-gray-900">{money(pedidosTransfer)}</strong>
                        </div>
                        <div className="flex items-center justify-between gap-3 py-3 text-sm">
                            <span className="text-gray-600">Meseros — Efectivo</span>
                            <strong className="text-gray-900">{money(meserosCash)}</strong>
                        </div>
                        <div className="flex items-center justify-between gap-3 py-3 text-sm">
                            <span className="text-gray-600">Meseros — Transferencia</span>
                            <strong className="text-gray-900">{money(meserosTransfer)}</strong>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="rounded-lg bg-gray-50 p-3">
                            <p className="text-xs text-gray-500">TOTAL EFECTIVO</p>
                            <p className="text-lg font-bold text-gray-900">{money(totalCash)}</p>
                        </div>
                        <div className="rounded-lg bg-gray-50 p-3">
                            <p className="text-xs text-gray-500">TOTAL TRANSFERENCIAS</p>
                            <p className="text-lg font-bold text-gray-900">{money(totalTransfer)}</p>
                        </div>
                    </div>

                    <div className="flex flex-nowrap items-center justify-between gap-2 rounded-lg border border-green-200 bg-green-50 px-3 py-4">
                        <span className="shrink-0 text-xs font-extrabold text-green-900 sm:text-sm">
                            TOTAL GENERAL VENDIDO $
                        </span>
                        <strong className="whitespace-nowrap text-sm font-extrabold text-green-900 sm:text-lg">
                            {money(grandTotal)}
                        </strong>
                    </div>

                    {!openedAt && (
                        <p className="text-center text-xs text-orange-700">
                            No hay una jornada abierta. Los valores se actualizarán al iniciar una.
                        </p>
                    )}
                </div>
            )}
        </section>
    );
}
