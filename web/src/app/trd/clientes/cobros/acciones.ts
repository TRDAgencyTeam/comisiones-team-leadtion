"use server";

import { revalidatePath } from "next/cache";
import { consulta } from "@/lib/db";
import { soloAdmin } from "@/lib/sesion";
import { flash } from "@/lib/flash";
import { dispararDunning } from "@/lib/dunning";

const revalidar = () => {
  revalidatePath("/trd/clientes/cobros");
  revalidatePath("/trd"); // campanita en el layout
  revalidatePath("/trd/clientes");
};

/** Reenvía ahora el aviso de un cobro fallido (correo + WhatsApp según la cadencia). */
export async function reenviarCobro(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  if (!Number.isFinite(id)) return;
  const res = await dispararDunning(id, "recordatorio");
  const partes: string[] = [];
  if (res.email) partes.push("correo");
  if (res.whatsapp) partes.push("WhatsApp");
  await flash(partes.length ? `Aviso enviado (${partes.join(" + ")})` : "No se pudo enviar (revisa correo/WhatsApp del cliente)");
  revalidar();
}

/** Marca un cobro como resuelto a mano (ya pagó por fuera o se decidió cancelar). */
export async function cerrarCobro(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  const estado = String(formData.get("estado")) === "recuperado" ? "recuperado" : "cancelado";
  if (!Number.isFinite(id)) return;
  await consulta(
    `update public.pago_fallido set estado = $2, actualizado_en = now() where id = $1 and estado = 'activo'`,
    [id, estado],
  );
  await flash(estado === "recuperado" ? "Marcado como pagado" : "Seguimiento detenido");
  revalidar();
}

/** Reactiva un cobro resuelto para volver a hacerle seguimiento. */
export async function reactivarCobro(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  if (!Number.isFinite(id)) return;
  await consulta(
    `update public.pago_fallido set estado = 'activo', actualizado_en = now() where id = $1`,
    [id],
  );
  await flash("Seguimiento reactivado");
  revalidar();
}

/** Guarda la configuración de la cadencia de avisos y las reglas de clasificación. */
export async function guardarConfigDunning(formData: FormData) {
  await soloAdmin();
  const activo = String(formData.get("activo")) === "1";
  const maxRec = Math.max(1, Math.min(10, Number(formData.get("maxRecordatorios")) || 3));
  const waDesde = Math.max(1, Math.min(10, Number(formData.get("whatsappDesdeIntento")) || 3));
  const recargaMax = Math.max(0, Number(formData.get("recargaMontoMax")) || 15);
  const leadtionMontos = String(formData.get("leadtionMontos") ?? "").trim() || "34,69,87,119,157";
  const recargaPatron = String(formData.get("recargaPatron") ?? "").trim();

  await consulta(
    `update public.config_dunning
        set activo = $1, max_recordatorios = $2, whatsapp_desde_intento = $3,
            recarga_monto_max = $4, leadtion_montos = $5,
            recarga_patron = coalesce(nullif($6, ''), recarga_patron)
      where id = true`,
    [activo, maxRec, waDesde, recargaMax, leadtionMontos, recargaPatron],
  );
  await flash("Configuración guardada");
  revalidar();
}
