import type Stripe from "stripe";
import { getStripe, stripeConfigurado } from "@/lib/stripe";
import {
  registrarEvento, marcarEventoProcesado,
  onInvoicePagada, onInvoiceFallida, onSuscripcionCambio,
} from "@/lib/stripe-sync";
import { dispararDunning } from "@/lib/dunning";

/**
 * Webhook de Stripe (público pero FIRMADO). Ruta pública en el middleware, pero aquí se
 * valida la firma con STRIPE_WEBHOOK_SECRET sobre el cuerpo CRUDO; sin firma válida → 400.
 * Idempotente por event.id (tabla stripe_evento). La plataforma NUNCA cobra ni guarda
 * datos de tarjeta: solo reacciona a lo que Stripe informa.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!stripeConfigurado() || !process.env.STRIPE_WEBHOOK_SECRET) {
    return new Response("Stripe no configurado", { status: 503 });
  }
  const firma = req.headers.get("stripe-signature");
  if (!firma) return new Response("Falta firma", { status: 400 });

  const crudo = await req.text(); // cuerpo CRUDO (necesario para verificar la firma)
  let ev: Stripe.Event;
  try {
    ev = await getStripe().webhooks.constructEventAsync(crudo, firma, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (e) {
    return new Response(`Firma inválida: ${e instanceof Error ? e.message : "error"}`, { status: 400 });
  }

  // Idempotencia: si ya se procesó con éxito, 200 sin reprocesar.
  const procesar = await registrarEvento(ev);
  if (!procesar) return Response.json({ ok: true, duplicado: true });

  try {
    switch (ev.type) {
      case "invoice.paid":
      case "invoice.payment_succeeded":
        await onInvoicePagada(ev.data.object as Stripe.Invoice);
        break;
      case "invoice.payment_failed": {
        const id = await onInvoiceFallida(ev.data.object as Stripe.Invoice);
        if (id) await dispararDunning(id, "fallo");
        break;
      }
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
        await onSuscripcionCambio(ev.data.object as Stripe.Subscription);
        break;
      default:
        // otros eventos: quedan registrados en stripe_evento, sin acción.
        break;
    }
  } catch (e) {
    // No marcar procesado: Stripe reintentará y lo volveremos a tomar.
    return new Response(`Error procesando: ${e instanceof Error ? e.message : "error"}`, { status: 500 });
  }

  await marcarEventoProcesado(ev.id);
  return Response.json({ ok: true });
}
