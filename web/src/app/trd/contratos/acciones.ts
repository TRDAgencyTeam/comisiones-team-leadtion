"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { consulta } from "@/lib/db";
import { soloAdmin } from "@/lib/sesion";
import { flash } from "@/lib/flash";
import { resumenPlanMarketing, plantillaNombre, type VarsPlanMarketing } from "@/lib/contrato-plantilla";
import { registrarEvento } from "@/lib/contratos";
import { enviarEmail, emailConfigurado, plantillaContratoFirma, BASE_URL } from "@/lib/email";

export interface ContratoInput {
  id?: number;
  clienteNombre: string;
  clienteEmail?: string | null;
  clienteDomicilio?: string | null;
  plantilla: string;
  variables: VarsPlanMarketing;
  enviar?: boolean; // true = además marcar enviado
}

/** Crea o actualiza un contrato (borrador). Si `enviar`, lo marca enviado. */
export async function guardarContrato(input: ContratoInput): Promise<void> {
  await soloAdmin();
  const nombre = (input.clienteNombre || input.variables?.clienteNombre || "").trim();
  if (!nombre) throw new Error("El nombre del cliente es obligatorio.");
  const { valor, vigencia, total } = resumenPlanMarketing(input.variables);
  const moneda = input.variables?.moneda || "USD";
  const extras = input.variables?.plantillasExtra ?? [];
  const titulo = `${nombre} — ${plantillaNombre(input.plantilla)}${extras.length ? ` (+${extras.length})` : ""}`;

  let id = input.id ?? 0;
  if (id) {
    await consulta(
      `update public.contrato set cliente_nombre=$2, cliente_email=$3, cliente_domicilio=$4,
          plantilla=$5, titulo=$6, variables=$7, valor_resumen=$8, vigencia_resumen=$9,
          total_monto=$10, moneda=$11, actualizado_en=now()
        where id=$1`,
      [id, nombre, input.clienteEmail ?? null, input.clienteDomicilio ?? null, input.plantilla, titulo,
       JSON.stringify(input.variables), valor, vigencia, total, moneda],
    );
    await registrarEvento(id, "editado", "Contrato actualizado");
  } else {
    const rows = await consulta(
      `insert into public.contrato
         (uuid, cliente_nombre, cliente_email, cliente_domicilio, plantilla, titulo, variables, estado, valor_resumen, vigencia_resumen, total_monto, moneda)
       values ($1,$2,$3,$4,$5,$6,$7,'borrador',$8,$9,$10,$11) returning id`,
      [randomUUID(), nombre, input.clienteEmail ?? null, input.clienteDomicilio ?? null, input.plantilla, titulo,
       JSON.stringify(input.variables), valor, vigencia, total, moneda],
    );
    id = Number(rows[0]!.id);
    await registrarEvento(id, "creado", "Contrato creado desde plantilla Plan Marketing");
  }

  if (input.enviar) {
    const token = randomUUID();
    await consulta(
      `update public.contrato set estado='enviado', fecha_envio=now(),
          fecha_vence = now() + interval '5 days', token=$2, actualizado_en=now()
        where id=$1`,
      [id, token],
    );
    await registrarEvento(id, "enviado", `Solicitud de firma enviada a ${input.clienteEmail ?? "el cliente"}`);
    // Correo al cliente con el enlace del portal de firma.
    if (input.clienteEmail && emailConfigurado()) {
      const enlace = `${BASE_URL}/firmar/${token}`;
      const { subject, html } = plantillaContratoFirma({
        nombre: nombre.split(" ")[0] || nombre, titulo: "Contrato de servicio", enlace, venceTexto: "vence en 5 días",
      });
      try {
        await enviarEmail({ to: input.clienteEmail, subject, html });
        await registrarEvento(id, "correo", `Correo de firma enviado a ${input.clienteEmail}`);
      } catch {
        await registrarEvento(id, "correo_error", "No se pudo enviar el correo de firma (revisar RESEND)");
      }
    }
  }

  await flash(input.enviar ? "Contrato enviado" : "Borrador guardado");
  revalidatePath("/trd/contratos");
  revalidatePath(`/trd/contratos/${id}`);
  redirect(`/trd/contratos/${id}`);
}

/** Cambia el estado del contrato (manual, mientras se construye el portal de firma). */
export async function cambiarEstadoContrato(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  const estado = String(formData.get("estado"));
  const ok = ["borrador", "enviado", "visto", "firmado", "vencido", "anulado"];
  if (!id || !ok.includes(estado)) return;
  const firma = estado === "firmado" ? ", fecha_firma=now()" : "";
  await consulta(`update public.contrato set estado=$2${firma}, actualizado_en=now() where id=$1`, [id, estado]);
  await registrarEvento(id, estado, `Estado cambiado a "${estado}"`);
  await flash("Actualizado");
  revalidatePath("/trd/contratos");
  revalidatePath(`/trd/contratos/${id}`);
}

/**
 * Reenvía la solicitud de firma al cliente por correo, REUTILIZANDO el mismo enlace
 * (token) para que el que ya tenga el cliente siga sirviendo, y reinicia la ventana
 * de vencimiento a 5 días. No aplica a contratos ya firmados o anulados.
 */
export async function reenviarContrato(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  if (!id) return;
  const rows = await consulta(
    `select cliente_nombre, cliente_email, token, estado from public.contrato where id=$1`,
    [id],
  );
  if (!rows.length) return;
  const c = rows[0]!;
  const estado = String(c.estado);
  if (estado === "firmado" || estado === "anulado") {
    await flash(estado === "firmado" ? "El contrato ya está firmado." : "El contrato está anulado.");
    redirect(`/trd/contratos/${id}`);
  }
  const email = c.cliente_email ? String(c.cliente_email).trim() : "";
  if (!email) {
    await flash("Este contrato no tiene correo del cliente; comparte el enlace manualmente.");
    redirect(`/trd/contratos/${id}`);
  }
  if (!emailConfigurado()) {
    await flash("Falta configurar el correo (RESEND) para poder reenviar.");
    redirect(`/trd/contratos/${id}`);
  }
  // Reutiliza el token existente; si nunca se envió, genera uno nuevo.
  const token = c.token ? String(c.token) : randomUUID();
  await consulta(
    `update public.contrato
        set estado = case when estado in ('borrador','vencido','visto') then 'enviado' else estado end,
            token=$2, fecha_envio = coalesce(fecha_envio, now()),
            fecha_vence = now() + interval '5 days', actualizado_en=now()
      where id=$1`,
    [id, token],
  );
  const nombre = String(c.cliente_nombre);
  const enlace = `${BASE_URL}/firmar/${token}`;
  const { subject, html } = plantillaContratoFirma({
    nombre: nombre.split(" ")[0] || nombre, titulo: "Contrato de servicio", enlace, venceTexto: "vence en 5 días",
  });
  try {
    await enviarEmail({ to: email, subject, html });
    await registrarEvento(id, "reenviado", `Contrato reenviado a ${email}`);
    await flash("Contrato reenviado");
  } catch {
    await registrarEvento(id, "correo_error", "No se pudo reenviar el correo (revisar RESEND)");
    await flash("No se pudo reenviar (revisar el correo).");
  }
  revalidatePath("/trd/contratos");
  revalidatePath(`/trd/contratos/${id}`);
  redirect(`/trd/contratos/${id}`);
}

export async function eliminarContrato(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  if (!id) return;
  await consulta(`delete from public.contrato where id=$1`, [id]);
  await flash("Contrato eliminado");
  revalidatePath("/trd/contratos");
  redirect("/trd/contratos");
}
