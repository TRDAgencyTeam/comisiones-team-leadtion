"use server";

import { revalidatePath } from "next/cache";
import { soloAdmin } from "@/lib/sesion";
import { flash } from "@/lib/flash";
import { consulta } from "@/lib/db";
import { vincularClientesStripeAuto, asegurarColumnasVinculacion } from "@/lib/stripe-vinculacion";

/** Aplica YA (sin esperar al cron de las 6am) todos los emparejamientos de alta certeza. */
export async function aplicarVinculacionAhora() {
  await soloAdmin();
  const r = await vincularClientesStripeAuto();
  await flash(
    r.vinculados || r.correosRellenados
      ? `Enlazados ${r.vinculados} · correos rellenados ${r.correosRellenados}`
      : "No había nada por enlazar con certeza",
  );
  revalidatePath("/trd/clientes/conciliacion");
  revalidatePath("/trd/clientes/directorio");
}

/** Marca un cliente como "no paga por Stripe" (p. ej. Zelle): deja de salir como dudoso/alerta. */
export async function marcarNoStripe(formData: FormData) {
  await soloAdmin();
  const clienteId = Number(formData.get("clienteId"));
  if (!Number.isFinite(clienteId) || clienteId <= 0) { await flash("Cliente inválido"); return; }
  await asegurarColumnasVinculacion();
  await consulta(`update public.clientes set stripe_no_aplica = true where id = $1`, [clienteId]);
  await flash("Marcado: no paga por Stripe");
  revalidatePath("/trd/clientes/conciliacion");
  revalidatePath("/trd/clientes/directorio");
  revalidatePath(`/trd/clientes/directorio/${clienteId}`);
}

/** Revierte el "no paga por Stripe" (vuelve a considerarse para vincular). */
export async function reactivarStripe(formData: FormData) {
  await soloAdmin();
  const clienteId = Number(formData.get("clienteId"));
  if (!Number.isFinite(clienteId) || clienteId <= 0) { await flash("Cliente inválido"); return; }
  await asegurarColumnasVinculacion();
  await consulta(`update public.clientes set stripe_no_aplica = false where id = $1`, [clienteId]);
  await flash("Reactivado para Stripe");
  revalidatePath("/trd/clientes/conciliacion");
  revalidatePath("/trd/clientes/directorio");
  revalidatePath(`/trd/clientes/directorio/${clienteId}`);
}
/** Vincula manualmente un cliente de la plataforma con un customer de Stripe. */
export async function vincularManual(formData: FormData) {
  await soloAdmin();
  const clienteId = Number(formData.get("clienteId"));
  const customerId = String(formData.get("customerId") ?? "").trim();
  if (!Number.isFinite(clienteId) || clienteId <= 0 || !customerId.startsWith("cus_")) {
    await flash("Elige la cuenta de Stripe (o pega un id que empiece con cus_)");
    return;
  }
  await consulta(`update public.clientes set stripe_customer_id = $2 where id = $1`, [clienteId, customerId]);
  await flash("Cliente vinculado a Stripe");
  revalidatePath("/trd/clientes/conciliacion");
}

/**
 * Vincula un customer de Stripe "sin cliente Leadtion" con un cliente EXISTENTE elegido
 * del desplegable (sirve para clientes de agencia como Jhon Roa, que no salen en la
 * tabla Leadtion). Guarda el stripe_customer_id en ese cliente.
 */
export async function vincularClienteExistente(formData: FormData) {
  await soloAdmin();
  const clienteId = Number(formData.get("clienteId"));
  const customerId = String(formData.get("customerId") ?? "").trim();
  if (!Number.isFinite(clienteId) || clienteId <= 0 || !customerId.startsWith("cus_")) {
    await flash("Elige un cliente de la lista");
    return;
  }
  await consulta(`update public.clientes set stripe_customer_id = $2 where id = $1`, [clienteId, customerId]);
  await flash("Suscripción de Stripe vinculada al cliente");
  revalidatePath("/trd/clientes/conciliacion");
}

/**
 * Marca un customer de Stripe como "no es cliente Leadtion/TRD" (servicio aparte, p. ej.
 * Rafael Aguilera) para que deje de aparecer en la lista de "sin cliente".
 */
export async function ignorarSub(formData: FormData) {
  await soloAdmin();
  const customerId = String(formData.get("customerId") ?? "").trim();
  const nombre = String(formData.get("nombre") ?? "").trim() || null;
  if (!customerId.startsWith("cus_")) { await flash("Cuenta de Stripe inválida"); return; }
  await consulta(
    `insert into public.stripe_ignorar (customer_id, nota) values ($1, $2)
       on conflict (customer_id) do nothing`,
    [customerId, nombre],
  );
  await flash("Suscripción marcada como ajena (ya no aparece aquí)");
  revalidatePath("/trd/clientes/conciliacion");
}
