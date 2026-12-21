import "server-only";
import { consulta } from "@/lib/db";
import { enviarEmail, emailConfigurado, plantillaCobroFallido, type MarcaCobro } from "@/lib/email";
import { textosPlantilla } from "@/lib/plantillas-db";

/**
 * Recuperación de cobros (dunning). Envía el correo de pago pendiente (marca Leadtion o
 * TRD según el servicio, con tono amistoso y escalando por nivel 1/2/3) y, en el 3er
 * intento, escala a WhatsApp disparando un webhook de Go High Level. Nunca pide datos de
 * tarjeta: el correo lleva el enlace seguro de Stripe (hosted_url).
 *
 * Config (env, nunca en el código):
 *   GHL_DUNNING_WEBHOOK_URL → webhook del workflow de GHL que manda el WhatsApp.
 */

export interface ConfigDunning {
  reintentoCadaDias: number;
  maxRecordatorios: number;
  whatsappDesdeIntento: number;
  activo: boolean;
  recargaMontoMax: number;
  recargaPatron: string;
  leadtionMontos: string;
}

export async function configDunning(): Promise<ConfigDunning> {
  const r = await consulta(
    `select reintento_cada_dias, max_recordatorios, whatsapp_desde_intento, activo,
            recarga_monto_max, recarga_patron, leadtion_montos
       from public.config_dunning where id = true`,
  );
  const c = r[0] as Record<string, unknown> | undefined;
  return {
    reintentoCadaDias: Number(c?.reintento_cada_dias ?? 3),
    maxRecordatorios: Number(c?.max_recordatorios ?? 3),
    whatsappDesdeIntento: Number(c?.whatsapp_desde_intento ?? 3),
    activo: c?.activo !== false,
    recargaMontoMax: Number(c?.recarga_monto_max ?? 15),
    recargaPatron: String(c?.recarga_patron ?? "auto.?recharge|recharge|recarga|whats.?app|top.?up|saldo|add new card|3ds|verificaci"),
    leadtionMontos: String(c?.leadtion_montos ?? "34,69,87,119,157"),
  };
}

/** Horas mínimas entre el fallo y el primer aviso (Stripe suele cobrar en un reintento). */
export const HORAS_GRACIA = 24;

/**
 * Envía el aviso de un cobro fallido. SOLO se llama cuando Mauro lo APRUEBA desde el
 * panel de Cobros (el webhook ya no envía nada por su cuenta). Nunca envía si el cobro
 * no está ligado a un cliente de Facturación, ni el primer aviso antes de HORAS_GRACIA.
 * El nivel del mensaje = nº del correo que se envía (tope 3). Devuelve qué se envió.
 */
