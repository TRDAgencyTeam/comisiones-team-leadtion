import { conciliarPagosAuto } from "@/lib/stripe-sync";
import { stripeConfigurado } from "@/lib/stripe";
import { mesHoyISO } from "@/lib/fecha";

/**
 * Cron diario (6 a.m. Colombia = 11:00 UTC). Red de seguridad del webhook de Stripe:
 * barre Stripe y marca "pagado" las facturas LLC/USD pendientes cuyo cliente YA pagó
 * pero que el webhook no alcanzó a marcar (endpoint caído, evento perdido, o pago
 * anterior a la conexión). Revisa el mes en curso y el anterior. Si corrige algún hueco,
 * deja un aviso en la campanita. Solo LEE de Stripe; nunca cobra ni modifica Stripe.
 * Vercel lo invoca con Authorization: Bearer $CRON_SECRET (si CRON_SECRET está en env).
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("No autorizado", { status: 401 });
  }
  if (!stripeConfigurado()) {
    return Response.json({ ok: false, motivo: "Stripe no configurado (STRIPE_SECRET_KEY)" });
  }
  const mes = mesHoyISO();
  const r = await conciliarPagosAuto(mes);
  return Response.json({ ok: true, ...r });
}
