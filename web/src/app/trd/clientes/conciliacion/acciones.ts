"use server";

import { revalidatePath } from "next/cache";
import { soloAdmin } from "@/lib/sesion";
import { flash } from "@/lib/flash";
import { consulta } from "@/lib/db";
import { listarSuscripciones, emparejarCliente } from "@/lib/stripe";

/**
 * Vincula automáticamente los clientes de la plataforma con sus cuentas de Stripe:
 * recorre las suscripciones de Stripe y, por cada una, empareja el customer con un
 * cliente (por customer id → correo → nombre) guardando el stripe_customer_id + correo.
 */
export async function vincularStripeAuto() {
  await soloAdmin();
  let vinculados = 0;
  let sinMatch = 0;
  try {
    const subs = await listarSuscripciones();
    const vistos = new Set<string>();
    for (const s of subs) {
      if (s.customerId && vistos.has(s.customerId)) continue;
      if (s.customerId) vistos.add(s.customerId);
      const { clienteId } = await emparejarCliente({ customerId: s.customerId, email: s.email, nombre: s.nombre });
      if (clienteId) vinculados++; else sinMatch++;
    }
  } catch {
    await flash("No se pudo leer Stripe (revisa la llave / permisos)");
    return;
  }
  await flash(`${vinculados} clientes vinculados a Stripe${sinMatch ? ` · ${sinMatch} sin emparejar` : ""}`);
  revalidatePath("/trd/clientes/conciliacion");
}

/** Vincula manualmente un cliente de la plataforma con un customer de Stripe (pegando el id). */
export async function vincularManual(formData: FormData) {
  await soloAdmin();
  const clienteId = Number(formData.get("clienteId"));
  const customerId = String(formData.get("customerId") ?? "").trim();
  if (!Number.isFinite(clienteId) || !customerId.startsWith("cus_")) {
    await flash("Pega un ID de Stripe válido (empieza con cus_)");
    return;
  }
  await consulta(`update public.clientes set stripe_customer_id = $2 where id = $1`, [clienteId, customerId]);
  await flash("Cliente vinculado a Stripe");
  revalidatePath("/trd/clientes/conciliacion");
}