export async function dispararDunning(
  pagoFallidoId: number,
  motivo: "aprobado",
): Promise<{ email: boolean; whatsapp: boolean; motivo: string }> {
  const cfg = await configDunning();
  if (!cfg.activo) return { email: false, whatsapp: false, motivo: "dunning desactivado" };

  // Contacto DIRECTO de Stripe (pf.email / pf.telefono, guardados al fallar el cobro).
  // Solo si Stripe no lo trajo se recurre a los datos de la plataforma como último respaldo.
  const rows = await consulta(
    `select pf.id, pf.concepto, pf.monto::float monto, pf.moneda, pf.intentos, pf.recordatorios,
            pf.hosted_url, pf.estado, pf.marca, pf.motivo_texto, pf.cliente_id, pf.primer_fallo,
            coalesce(pf.cliente_nombre, c.nombre) nombre,
            coalesce(pf.email, c.email) email,
            coalesce(pf.telefono, c.whatsapp) whatsapp,
            coalesce(c.soporte_valor,0)::float soporte_valor
       from public.pago_fallido pf
       left join public.clientes c on c.id = pf.cliente_id
      where pf.id = $1`,
    [pagoFallidoId],
  );
  const p = rows[0] as Record<string, unknown> | undefined;
  if (!p || String(p.estado) !== "activo") return { email: false, whatsapp: false, motivo: "no activo" };

  // Reglas de seguridad: nunca adivinar la marca, y dar margen a que Stripe reintente.
  if (p.cliente_id == null || (p.marca !== "trd" && p.marca !== "leadtion")) {
    return { email: false, whatsapp: false, motivo: "sin cliente de Facturación: asígnalo antes de enviar" };
  }
  const recordatorios = Number(p.recordatorios ?? 0);
  const horas = (Date.now() - new Date(String(p.primer_fallo ?? Date.now())).getTime()) / 3_600_000;
  if (recordatorios === 0 && horas < HORAS_GRACIA) {
    return { email: false, whatsapp: false, motivo: `espera ${HORAS_GRACIA} h desde el fallo (Stripe puede cobrarlo solo)` };
  }

  const nombre = String(p.nombre ?? "cliente");
  const email = (p.email as string | null) ?? null;
  const whatsapp = (p.whatsapp as string | null) ?? null;
  const intentos = Number(p.intentos ?? 1);
  const marca: MarcaCobro = p.marca === "trd" ? "trd" : "leadtion";
  // Nivel = nº del correo que se va a enviar (1º, 2º, 3º/último).
  const nivel = (Math.min(recordatorios + 1, 3)) as 1 | 2 | 3;
  const conSoporte = Number(p.soporte_valor ?? 0) > 0;

  let enviadoEmail = false;
  let enviadoWa = false;

  // 1) Correo (si hay destinatario, Resend configurado y no superamos el tope de avisos).
  if (email && emailConfigurado() && recordatorios < cfg.maxRecordatorios) {
    const textos = await textosPlantilla(`cobro${nivel}`, marca);
    const { subject, html } = plantillaCobroFallido({
      nombre, marca, nivel, conSoporte, textos,
      concepto: String(p.concepto ?? ""),
      monto: Number(p.monto ?? 0),
      moneda: String(p.moneda ?? "usd"),
      hostedUrl: (p.hosted_url as string | null) ?? null,
      motivoTexto: (p.motivo_texto as string | null) ?? null,
    });
    try {
      // Copia oculta siempre a Contabilidad (el cliente no la ve). Configurable por env.
      const copia = process.env.DUNNING_EMAIL_COPIA || "contable@turincondigital.com";
      await enviarEmail({ to: email, subject, html, bcc: copia });
      enviadoEmail = true;
    } catch {
      // no romper el flujo del webhook por un fallo de correo
    }
  }

  // 2) WhatsApp vía webhook de GHL (a partir del intento configurado, por defecto el 3º).
  const ghl = process.env.GHL_DUNNING_WEBHOOK_URL;
  if (ghl && whatsapp && nivel >= cfg.whatsappDesdeIntento) {
    try {
      const res = await fetch(ghl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nombre, whatsapp,
          concepto: String(p.concepto ?? ""),
          monto: Number(p.monto ?? 0),
          moneda: String(p.moneda ?? "usd"),
          hosted_url: (p.hosted_url as string | null) ?? null,
          motivo_texto: (p.motivo_texto as string | null) ?? null,
          intentos, nivel, marca, motivo,
        }),
      });
      enviadoWa = res.ok;
    } catch {
      // ignora: el correo ya salió; el WhatsApp es refuerzo
    }
  }

  // 3) Registra el envío.
  if (enviadoEmail || enviadoWa) {
    await consulta(
      `update public.pago_fallido
          set recordatorios = recordatorios + 1,
              ultimo_envio_email = case when $2 then now() else ultimo_envio_email end,
              ultimo_envio_wa    = case when $3 then now() else ultimo_envio_wa end,
              actualizado_en = now()
        where id = $1`,
      [pagoFallidoId, enviadoEmail, enviadoWa],
    );
  }

  return { email: enviadoEmail, whatsapp: enviadoWa, motivo };
}
