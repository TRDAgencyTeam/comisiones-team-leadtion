"use server";

import { revalidatePath } from "next/cache";
import { consulta } from "@/lib/db";
import { soloAdmin } from "@/lib/sesion";
import { flash } from "@/lib/flash";
import { dispararDunning } from "@/lib/dunning";
import { enviarEmail, emailConfigurado, plantillaCobroFallido } from "@/lib/email";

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

/**
 * Envía los 6 correos de ejemplo (Leadtion y TRD · recordatorios 1/2/3) SOLO a
 * Contabilidad, para revisar los textos sin tocar a ningún cliente. Asunto con [EJEMPLO].
 */
export async function enviarEjemplosCobro() {
  await soloAdmin();
  if (!emailConfigurado()) { await flash("Correo no configurado"); return; }
  const destino = process.env.DUNNING_EMAIL_COPIA || "contable@turincondigital.com";
  const ejemplos = [
    { marca: "leadtion" as const, nombre: "Andrea", concepto: "Plan reactivación de base P2P - Leadtion CRM", monto: 197, motivo: "tu tarjeta no tiene fondos suficientes" },
    { marca: "trd" as const, nombre: "Carlos", concepto: "Gestión de campañas de marketing", monto: 450, motivo: "tu tarjeta está vencida" },
  ];
  let enviados = 0;
  for (const e of ejemplos) {
    for (const nivel of [1, 2, 3] as const) {
      const { subject, html } = plantillaCobroFallido({
        nombre: e.nombre, marca: e.marca, nivel,
        concepto: e.concepto, monto: e.monto, moneda: "usd",
        hostedUrl: "https://leadtionteam.vercel.app", motivoTexto: e.motivo,
      });
      try {
        await enviarEmail({ to: destino, subject: `[EJEMPLO] ${subject}`, html });
        enviados++;
      } catch { /* sigue con los demás */ }
    }
  }
  await flash(enviados ? `${enviados} ejemplos enviados a Contabilidad` : "No se pudo enviar");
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
