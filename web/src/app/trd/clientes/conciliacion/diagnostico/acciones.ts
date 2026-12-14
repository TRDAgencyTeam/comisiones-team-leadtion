"use server";

import { revalidatePath } from "next/cache";
import { soloAdmin } from "@/lib/sesion";
import { flash } from "@/lib/flash";
import { consulta } from "@/lib/db";

/**
 * Registra (o corrige) a mano el pago REAL de un cliente en un mes, cuando Stripe no lo
 * captó solo — p. ej. un pago hecho como "invitado" con OTRO correo. Se guarda en
 * pagos_mensuales con origen='manual', que MANDA sobre la proyección en el historial.
 * El valor es el TOTAL de ese mes (reemplaza lo que hubiera para ese mes).
 */
export async function registrarPagoManual(formData: FormData) {
  await soloAdmin();
  const clienteId = Number(formData.get("clienteId"));
  const mesRaw = String(formData.get("mes") ?? "").trim();           // "YYYY-MM"
  const monto = Number(formData.get("monto"));
  const detalle = String(formData.get("detalle") ?? "").trim() || null;

  if (!Number.isFinite(clienteId) || clienteId <= 0) { await flash("Cliente inválido"); return; }
  if (!/^\d{4}-\d{2}$/.test(mesRaw)) { await flash("Mes inválido (usa el selector)"); return; }
  if (!Number.isFinite(monto) || monto < 0) { await flash("Monto inválido"); return; }

  await consulta(
    `insert into public.pagos_mensuales (cliente_id, mes, valor, estado_mes, origen, detalle)
     values ($1, $2, $3, 'activo', 'manual', $4)
     on conflict (cliente_id, mes) do update
       set valor = excluded.valor, estado_mes = 'activo', origen = 'manual', detalle = excluded.detalle`,
    [clienteId, `${mesRaw}-01`, monto, detalle],
  );

  await flash(`Pago manual guardado: ${mesRaw} · USD ${monto}`);
  revalidatePath(`/trd/clientes/conciliacion/consolidado`);
  revalidatePath(`/trd/clientes/conciliacion/diagnostico`);
  revalidatePath(`/membresias/${clienteId}`);
}

/** Borra el pago manual/real de un mes (vuelve a la proyección de ese mes). */
export async function borrarPagoManual(formData: FormData) {
  await soloAdmin();
  const clienteId = Number(formData.get("clienteId"));
  const mesRaw = String(formData.get("mes") ?? "").trim();
  if (!Number.isFinite(clienteId) || clienteId <= 0 || !/^\d{4}-\d{2}$/.test(mesRaw)) { await flash("Datos inválidos"); return; }
  await consulta(
    `delete from public.pagos_mensuales where cliente_id=$1 and mes=$2 and origen in ('manual','stripe')`,
    [clienteId, `${mesRaw}-01`],
  );
  await flash(`Pago de ${mesRaw} eliminado (vuelve a la proyección)`);
  revalidatePath(`/trd/clientes/conciliacion/consolidado`);
  revalidatePath(`/trd/clientes/conciliacion/diagnostico`);
  revalidatePath(`/membresias/${clienteId}`);
}
