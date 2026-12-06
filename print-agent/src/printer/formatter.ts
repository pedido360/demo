import type {
  PrintJobPayload,
  PrintOrderItem,
  NormalProductItem,
  DailyMenuItem,
  PrintDestination,
} from "../types/print-job.js";

function money(value: number): string {
  return `$${value.toLocaleString("es-CO")}`;
}

function separator(): string {
  return "--------------------------------";
}

function formatDate(value?: string): string | null {
  if (!value) return null;

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  return new Intl.DateTimeFormat("es-CO", {
    timeZone: "America/Bogota",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

function formatNormalItem(
  item: NormalProductItem,
  destination: PrintDestination,
): string[] {
  const lines = [`${item.quantity} x ${item.product.name}`];

  if (item.variant) lines.push(`  Variante: ${item.variant.label}`);

  for (const extra of item.extras) {
    lines.push(`  Adicional: ${extra.name}`);
  }

  if (item.notes?.trim()) lines.push(`  NOTA: ${item.notes.trim()}`);

  if (destination === "cashier") {
    lines.push(`  Vr. unitario: ${money(item.unitPrice)}`);
    lines.push(`  Vr. total: ${money(item.total)}`);
  }

  return lines;
}

function formatDailyMenu(
  item: DailyMenuItem,
  destination: PrintDestination,
): string[] {
  const menu = item.dailyMenu;
  const lines = [
    `${item.quantity} x ${item.product.name}`,
    `  Tamaño: ${menu.size.label}`,
  ];

  if (menu.soup) lines.push(`  Sopa: ${menu.soup.name}`);
  for (const seco of menu.secos) lines.push(`  Seco: ${seco.name}`);
  if (menu.principle) lines.push(`  Principio: ${menu.principle.name}`);
  if (menu.protein) lines.push(`  Proteína: ${menu.protein.name}`);
  if (menu.drink) lines.push(`  Bebida: ${menu.drink.name}`);
  if (menu.dessert) lines.push(`  Postre: ${menu.dessert.name}`);
  if (menu.notes?.trim()) lines.push(`  NOTA: ${menu.notes.trim()}`);

  if (destination === "cashier") {
    lines.push(`  Vr. unitario: ${money(item.unitPrice)}`);
    lines.push(`  Vr. total: ${money(item.total)}`);
  }

  return lines;
}

function formatItem(
  item: PrintOrderItem,
  destination: PrintDestination,
): string[] {
  return "dailyMenu" in item
    ? formatDailyMenu(item, destination)
    : formatNormalItem(item, destination);
}

function formatWhatsAppTicket(
  payload: PrintJobPayload,
  destination: PrintDestination,
): string {
  const isKitchen = destination === "kitchen";
  const isDelivery = payload.delivery_method === "Domicilio";
  const lines: string[] = [];

  lines.push("");
  lines.push("[[P360_BIG_ON]]PEDIDOS360 ONLINE[[P360_BIG_OFF]]");
  if (payload.restaurant_name) lines.push(payload.restaurant_name);
  if (payload.order_number != null) lines.push(`ORDEN No. ${payload.order_number}`);

  const date = formatDate(payload.order_created_at);
  if (date) lines.push(`Fecha: ${date}`);

  lines.push(separator());

  if (isKitchen) {
    lines.push("COMANDA DE COCINA");
  } else {
    lines.push(isDelivery
      ? "[[P360_BIG_ON]]DOMICILIO[[P360_BIG_OFF]]"
      : "[[P360_BIG_ON]]RECOGEN[[P360_BIG_OFF]]");
    lines.push("PEDIDO ONLINE - CAJA");
  }

  if (payload.customer_name?.trim()) {
    lines.push(`CLIENTE: ${payload.customer_name.trim()}`);
  }

  if (payload.delivery_phone?.trim()) {
    lines.push(`Telefono: ${payload.delivery_phone.trim()}`);
  }

  if (isDelivery && payload.delivery_neighborhood?.trim()) {
    lines.push(`Barrio: ${payload.delivery_neighborhood.trim()}`);
  }

  if (!isKitchen && isDelivery && payload.delivery_details?.address.trim()) {
    lines.push(`Direccion: ${payload.delivery_details.address.trim()}`);
  }

  if (!isKitchen && payload.warning) {
    lines.push("");
    lines.push(`*** ${payload.warning} ***`);
  }

  lines.push(separator());

  for (const item of payload.items) {
    lines.push(...formatItem(item, destination));
    lines.push("");
  }

  lines.push(separator());

  if (!isKitchen) {
    if (isDelivery && payload.delivery_details) {
      lines.push(`VALOR PRODUCTOS: ${money(payload.delivery_details.product_value)}`);
    } else if (payload.total !== undefined) {
      lines.push(`VALOR TOTAL: ${money(payload.total)}`);
    } else if (payload.subtotal !== undefined) {
      lines.push(`VALOR TOTAL: ${money(payload.subtotal)}`);
    }
  }

  if (payload.notes?.trim()) {
    lines.push("");
    lines.push("OBSERVACIONES:");
    lines.push(payload.notes.trim());
  }

  if (!isKitchen && isDelivery && payload.delivery_details) {
    lines.push("");
    lines.push("--------- CORTAR AQUI ---------");
    lines.push("[[P360_BIG_ON]]COLILLA DOMICILIO[[P360_BIG_OFF]]");
    lines.push("[[P360_BIG_ON]]PEDIDOS360 ONLINE[[P360_BIG_OFF]]");
    lines.push("[[P360_BIG_ON]]DOMICILIO[[P360_BIG_OFF]]");
    if (payload.order_number != null) {
      lines.push(`ORDEN No. ${payload.order_number}`);
    }
    if (payload.customer_name?.trim()) {
      lines.push(`CLIENTE: ${payload.customer_name.trim()}`);
    }
    if (payload.delivery_details.address.trim()) {
      lines.push(`Direccion: ${payload.delivery_details.address.trim()}`);
    }
    if (payload.delivery_neighborhood?.trim()) {
      lines.push(`Barrio: ${payload.delivery_neighborhood.trim()}`);
    }
    lines.push(`Telefono: ${payload.delivery_phone?.trim() || "Sin telefono"}`);
    lines.push(separator());
    lines.push("PRODUCTOS");

    for (const item of payload.items) {
      lines.push(...formatItem(item, "cashier"));
      lines.push("");
    }

    lines.push(separator());
    lines.push(`VALOR PRODUCTOS: ${money(payload.delivery_details.product_value)}`);
    lines.push("");
    lines.push("[[P360_BIG_ON]]VALOR DOMICILIO[[P360_BIG_OFF]]");
    lines.push("$ __________________");
    lines.push("");
    lines.push("[[P360_BIG_ON]]VALOR TOTAL[[P360_BIG_OFF]]");
    lines.push("$ __________________");
    lines.push("");
    lines.push("--------- FIN COLILLA ---------");
  }

  lines.push("");
  lines.push(separator());
  if (!isKitchen) lines.push("Gracias por su pedido");
  lines.push("\n\n\n");

  return lines.join("\n");
}

export function formatTicket(
  payload: PrintJobPayload,
  destination: PrintDestination,
): string {
  if (payload.channel === "whatsapp") {
    return formatWhatsAppTicket(payload, destination);
  }

  const lines: string[] = [];
  const isKitchen = destination === "kitchen";
  const isIndependentDelivery =
    !isKitchen &&
    payload.order_type === "takeaway" &&
    payload.delivery_method === "delivery";

  lines.push("");
  lines.push("             PEDIDOS360");
  if (payload.restaurant_name) lines.push(payload.restaurant_name);
  if (payload.order_number != null) {
    lines.push(isIndependentDelivery
      ? `[[P360_BIG_ON]]ORDEN No. ${payload.order_number}[[P360_BIG_OFF]]`
      : `ORDEN No. ${payload.order_number}`);
  }

  const date = formatDate(payload.order_created_at);
  if (date) lines.push(`Fecha: ${date}`);

  lines.push(separator());

  if (isKitchen) {
    lines.push("COMANDA PARA PREPARACION");
  } else {
    lines.push(payload.title);
    if (payload.copy_label) lines.push(payload.copy_label);
  }

  if (payload.order_type === "takeaway") {
    if (payload.delivery_method === "delivery") {
      lines.push("[[P360_BIG_ON]]DOMICILIO[[P360_BIG_OFF]]");
    } else if (payload.delivery_method === "pickup") {
      lines.push("[[P360_BIG_ON]]PARA RECOGER[[P360_BIG_OFF]]");
    } else {
      lines.push(payload.table_label?.trim() || "PARA LLEVAR");
    }
  } else if (payload.table_label) {
    lines.push(`Mesa: ${payload.table_label}`);
  }

  if (payload.waiter_name) lines.push(`Mesero: ${payload.waiter_name}`);
  if (payload.customer_name?.trim()) lines.push(`CLIENTE: ${payload.customer_name.trim()}`);

  if (payload.order_type === "takeaway" && payload.delivery_method) {
    if (payload.delivery_method === "delivery") {
      if (payload.delivery_address?.trim()) lines.push(`Direccion: ${payload.delivery_address.trim()}`);
      if (payload.delivery_phone?.trim()) lines.push(`Telefono: ${payload.delivery_phone.trim()}`);
    }
    if (payload.informational_payment_method) {
      lines.push(`FORMA DE PAGO: ${payload.informational_payment_method === "transfer" ? "TRANSFERENCIA" : "EFECTIVO"}`);
    }
  }

  if (!isKitchen && payload.warning) {
    lines.push("");
    lines.push(`*** ${payload.warning} ***`);
  }

  lines.push(separator());

  for (const item of payload.items) {
    lines.push(...formatItem(item, destination));
    lines.push("");
  }

  lines.push(separator());

  if (!isKitchen && payload.delivery_details) {
    lines.push("");
    lines.push("[[P360_BIG_ON]]DOMICILIO[[P360_BIG_OFF]]");
    if (payload.customer_name?.trim()) {
      lines.push(`CLIENTE: ${payload.customer_name.trim()}`);
    }
    if (payload.delivery_details.address.trim()) {
      lines.push(`Direccion: ${payload.delivery_details.address.trim()}`);
    }
    lines.push("Telefono: __________________");
    lines.push(`VALOR PRODUCTOS: ${money(payload.delivery_details.product_value)}`);
    lines.push("VALOR DOMICILIO: ______________");
    lines.push("TOTAL: _______________________");
  }

  if (!isKitchen && !payload.delivery_details) {
    if (payload.subtotal !== undefined) {
      lines.push(`Subtotal: ${money(payload.subtotal)}`);
    }
    if (payload.total !== undefined) {
      lines.push(`TOTAL: ${money(payload.total)}`);
    }
    if (payload.order_total !== undefined && payload.order_total !== payload.total) {
      lines.push(`Total del pedido: ${money(payload.order_total)}`);
    }
    if (payload.table_accumulated_total != null) {
      lines.push(`Acumulado de mesa: ${money(payload.table_accumulated_total)}`);
    }
  }

  if (payload.notes?.trim()) {
    lines.push("");
    lines.push("OBSERVACIONES:");
    lines.push(payload.notes.trim());
  }

  if (isIndependentDelivery) {
    lines.push("");
    lines.push("");
    lines.push("");
    lines.push("");
    lines.push("          -------- CORTAR AQUI --------");
    lines.push("");
    lines.push("");
    lines.push("");
    lines.push("");
    lines.push("[[P360_BIG_ON]]COMPROBANTE DOMICILIO[[P360_BIG_OFF]]");
    if (payload.order_number != null) {
      lines.push(`[[P360_BIG_ON]]ORDEN No. ${payload.order_number}[[P360_BIG_OFF]]`);
    }
    if (payload.customer_name?.trim()) {
      lines.push(`CLIENTE: ${payload.customer_name.trim()}`);
    }
    if (payload.delivery_address?.trim()) {
      lines.push(`Direccion: ${payload.delivery_address.trim()}`);
    }
    if (payload.delivery_neighborhood?.trim()) {
      lines.push(`Barrio: ${payload.delivery_neighborhood.trim()}`);
    }
    lines.push(`Telefono: ${payload.delivery_phone?.trim() || "Sin telefono"}`);
    lines.push(separator());
    lines.push("PRODUCTOS");

    for (const item of payload.items) {
      lines.push(...formatItem(item, "cashier"));
      lines.push("");
    }

    lines.push(separator());
    lines.push("[[P360_BIG_ON]]VALOR DOMICILIO[[P360_BIG_OFF]]");
    lines.push("$ __________________");
    lines.push("");
    lines.push("[[P360_BIG_ON]]VALOR TOTAL[[P360_BIG_OFF]]");
    lines.push("$ __________________");
  }

  lines.push("");
  lines.push(separator());
  if (!isKitchen) lines.push("       Gracias por su pedido");
  lines.push("\n\n\n");

  return lines.join("\n");
}
