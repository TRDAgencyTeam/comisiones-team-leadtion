"use server";

import { revalidatePath } from "next/cache";
import { soloAdmin } from "@/lib/sesion";
import { flash } from "@/lib/flash";
import { consulta } from "@/lib/db";
import { datosCustomer, stripeConfigurado } from "@/lib/stripe";

/**
 * Backfill de correos: para cada cliente YA vinculado a Stripe (stripe_customer_id),
 * lee el correo del customer en Stripe y lo guarda en public.clientes.email.
 *
 * - Rellena los que están "sin correo" (email vacío/null) — ese es el objetivo.
 * - NO pisa un correo ya cargado a mano: si el cliente ya tiene uno y difiere del de
 *   Stripe, lo deja y lo cuenta aparte para avisar (decisión manual, no de sopetazo).
 * Re-lee Stripe en el servidor; no confía en nada del formulario.
 */
export async function sincronizarCorreosStripe() {
  await soloAdmin();
  if (!stripeConfigurado()) { await flash("Falta STRIPE_SECRET_KEY en Vercel"); return; }

  const rows = await consulta(
    `select id, coalesce(nombre,'') nombre, stripe_customer_id scid, coalesce(email,'') email
       from public.clientes
      where coalesce(trim(stripe_customer_id),'') <> ''
      order by id`,
  );

  let rellenados = 0;   // tenían "sin correo" y se les puso el de Stripe
  let yaTenian = 0;     // ya tenían correo igual al de Stripe (sin cambios)
  let difieren = 0;     // ya tenían uno distinto (se respeta el manual)
  let sinCorreoStripe = 0; // Stripe tampoco tiene correo para ese customer

  for (const r of rows) {
    const scid = String(r.scid);
    const actual = String(r.email).trim().toLowerCase();
    const { email } = await datosCustomer(scid);
    const deStripe = (email ?? "").trim().toLowerCase();

    if (!deStripe) { if (!actual) sinCorreoStripe++; continue; }

    if (!actual) {
      await consulta(`update public.clientes set email = $2 where id = $1`, [Number(r.id), deStripe]);
      rellenados++;
    } else if (actual === deStripe) {
      yaTenian++;
    } else {
      difieren++;
    }
  }

  const partes = [`${rellenados} correo(s) agregados`];
  if (difieren) partes.push(`${difieren} con correo distinto (se respetó el actual)`);
  if (sinCorreoStripe) partes.push(`${sinCorreoStripe} sin correo en Stripe`);
  if (yaTenian) partes.push(`${yaTenian} ya estaban al día`);
  await flash(partes.join(" · "));

  revalidatePath(`/trd/clientes/conciliacion/consolidado`);
  revalidatePath(`/trd/clientes/conciliacion`);
}
