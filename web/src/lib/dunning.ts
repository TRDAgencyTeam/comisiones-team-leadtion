import "server-only";
import { consulta } from "@/lib/db";
import { enviarEmail, emailConfigurado, plantillaCobroFallido, type VarianteCobro } from "@/lib/email";

/**
 * Recuperación de cobros (dunning). Envía el correo de pago pendiente (plantilla según
 * el plan del cliente) y, cuando hay varios intentos fallidos, escala a WhatsApp
 * disparando un webhook de Go High Level (Mauro arma ahí el mensaje y la cadencia). No
 * se piden datos de tarjeta: el correo lleva el enlace seguro de Stripe (hosted_url).
 *
 * Config (lib env, nunca en el código):
 *   GHL_DUNNING_WEBHOOK_URL → webhook del workflow de GHL que manda el WhatsApp.
 */

interface ConfigDunning {
  reintentoCadaDias: number;
  maxRecordatorios: number;
  whatsappDesdeIntento: number;
  activo: boolean;
}

export async function configDunning(): Promise<ConfigDunning> {
  const r = await consulta(
    `select reintento_cada_dias, max_recordatorios, whatsapp_desde_intento, activo
       from public.config_dunning where id = true`,
  );
  const c = r[0] as Record<string, unknown> | undefined;
  return {
    reintentoCadaDias: Number(c?.reintento_cada_dias ?? 3),
    maxRecordatorios: Number(c?.max_recordatorios ?? 5),
    whatsappDesdeIntento: Number(c?.whatsapp_desde_intento ?? 2),
    activo: c?.activo !== false,
  };
}

function varianteDe(c: { esAgencia: boolean; soporteValor: number; valorLicencia: number }): VarianteCobro {
  if (c.esAgencia) return "agencia";
  if (c.soporteValor > 0) return "licencia_soporte";
  return "licencia";
}

/**
 * Dispara el aviso de un cobro fallido. `motivo` = "fallo" (evento de Stripe) o
 * "recordatorio" (cron de seguimiento). Devuelve qué se envió.
 */
export async function dispararDunning(
  pagoFallidoId: number,
  motivo: "fallo" | "recordatorio",
): Promise<{ email: boolean; whatsapp: boolean; motivo: string }> {
  const cfg = await configDunning();
  if (!cfg.activo) return { email: false, whatsapp: false, motivo: "dunning desactivado" };

  const rows = await consulta(
    `select pf.id, pf.concepto, pf.monto::float monto, pf.moneda, pf.intentos, pf.recordatorios,
            pf.hosted_url, pf.estado,
            coalesce(c.nombre, pf.cliente_nombre) nombre, c.email, c.whatsapp,
            coalesce(c.es_agencia,false) es_agencia,
            coalesce(c.soporte_valor,0)::float soporte_valor,
            coalesce(c.valor_licencia_general,0)::float valor_licencia
       from public.pago_fallido pf
       left join public.clientes c on c.id = pf.cliente_id
      where pf.id = $1`,
    [pagoFallidoId],
  );
  const p = rows[0] as Record<string, unknown> | undefined;
  if (!p || String(p.estado) !== "activo") return { email: false, whatsapp: false, motivo: "no activo" };

  const nombre = String(p.nombre ?? "cliente");
  const email = (p.email as string | null) ?? null;
  const whatsapp = (p.whatsapp as string | null) ?? null;
  const intentos = Number(p.intentos ?? 1);
  const recordatorios = Number(p.recordatorios ?? 0);
  const variante = varianteDe({
    esAgencia: Boolean(p.es_agencia),
    soporteValor: Number(p.soporte_valor ?? 0),
    valorLicencia: Number(p.valor_licencia ?? 0),
  });

  let enviadoEmail = false;
  let enviadoWa = false;

  // 1) Correo (si hay destinatario y Resend configurado, y no superamos el tope).
  if (email && emailConfigurado() && recordatorios < cfg.maxRecordatorios) {
    const { subject, html } = plantillaCobroFallido({
      nombre, variante,
      concepto: String(p.concepto ?? ""),
      monto: Number(p.monto ?? 0),
      moneda: String(p.moneda ?? "usd"),
      hostedUrl: (p.hosted_url as string | null) ?? null,
      recordatorio: motivo === "recordatorio",
    });
    try {
      await enviarEmail({ to: email, subject, html });
      enviadoEmail = true;
    } catch {
      // no romper el flujo del webhook por un fallo de correo
    }
  }

  // 2) WhatsApp vía webhook de GHL (a partir de X intentos).
  const ghl = process.env.GHL_DUNNING_WEBHOOK_URL;
  if (ghl && whatsapp && intentos >= cfg.whatsappDesdeIntento) {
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
          intentos, variante, motivo,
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
