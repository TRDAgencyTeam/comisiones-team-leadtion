"use server";

import { revalidatePath } from "next/cache";
import { consulta } from "@/lib/db";
import { soloAdmin } from "@/lib/sesion";
import { flash } from "@/lib/flash";
import { dispararDunning } from "@/lib/dunning";
import { reclasificarPagoFallido } from "@/lib/stripe-sync";
import { enviarEmail, emailConfigurado, plantillaCobroFallido, plantillaRevisionPagos } from "@/lib/email";

const revalidar = () => {
  revalidatePath("/trd/clientes/cobros");
  revalidatePath("/trd"); // campanita en el layout
  revalidatePath("/trd/clientes");
};

/** APRUEBA y envía el aviso de un cobro fallido (tras revisar la vista previa). */
export async function reenviarCobro(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  if (!Number.isFinite(id)) return;
  const res = await dispararDunning(id, "aprobado");
  const partes: string[] = [];
  if (res.email) partes.push("correo");
  if (res.whatsapp) partes.push("WhatsApp");
  await flash(partes.length ? `Aviso enviado (${partes.join(" + ")})` : `No se envió: ${res.motivo}`);
  revalidar();
}

/** Liga a mano un cobro fallido con su cliente de Facturación y recalcula marca/concepto. */
export async function asignarClienteCobro(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  const clienteId = Number(formData.get("clienteId"));
  if (!Number.isFinite(id) || !Number.isFinite(clienteId) || clienteId <= 0) return;
  await consulta(`update public.pago_fallido set cliente_id = $2, actualizado_en = now() where id = $1`, [id, clienteId]);
  await reclasificarPagoFallido(id);
  // Guarda el correo de Stripe en la ficha si estaba vacía (mejora el emparejado futuro).
  await consulta(
    `update public.clientes c set email = coalesce(c.email, pf.email)
       from public.pago_fallido pf where pf.id = $1 and c.id = $2`,
    [id, clienteId],
  );
  await flash("Cliente asignado");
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

/** Envía el correo de REVISIÓN usando los datos de una fila ya existente en Cobros fallidos. */
export async function enviarRevisionFila(formData: FormData) {
  await soloAdmin();
  const id = Number(formData.get("id"));
  if (!Number.isFinite(id)) return;
  if (!emailConfigurado()) { await flash("Correo no configurado"); return; }

  const rows = await consulta(
    `select pf.id, pf.cliente_id, pf.concepto, pf.monto::float monto, pf.moneda, pf.hosted_url, pf.marca, pf.motivo_texto,
            coalesce(pf.cliente_nombre, c.nombre) nombre, coalesce(pf.email, c.email) email
       from public.pago_fallido pf left join public.clientes c on c.id = pf.cliente_id
      where pf.id = $1 and pf.estado = 'activo'`,
    [id],
  );
  const p = rows[0] as Record<string, unknown> | undefined;
  if (!p || !p.email) { await flash("Sin correo para enviar"); return; }
  if (p.cliente_id == null || (p.marca !== "trd" && p.marca !== "leadtion")) {
    await flash("No se envió: asigna primero el cliente de Facturación"); return;
  }

  const desdeMes = (String(p.motivo_texto ?? "").match(/desde\s+(.+)$/i)?.[1] ?? "").trim() || "los últimos meses";
  const { subject, html } = plantillaRevisionPagos({
    nombre: String(p.nombre ?? "cliente"),
    marca: String(p.marca) === "trd" ? "trd" : "leadtion",
    concepto: String(p.concepto ?? ""),
    monto: Number(p.monto ?? 0),
    moneda: String(p.moneda ?? "usd"),
    desdeMes,
    hostedUrl: (p.hosted_url as string | null) ?? null,
  });
  const copia = process.env.DUNNING_EMAIL_COPIA || "contable@turincondigital.com";
  try {
    await enviarEmail({ to: String(p.email), subject, html, bcc: copia });
    await consulta(
      `update public.pago_fallido set recordatorios = recordatorios + 1, ultimo_envio_email = now(), actualizado_en = now() where id = $1`,
      [id],
    );
    await flash("Aviso de revisión enviado");
  } catch { await flash("No se pudo enviar el correo"); }
  revalidar();
}

/**
 * Envía un correo de REVISIÓN de pagos (caso especial: pagos fallando desde hace meses)
 * a un cliente, con copia a Contabilidad, y lo deja en seguimiento (pago_fallido activo).
 */
export async function enviarAvisoRevision(formData: FormData) {
  await soloAdmin();
  const nombre = String(formData.get("nombre") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const marca = String(formData.get("marca")) === "trd" ? "trd" : "leadtion";
  const concepto = String(formData.get("concepto") ?? "").trim();
  const monto = Number(formData.get("monto")) || 0;
  const desdeMes = String(formData.get("desdeMes") ?? "").trim() || "los últimos meses";
  const hostedUrl = String(formData.get("hostedUrl") ?? "").trim() || null;
  const clienteId = formData.get("clienteId") ? Number(formData.get("clienteId")) : null;

  if (!email) { await flash("Falta el correo del cliente"); return; }
  if (!emailConfigurado()) { await flash("Correo no configurado"); return; }

  const { subject, html } = plantillaRevisionPagos({
    nombre: nombre || "cliente", marca, concepto, monto, moneda: "usd", desdeMes, hostedUrl,
  });
  const copia = process.env.DUNNING_EMAIL_COPIA || "contable@turincondigital.com";
  let enviado = false;
  try { await enviarEmail({ to: email, subject, html, bcc: copia }); enviado = true; } catch { /* sigue */ }

  if (!enviado) { await flash("No se pudo enviar el correo"); return; }

  // Deja seguimiento en Cobros fallidos (si ya hay uno para ese cliente/correo, lo actualiza).
  const existe = await consulta(
    `select id from public.pago_fallido
      where estado = 'activo' and (lower(coalesce(email,'')) = $1 or ($2::bigint is not null and cliente_id = $2))
      order by id desc limit 1`,
    [email, clienteId],
  );
  if (existe.length) {
    await consulta(
      `update public.pago_fallido
          set recordatorios = recordatorios + 1, ultimo_envio_email = now(),
              motivo_texto = $2, actualizado_en = now()
        where id = $1`,
      [Number(existe[0]!.id), `pagos con error desde ${desdeMes}`],
    );
  } else {
    const categoria = marca === "trd" ? "agencia" : "leadtion";
    await consulta(
      `insert into public.pago_fallido
         (cliente_id, cliente_nombre, email, concepto, monto, moneda, marca, categoria,
          estado, intentos, recordatorios, motivo_texto, hosted_url, primer_fallo, ultimo_fallo, ultimo_envio_email)
       values ($1,$2,$3,$4,$5,'usd',$6,$7,'activo',1,1,$8,$9, now(), now(), now())`,
      [clienteId, nombre || null, email, concepto || "Servicio", monto, marca, categoria, `pagos con error desde ${desdeMes}`, hostedUrl],
    );
  }
  // Rellena el correo del cliente en la ficha, si estaba vacío (mejora el emparejado futuro).
  if (clienteId) {
    await consulta(`update public.clientes set email = coalesce(email, $2) where id = $1`, [clienteId, email]);
  }

  await flash("Aviso de revisión enviado y en seguimiento");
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
