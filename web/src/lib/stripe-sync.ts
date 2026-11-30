import "server-only";
import type Stripe from "stripe";
import { consulta } from "@/lib/db";
import { hoyISO } from "@/lib/fecha";
import { emparejarCliente, datosCustomer } from "@/lib/stripe";

/**
 * Lógica de base de datos del lado del WEBHOOK de Stripe. No es una server action: el
 * webhook se autentica con la firma de Stripe (no con soloAdmin), así que estas
 * funciones son módulo server plano, sin guard de sesión.
 */

/**
 * Idempotencia: registra el evento y dice si HAY QUE PROCESARLO. Devuelve true cuando
 * es nuevo o cuando se insertó antes pero quedó SIN procesar (p. ej. un reintento de
 * Stripe tras un fallo nuestro); false solo si ya se procesó con éxito (procesado_en).
 */
export async function registrarEvento(ev: Stripe.Event): Promise<boolean> {
  await consulta(
    `insert into public.stripe_evento (id, tipo, payload)
     values ($1, $2, $3)
     on conflict (id) do nothing`,
    [ev.id, ev.type, JSON.stringify(ev.data?.object ?? {})],
  );
  const r = await consulta(`select procesado_en from public.stripe_evento where id = $1`, [ev.id]);
  return r.length > 0 && r[0]!.procesado_en == null;
}

export async function marcarEventoProcesado(id: string): Promise<void> {
  await consulta(`update public.stripe_evento set procesado_en = now() where id = $1`, [id]);
}

const customerIdDe = (inv: Stripe.Invoice): string | null =>
  typeof inv.customer === "string" ? inv.customer : (inv.customer?.id ?? null);

const subIdDe = (inv: Stripe.Invoice): string | null => {
  const s = (inv as unknown as { subscription?: string | { id: string } | null }).subscription;
  return typeof s === "string" ? s : (s?.id ?? null);
};

/** Datos de contacto/nombre del invoice (y si falta, del customer). */
async function contactoDeInvoice(inv: Stripe.Invoice): Promise<{ email: string | null; nombre: string | null; customerId: string | null }> {
  const customerId = customerIdDe(inv);
  let email = inv.customer_email ?? null;
  let nombre = inv.customer_name ?? null;
  if ((!email || !nombre) && customerId) {
    const d = await datosCustomer(customerId);
    email = email ?? d.email;
    nombre = nombre ?? d.nombre;
  }
  return { email, nombre, customerId };
}

/**
 * Pago exitoso de Stripe → marca la factura interna como `pagado`.
 * Match de la factura: 1) por `stripe_invoice_id` ya enlazado; 2) la recurrente del
 * mismo mes del cliente que siga pendiente. Si no hay match seguro, solo deja el enlace
 * cliente↔customer y NO fuerza ninguna factura (se verá en conciliación).
 * Si había un cobro fallido activo para ese invoice, lo cierra como `recuperado`.
 */
export async function onInvoicePagada(inv: Stripe.Invoice): Promise<void> {
  const { email, nombre, customerId } = await contactoDeInvoice(inv);
  const { clienteId } = await emparejarCliente({ customerId, email, nombre });
  const hoy = hoyISO();
  const invId = inv.id ?? null;
  const subId = subIdDe(inv);
  const mesInvoice = new Date((inv.created ?? Math.floor(Date.now() / 1000)) * 1000).toISOString().slice(0, 7);

  // 1) factura ya enlazada a este invoice
  let facturaId: number | null = null;
  if (invId) {
    const r = await consulta(`select id from public.factura_mensual where stripe_invoice_id = $1 limit 1`, [invId]);
    if (r.length) facturaId = Number(r[0]!.id);
  }
  // 2) recurrente del mes del cliente, aún pendiente
  if (!facturaId && clienteId) {
    const r = await consulta(
      `select id from public.factura_mensual
        where cliente_id = $1 and to_char(mes,'YYYY-MM') = $2
          and recurrente = true and estado not in ('pagado','anulado')
        order by id desc limit 1`,
      [clienteId, mesInvoice],
    );
    if (r.length) facturaId = Number(r[0]!.id);
  }

  if (facturaId) {
    await consulta(
      `update public.factura_mensual
          set estado = 'pagado',
              fecha_pago = coalesce(fecha_pago, $2::date),
              fecha_factura = coalesce(fecha_factura, $2::date),
              stripe_invoice_id = coalesce(stripe_invoice_id, $3),
              stripe_subscription_id = coalesce(stripe_subscription_id, $4),
              stripe_status = 'paid',
              actualizado_en = now()
        where id = $1`,
      [facturaId, hoy, invId, subId],
    );
  }

  // Cierra el cobro fallido si existía
  if (invId) {
    await consulta(
      `update public.pago_fallido
          set estado = 'recuperado', actualizado_en = now()
        where stripe_invoice_id = $1 and estado = 'activo'`,
      [invId],
    );
  }
}

/**
 * Pago fallido de Stripe → registra/incrementa el cobro fallido (dunning). Guarda el
 * `hosted_invoice_url` (enlace seguro de Stripe para actualizar tarjeta y pagar). El
 * ENVÍO de correo/WhatsApp lo hace la Fase 2 (lib/dunning); aquí solo se registra el
 * estado para que quede visible y la Fase 2 lo tome.
 * Devuelve el id del cobro fallido (para disparar el aviso).
 */
export async function onInvoiceFallida(inv: Stripe.Invoice): Promise<number | null> {
  const { email, nombre, customerId } = await contactoDeInvoice(inv);
  const { clienteId, clienteNombre } = await emparejarCliente({ customerId, email, nombre });
  const invId = inv.id ?? null;
  const subId = subIdDe(inv);
  const monto = (inv.amount_due ?? inv.total ?? 0) / 100; // Stripe usa centavos
  const moneda = (inv.currency ?? "usd").toLowerCase();
  const hosted = inv.hosted_invoice_url ?? null;
  const concepto = inv.lines?.data?.[0]?.description
    ?? (inv as unknown as { description?: string }).description
    ?? "Suscripción";

  if (!invId) return null;

  const r = await consulta(
    `insert into public.pago_fallido
       (cliente_id, cliente_nombre, stripe_invoice_id, stripe_subscription_id, concepto, monto, moneda, hosted_url, estado)
     values ($1,$2,$3,$4,$5,$6,$7,$8,'activo')
     on conflict (stripe_invoice_id) do update
       set intentos = public.pago_fallido.intentos + 1,
           ultimo_fallo = now(),
           estado = 'activo',
           hosted_url = coalesce(excluded.hosted_url, public.pago_fallido.hosted_url),
           cliente_id = coalesce(public.pago_fallido.cliente_id, excluded.cliente_id),
           actualizado_en = now()
     returning id`,
    [clienteId, clienteNombre ?? nombre, invId, subId, concepto, monto, moneda, hosted],
  );
  return r.length ? Number(r[0]!.id) : null;
}

/** Sincroniza el estado de una suscripción (para conciliación / cancelaciones). */
export async function onSuscripcionCambio(sub: Stripe.Subscription): Promise<void> {
  const subId = sub.id;
  const estado = sub.status; // active, past_due, canceled, unpaid, ...
  await consulta(
    `update public.factura_mensual set stripe_status = $2, actualizado_en = now()
      where stripe_subscription_id = $1`,
    [subId, estado],
  );
}
