import { conciliarPagosAuto } from "@/lib/stripe-sync";
import { vincularClientesStripeAuto } from "@/lib/stripe-vinculacion";
import { stripeConfigurado } from "@/lib/stripe";
import { mesHoyISO } from "@/lib/fecha";
import { crearAvisoConciliacion } from "@/lib/avisos";

/**
 * Cron diario (6 a.m. Colombia = 11:00 UTC). Mantiene la plataforma al día con Stripe,
 * sin que nadie toque un botón. Dos pasos (cada uno aislado: si uno falla, el otro corre):
 *
 *  1) VINCULACIÓN: enlaza automáticamente a TODOS los clientes USD (los de Facturación
 *     USA + Leadtion) con su customer de Stripe y rellena su correo, con alta certeza
 *     (correo exacto o nombre normalizado único). Lo dudoso NO se enlaza: queda para el
 *     desplegable manual en /trd/clientes/conciliacion (no inventa).
 *  2) PAGOS: red de seguridad del webhook — marca "pagado" las facturas LLC pendientes
 *     que ya se pagaron en Stripe (mes en curso y anterior).
 *
 * Si algo cambia (vínculos nuevos, correos, pagos marcados), deja aviso en la campanita.
 * Solo LEE de Stripe; nunca cobra ni modifica Stripe. Vercel lo invoca con
 * Authorization: Bearer $CRON_SECRET (si CRON_SECRET está en env).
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

  // 1) Vinculación automática (clientes ↔ Stripe + correos).
  let vinc = { vinculados: 0, correosRellenados: 0, nombresVinculados: [] as string[] };
  try {
    vinc = await vincularClientesStripeAuto();
    if (vinc.vinculados > 0 || vinc.correosRellenados > 0) {
      const partes: string[] = [];
      if (vinc.vinculados > 0) {
        const lista = vinc.nombresVinculados.slice(0, 6).join(", ")
          + (vinc.nombresVinculados.length > 6 ? `, +${vinc.nombresVinculados.length - 6} más` : "");
        partes.push(`${vinc.vinculados} ${vinc.vinculados === 1 ? "cliente enlazado" : "clientes enlazados"} (${lista})`);
      }
      if (vinc.correosRellenados > 0) partes.push(`${vinc.correosRellenados} ${vinc.correosRellenados === 1 ? "correo actualizado" : "correos actualizados"}`);
      await crearAvisoConciliacion(
        `Vinculación Stripe · ${vinc.vinculados + vinc.correosRellenados} ${vinc.vinculados + vinc.correosRellenados === 1 ? "cambio" : "cambios"}`,
        partes.join(" · "),
        "/trd/clientes/conciliacion",
      );
    }
  } catch { /* la vinculación falló: sigue con los pagos */ }

  // 2) Conciliación de pagos (red de seguridad del webhook).
  let pagos = { meses: [] as string[], revisadas: 0, marcadas: 0, nombres: [] as string[] };
  try {
    pagos = await conciliarPagosAuto(mes);
  } catch { /* la conciliación de pagos falló: no tumba la respuesta */ }

  return Response.json({ ok: true, vinculacion: vinc, pagos });
}
