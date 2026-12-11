"use server";

import { revalidatePath } from "next/cache";
import { soloAdmin } from "@/lib/sesion";
import { flash } from "@/lib/flash";
import { consulta } from "@/lib/db";
import { pagosRealesCliente } from "@/lib/stripe";

/**
 * Importa el historial REAL de pagos de un cliente desde Stripe a pagos_mensuales
 * (origen='stripe'), excluyendo auto-recargas y verificaciones. Re-lee Stripe en el
 * servidor (no confía en montos del formulario). Los pagos reales mandan sobre la
 * proyección en el historial del cliente.
 */
export async function importarHistorialCliente(formData: FormData) {
  await soloAdmin();
  const clienteId = Number(formData.get("clienteId"));
  if (!Number.isFinite(clienteId) || clienteId <= 0) { await flash("Cliente inválido"); return; }
  const row = await consulta(`select coalesce(stripe_customer_id,'') scid, coalesce(email,'') email from public.clientes where id=$1`, [clienteId]);
  const scid = row[0]?.scid ? String(row[0]!.scid) : "";
  const correo = row[0]?.email ? String(row[0]!.email) : null;
  if (!scid) { await flash("Ese cliente no está vinculado a Stripe"); return; }

  const cfg = await consulta(`select coalesce(recarga_monto_max,15)::float rm, recarga_patron from public.config_dunning limit 1`);
  const recargaMax = cfg.length ? Number(cfg[0]!.rm) : 15;
  const patron = cfg[0]?.recarga_patron ? String(cfg[0]!.recarga_patron) : null;

  const { meses } = await pagosRealesCliente(scid, recargaMax, patron, correo);
  if (meses.length === 0) { await flash("No se encontraron pagos reales en Stripe (solo recargas o ninguno)"); return; }

  for (const m of meses) {
    await consulta(
      `insert into public.pagos_mensuales (cliente_id, mes, valor, estado_mes, origen, detalle)
       values ($1, $2, $3, 'activo', 'stripe', $4)
       on conflict (cliente_id, mes) do update
         set valor = excluded.valor, estado_mes = 'activo', origen = 'stripe', detalle = excluded.detalle`,
      [clienteId, `${m.mes}-01`, m.monto, m.detalle || null],
    );
  }
  await flash(`Importados ${meses.length} mes(es) reales desde Stripe`);
  revalidatePath(`/trd/clientes/conciliacion/historial`);
  revalidatePath(`/membresias/${clienteId}`);
}
