"use server";

import { revalidatePath } from "next/cache";
import { consulta } from "@/lib/db";
import { soloAdmin } from "@/lib/sesion";
import { flash } from "@/lib/flash";
import { BASE_URL, REPLY_TO, emailConfigurado, enviarEmail } from "@/lib/email";
import { CAMPOS, DEFAULTS, datosEjemplo, renderCorreoCobro, type MarcaCobro, type TextosPlantilla } from "@/lib/plantillas-correo";
import { cargarPlantillas } from "@/lib/plantillas-db";

const revalidar = () => {
  revalidatePath("/trd/clientes/cobros/plantillas");
  revalidatePath("/trd/clientes/cobros");
};

const leerTextos = (formData: FormData): TextosPlantilla => {
  const t = {} as TextosPlantilla;
  for (const { campo } of CAMPOS) t[campo] = String(formData.get(campo) ?? "").replace(/\r\n/g, "\n").trim().slice(0, 4000);
  return t;
};

/** Guarda el texto de una plantilla (solo texto: el diseño es fijo). */
export async function guardarPlantilla(formData: FormData) {
  const sesion = await soloAdmin();
  const clave = String(formData.get("clave") ?? "");
  if (!DEFAULTS[clave]) return;
  const t = leerTextos(formData);
  if (!t.asunto || !t.mensaje) { await flash("El asunto y el mensaje no pueden quedar vacíos"); return; }
  await consulta(
    `insert into public.plantilla_correo (clave, asunto, encabezado, mensaje, boton, pie, firma, actualizado_en, actualizado_por)
     values ($1,$2,$3,$4,$5,$6,$7, now(), $8)
     on conflict (clave) do update set asunto = excluded.asunto, encabezado = excluded.encabezado,
       mensaje = excluded.mensaje, boton = excluded.boton, pie = excluded.pie, firma = excluded.firma,
       actualizado_en = now(), actualizado_por = excluded.actualizado_por`,
    [clave, t.asunto, t.encabezado, t.mensaje, t.boton, t.pie, t.firma, sesion.email],
  );
  await flash("Plantilla guardada");
  revalidar();
}

/** Vuelve al texto original de la plataforma. */
export async function restaurarPlantilla(formData: FormData) {
  await soloAdmin();
  const clave = String(formData.get("clave") ?? "");
  if (!DEFAULTS[clave]) return;
  await consulta(`delete from public.plantilla_correo where clave = $1`, [clave]);
  await flash("Plantilla restaurada al texto original");
  revalidar();
}

/** Envía la plantilla GUARDADA con datos de ejemplo, solo a Contabilidad. */
export async function enviarPruebaPlantilla(formData: FormData) {
  await soloAdmin();
  const clave = String(formData.get("clave") ?? "");
  if (!DEFAULTS[clave]) return;
  if (!emailConfigurado()) { await flash("Correo no configurado"); return; }
  const marca: MarcaCobro = clave.endsWith("_trd") ? "trd" : "leadtion";
  const textos = (await cargarPlantillas())[clave]!.textos;
  const { subject, html } = renderCorreoCobro(textos, datosEjemplo(marca, BASE_URL, REPLY_TO));
  const destino = process.env.DUNNING_EMAIL_COPIA || "contable@turincondigital.com";
  try {
    await enviarEmail({ to: destino, subject: `[PRUEBA] ${subject}`, html });
    await flash(`Prueba enviada a ${destino}`);
  } catch {
    await flash("No se pudo enviar la prueba");
  }
}
