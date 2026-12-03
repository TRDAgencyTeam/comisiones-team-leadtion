"use server";

import { revalidatePath } from "next/cache";
import { soloAdmin } from "@/lib/sesion";
import { flash } from "@/lib/flash";
import { consulta } from "@/lib/db";
import { listarSuscripciones, mejorCliente } from "@/lib/stripe";

/**
 * Vincula automáticamente los clientes Leadtion con sus customers de Stripe.
 * Empareja por: 1) correo exacto; 2) nombre normalizado (sin acentos ni sufijos
 * corporativos "LLC/Real Estate/Services…", b→v); 3) >=2 palabras en común y match
 * ÚNICO. Solo enlaza clientes activos Leadtion que aún no tengan stripe_customer_id;
 * nunca pisa un enlace existente ni enlaza con dudas (eso queda para el desplegable).
 */
export async function vincularStripeAuto() {
  await soloAdmin();
  let vinculados = 0;
  try {
    // Clientes Leadtion activos SIN vincular (candidatos).
    const pendientes = (await consulta(
      `select id, nombre, lower(coalesce(email,'')) email
         from public.clientes
        where es_leadtion and estado_actual = 'activo' and coalesce(es_agencia,false) = false
          and stripe_customer_id is null`,
    )) as { id: number; nombre: string; email: string }[];
    if (pendientes.length === 0) { await flash("No hay clientes Leadtion pendientes de vincular"); return; }

    // Customers de Stripe (uno por customer; prioriza el que trae nombre/correo).
    const subs = await listarSuscripciones();
    const porCustomer = new Map<string, { customerId: string; email: string | null; nombre: string | null }>();
    for (const s of subs) {
      if (!s.customerId) continue;
      const cur = porCustomer.get(s.customerId);
      if (!cur) porCustomer.set(s.customerId, { customerId: s.customerId, email: s.email, nombre: s.nombre });
      else { if (!cur.email && s.email) cur.email = s.email; if (!cur.nombre && s.nombre) cur.nombre = s.nombre; }
    }
    const customers = [...porCustomer.values()];

    // Índices de candidatos aún libres.
    const porEmail = new Map<string, { id: number; nombre: string }>();
    for (const p of pendientes) if (p.email) porEmail.set(p.email, { id: p.id, nombre: p.nombre });
    const libres = new Map<number, { id: number; nombre: string }>();
    for (const p of pendientes) libres.set(p.id, { id: p.id, nombre: p.nombre });

    for (const cust of customers) {
      let hit: { id: number; nombre: string } | null = null;
      const em = (cust.email ?? "").trim().toLowerCase();
      if (em && porEmail.has(em)) hit = porEmail.get(em)!;
      if (!hit) hit = mejorCliente(cust.nombre, [...libres.values()]);  // exacto normalizado o >=2 palabras, único
      if (!hit) continue;  // sin match confiado → queda para el desplegable manual
      await consulta(
        `update public.clientes set stripe_customer_id = coalesce(stripe_customer_id, $2) where id = $1`,
        [hit.id, cust.customerId],
      );
      vinculados++;
      libres.delete(hit.id);
      if (em) porEmail.delete(em);
    }
  } catch {
    await flash("No se pudo leer Stripe (revisa la llave / permisos)");
    return;
  }
  await flash(`${vinculados} cliente(s) vinculado(s) a Stripe. Los que falten, enlázalos desde el desplegable de cada fila.`);
  revalidatePath("/trd/clientes/conciliacion");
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
