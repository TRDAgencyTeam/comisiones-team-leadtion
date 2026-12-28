import "server-only";
import type Stripe from "stripe";
import { consulta } from "@/lib/db";
import { hoyISO } from "@/lib/fecha";
import { emparejarCliente, datosCustomer, getStripe, stripeConfigurado, pagosRealesCliente } from "@/lib/stripe";
import { configDunning } from "@/lib/dunning";
import { crearAvisoConciliacion } from "@/lib/avisos";
import { indiceMontoCercano, montoCoincide, tomarPago } from "@/lib/stripe-montos";

/** Descripción del cobro en Stripe (línea del invoice o descripción general). */
function descripcionInvoice(inv: Stripe.Invoice): string {
  const linea = inv.lines?.data?.[0]?.description ?? null;
  const general = (inv as unknown as { description?: string | null }).description ?? null;
  return (linea || general || "").trim();
}

/** Monto del invoice en unidades (no centavos). */
const montoInvoice = (inv: Stripe.Invoice): number => (inv.amount_due ?? inv.total ?? 0) / 100;

/**
 * ¿Es una recarga de GHL (u otro cobro que NO amerita aviso)? Las recargas salen con
 * descripción "Auto-Recharge for Subscriptions" / WhatsApp API; también se descarta por
 * monto pequeño (red de seguridad). Reglas en config_dunning (editables).
 */
function esRecarga(desc: string, monto: number, cfg: { recargaPatron: string; recargaMontoMax: number }): boolean {
  const patron = new RegExp(cfg.recargaPatron, "i");
  if (desc && patron.test(desc)) return true;
  if (monto > 0 && monto <= cfg.recargaMontoMax) return true;
  return false;
}

/** Texto amigable (español) del motivo del rechazo, por código de Stripe. */
const MOTIVOS: Record<string, string> = {
  insufficient_funds: "parece que tu tarjeta no tiene fondos suficientes",
  expired_card: "tu tarjeta está vencida",
  incorrect_cvc: "el código de seguridad (CVC) no coincide",
  invalid_cvc: "el código de seguridad (CVC) no es válido",
  incorrect_number: "el número de la tarjeta es incorrecto",
  invalid_expiry_month: "la fecha de vencimiento de la tarjeta no es válida",
  invalid_expiry_year: "la fecha de vencimiento de la tarjeta no es válida",
  card_declined: "tu banco rechazó el cobro",
  do_not_honor: "tu banco rechazó el cobro",
  generic_decline: "tu banco rechazó el cobro",
  transaction_not_allowed: "tu banco no permitió esta transacción",
  card_not_supported: "tu tarjeta no admite este tipo de cobro",
  currency_not_supported: "tu tarjeta no admite esta moneda",
  processing_error: "hubo un problema temporal al procesar el pago",
  try_again_later: "hubo un problema temporal; se puede reintentar en un momento",
  authentication_required: "tu banco pidió una verificación adicional",
  // Casos delicados → mensaje neutro, sin alarmar.
  lost_card: "hubo un problema con tu tarjeta",
  stolen_card: "hubo un problema con tu tarjeta",
  fraudulent: "hubo un problema con tu tarjeta",
  pickup_card: "hubo un problema con tu tarjeta",
};

const textoMotivo = (codigo: string | null): string =>
  (codigo && MOTIVOS[codigo]) || "no se pudo procesar el pago con tu tarjeta";

/**
 * Motivo del rechazo (best-effort). En la API nueva de Stripe (Basil) el invoice del
 * webhook YA NO trae `payment_intent`/`charge`, así que si no viene en el payload se
 * re-lee el invoice expandiendo el pago para llegar al PaymentIntent y su last_payment_error.
 */
async function motivoRechazo(inv: Stripe.Invoice): Promise<{ codigo: string | null; texto: string | null }> {
  const leerDePI = (pi: Stripe.PaymentIntent | null | undefined): { codigo: string | null; texto: string | null } | null => {
    const err = pi?.last_payment_error;
    if (!err) return null;
    const codigo = err.decline_code || err.code || null;
    return { codigo, texto: textoMotivo(codigo) };
  };
  try {
    const anyInv = inv as unknown as {
      payment_intent?: string | { id: string } | null;
      payments?: { data?: Array<{ payment?: { payment_intent?: string }; payment_intent?: string }> };
    };
    let piId: string | null =
      typeof anyInv.payment_intent === "string" ? anyInv.payment_intent : (anyInv.payment_intent?.id ?? null);
    if (!piId && Array.isArray(anyInv.payments?.data) && anyInv.payments!.data!.length) {
      const last = anyInv.payments!.data![anyInv.payments!.data!.length - 1];
      piId = last?.payment?.payment_intent ?? last?.payment_intent ?? null;
    }

    // Basil: nada en el payload → re-lee el invoice expandiendo el pago hasta el PaymentIntent.
    if (!piId && inv.id) {
      try {
        const full = await getStripe().invoices.retrieve(inv.id, { expand: ["payments.data.payment.payment_intent"] });
        const data = (full as unknown as { payments?: { data?: Array<{ payment?: { payment_intent?: unknown } }> } }).payments?.data ?? [];
        for (const p of data) {
          const pi = p?.payment?.payment_intent;
          const hit = leerDePI(pi as Stripe.PaymentIntent | null);
          if (hit) return hit;
          if (typeof pi === "string" && !piId) piId = pi;
        }
      } catch {
        // expand no soportado o sin permiso: cae al retrieve directo de abajo
      }
    }

    if (!piId) return { codigo: null, texto: null };
    const pi = await getStripe().paymentIntents.retrieve(piId);
    return leerDePI(pi) ?? { codigo: null, texto: null };
  } catch {
    return { codigo: null, texto: null };
  }
}

/** Todas las líneas del invoice (no solo la primera), para el concepto de respaldo. */
function lineasInvoice(inv: Stripe.Invoice): string {
  const ls = (inv.lines?.data ?? []).map((l) => (l.description ?? "").trim()).filter(Boolean);
  return ls.length ? ls.join(" + ") : descripcionInvoice(inv);
}

// Servicios de agencia (TRD) en el nombre de la factura de la plataforma.
const SERV_AGENCIA = /marketing|meta ads|\bads\b|pauta|campañ|campan|publicidad|anuncio|social media|grabaci|contenido|edici[oó]n/i;

/**
 * Clasifica un cobro de Stripe SEGÚN FACTURACIÓN (nunca adivina):
 *  - Sin cliente emparejado → marca null / categoría "revisar": NO se avisa al cliente.
 *  - Con cliente → TRD si el cliente es agencia O su factura del mes es de marketing;
 *    si no, Leadtion. Si tiene ambas cosas, gana agencia.
 *  - Concepto = nombre del servicio en su factura del mes (la más cercana al monto);
 *    si no hay factura, todas las líneas del invoice de Stripe.
 */
export async function clasificarCobro(
  clienteId: number | null,
  mes: string,            // YYYY-MM del invoice
  monto: number,
  conceptoStripe: string,
): Promise<{ categoria: "leadtion" | "agencia" | "revisar"; marca: "leadtion" | "trd" | null; concepto: string }> {
  if (!clienteId) return { categoria: "revisar", marca: null, concepto: conceptoStripe };
  const [cli, fac] = await Promise.all([
    consulta(`select coalesce(es_agencia,false) es_agencia from public.clientes where id = $1`, [clienteId]),
    consulta(
      `select servicios, coalesce(facturado,0)::float facturado
         from public.factura_mensual
        where cliente_id = $1 and to_char(mes,'YYYY-MM') = $2 and estado <> 'anulado'
          and coalesce(servicios,'') <> ''
        order by abs(coalesce(facturado,0) - $3), id desc limit 1`,
      [clienteId, mes, monto],
    ),
  ]);
  const esAgencia = Boolean((cli[0] as Record<string, unknown> | undefined)?.es_agencia);
  const servicios = String((fac[0] as Record<string, unknown> | undefined)?.servicios ?? "").trim();
  const trd = esAgencia || (servicios !== "" && SERV_AGENCIA.test(servicios));
  return {
    categoria: trd ? "agencia" : "leadtion",
    marca: trd ? "trd" : "leadtion",
    concepto: servicios || conceptoStripe,
  };
}

/** Recalcula marca/concepto de un cobro fallido ya guardado (p. ej. tras asignarle el cliente a mano). */
export async function reclasificarPagoFallido(id: number): Promise<void> {
  const r = await consulta(
    `select cliente_id, coalesce(monto,0)::float monto, coalesce(descripcion, concepto, '') descripcion,
            to_char(coalesce(primer_fallo, now()),'YYYY-MM') mes
       from public.pago_fallido where id = $1`,
    [id],
  );
  const p = r[0] as Record<string, unknown> | undefined;
  if (!p) return;
  const k = await clasificarCobro(
    p.cliente_id != null ? Number(p.cliente_id) : null, String(p.mes), Number(p.monto), String(p.descripcion),
  );
  await consulta(
    `update public.pago_fallido set marca = $2, categoria = $3, concepto = $4, actualizado_en = now() where id = $1`,
    [id, k.marca, k.categoria, k.concepto],
  );
}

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

/** Contacto DIRECTO de Stripe (correo, nombre, teléfono) del invoice y, si falta, del customer. */
async function contactoDeInvoice(inv: Stripe.Invoice): Promise<{ email: string | null; nombre: string | null; telefono: string | null; customerId: string | null }> {
  const customerId = customerIdDe(inv);
  let email = inv.customer_email ?? null;
  let nombre = inv.customer_name ?? null;
  let telefono = (inv.customer_phone as string | null) ?? null;
  // Completa desde el customer lo que el invoice no traiga (siempre que haya algo que falte).
  if ((!email || !nombre || !telefono) && customerId) {
    const d = await datosCustomer(customerId);
    email = email ?? d.email;
    nombre = nombre ?? d.nombre;
    telefono = telefono ?? d.telefono;
  }
  return { email, nombre, telefono, customerId };
}

/**
 * Pago exitoso de Stripe → marca la factura interna como `pagado`.
 * Match de la factura: 1) por `stripe_invoice_id` ya enlazado; 2) la recurrente del
 * mismo mes del cliente que siga pendiente y cuyo MONTO coincida con lo pagado (un cobro
 * de soporte de $87 no cierra la de marketing). Si no hay match seguro, solo deja el enlace
 * cliente↔customer y NO fuerza ninguna factura (se verá en conciliación).
 * Si había un cobro fallido activo para ese invoice, lo cierra como `recuperado`.
 */
export async function onInvoicePagada(inv: Stripe.Invoice): Promise<void> {
  const { email, nombre, customerId } = await contactoDeInvoice(inv);
  const { clienteId } = await emparejarCliente({ customerId, email, nombre });
  // Recarga GHL: no toca facturas internas (evita marcar por error una recurrente del mes).
  const cfg = await configDunning();
  if (esRecarga(descripcionInvoice(inv), montoInvoice(inv), cfg)) return;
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
  // 2) recurrente del mes del cliente, aún pendiente y del mismo monto (la más cercana)
  if (!facturaId && clienteId) {
    const r = await consulta(
      `select id, coalesce(facturado,0)::float facturado from public.factura_mensual
        where cliente_id = $1 and to_char(mes,'YYYY-MM') = $2 and entidad = 'LLC'
          and recurrente = true and estado not in ('pagado','anulado')
        order by id desc`,
      [clienteId, mesInvoice],
    );
    const pagado = (inv.amount_paid || inv.total || 0) / 100;
    const candidatas = (r as Record<string, unknown>[])
      .map((f) => ({ id: Number(f.id), dif: Math.abs(Number(f.facturado) - pagado), ok: montoCoincide(pagado, Number(f.facturado)) }))
      .filter((f) => f.ok)
      .sort((a, b) => a.dif - b.dif);
    if (candidatas.length) facturaId = candidatas[0]!.id;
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
  const invId = inv.id ?? null;
  if (!invId) return null;
  const cfg = await configDunning();
  const desc = descripcionInvoice(inv);
  const monto = montoInvoice(inv);
  // Recarga GHL (u otro cobro ambiguo ≤ tope): NO genera aviso.
  if (esRecarga(desc, monto, cfg)) return null;

  const { email, nombre, telefono, customerId } = await contactoDeInvoice(inv);
  const { clienteId, clienteNombre } = await emparejarCliente({ customerId, email, nombre });
  const subId = subIdDe(inv);
  const moneda = (inv.currency ?? "usd").toLowerCase();
  const hosted = inv.hosted_invoice_url ?? null;
  const lineas = lineasInvoice(inv) || "Suscripción";
  const mesInvoice = new Date((inv.created ?? Math.floor(Date.now() / 1000)) * 1000).toISOString().slice(0, 7);
  const { categoria, marca, concepto } = await clasificarCobro(clienteId, mesInvoice, monto, lineas);
  const motivo = await motivoRechazo(inv);

  // El contacto (correo/teléfono/nombre) se guarda DIRECTO de Stripe: es la fuente de
  // verdad para enviar los avisos, sin depender de que el cliente tenga correo en la plataforma.
  const r = await consulta(
    `insert into public.pago_fallido
       (cliente_id, cliente_nombre, email, telefono, stripe_invoice_id, stripe_subscription_id, concepto, monto, moneda,
        hosted_url, estado, categoria, marca, descripcion, motivo_codigo, motivo_texto)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'activo',$11,$12,$13,$14,$15)
     on conflict (stripe_invoice_id) do update
       set intentos = public.pago_fallido.intentos + 1,
           ultimo_fallo = now(),
           estado = 'activo',
           email = coalesce(excluded.email, public.pago_fallido.email),
           telefono = coalesce(excluded.telefono, public.pago_fallido.telefono),
           cliente_nombre = coalesce(excluded.cliente_nombre, public.pago_fallido.cliente_nombre),
           hosted_url = coalesce(excluded.hosted_url, public.pago_fallido.hosted_url),
           cliente_id = coalesce(public.pago_fallido.cliente_id, excluded.cliente_id),
           -- Si este reintento no logró emparejar cliente, conserva la clasificación previa.
           categoria = case when excluded.cliente_id is not null or public.pago_fallido.cliente_id is null then excluded.categoria else public.pago_fallido.categoria end,
           marca     = case when excluded.cliente_id is not null or public.pago_fallido.cliente_id is null then excluded.marca     else public.pago_fallido.marca end,
           concepto  = case when excluded.cliente_id is not null or public.pago_fallido.cliente_id is null then excluded.concepto  else public.pago_fallido.concepto end,
           descripcion = excluded.descripcion,
           motivo_codigo = coalesce(excluded.motivo_codigo, public.pago_fallido.motivo_codigo),
           motivo_texto  = coalesce(excluded.motivo_texto,  public.pago_fallido.motivo_texto),
           actualizado_en = now()
     returning id`,
    [clienteId, clienteNombre ?? nombre, email, telefono, invId, subId, concepto, monto, moneda,
     hosted, categoria, marca, lineas, motivo.codigo, motivo.texto],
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

export interface FilaSync { facturaId: number; nombre: string; facturado: number; pagoStripe: number | null; marcada: boolean; nota: string }
export interface ResultadoSyncPagos { revisadas: number; marcadas: number; detalle: FilaSync[] }

/**
 * RECONCILIACIÓN (bajo demanda): lee los pagos reales de Stripe del mes y marca como
 * "pagado" las facturas LLC/USD pendientes cuyo cliente YA pagó en Stripe ese mes (monto
 * ≈ el facturado). Complementa el webhook (que actúa en vivo para pagos futuros): sirve
 * para clientes que ya pagaron antes de activar el webhook, o para re-sincronizar.
 * Solo LEE de Stripe y marca pagado en la plataforma; nunca cobra ni toca Stripe.
 */
export async function sincronizarPagosStripe(mes: string): Promise<ResultadoSyncPagos> {
  if (!stripeConfigurado() || !/^\d{4}-\d{2}$/.test(mes)) return { revisadas: 0, marcadas: 0, detalle: [] };
  const facturas = await consulta(
    `select f.id, f.cliente_id, f.facturado::float facturado, c.stripe_customer_id, c.email, c.nombre
       from public.factura_mensual f
       join public.clientes c on c.id = f.cliente_id
      where to_char(f.mes,'YYYY-MM') = $1
        and f.entidad = 'LLC'
        and f.estado in ('por_facturar','facturado','por_confirmar')
        and coalesce(f.facturado,0) > 0
        and c.stripe_customer_id is not null
      order by c.nombre`,
    [mes],
  );
  const cfg = await configDunning();
  const hoy = hoyISO();
  const detalle: FilaSync[] = [];
  let marcadas = 0;

  // Cobros del mes aún sin asignar, por cliente: se comparan UNO A UNO con cada factura
  // (no la suma del mes) y se retiran al usarlos, para que un cobro no cierre dos facturas.
  const libres = new Map<number, number[]>();
  const cobrosLibres = async (clienteId: number, customerId: string, email: string | null): Promise<number[]> => {
    const ya = libres.get(clienteId);
    if (ya) return ya;
    const { meses } = await pagosRealesCliente(customerId, cfg.recargaMontoMax, cfg.recargaPatron, email);
    const cobros = [...(meses.find((m) => m.mes === mes)?.cobros ?? [])];
    // Descarta los cobros que ya cerraron otra factura de este mes.
    const pagadas = await consulta(
      `select facturado::float facturado from public.factura_mensual
        where cliente_id = $1 and to_char(mes,'YYYY-MM') = $2 and entidad = 'LLC' and estado = 'pagado'
          and (stripe_status = 'paid' or lower(coalesce(medio,'')) = 'stripe')`,
      [clienteId, mes],
    );
    for (const p of pagadas as Record<string, unknown>[]) {
      const i = indiceMontoCercano(cobros, Number(p.facturado ?? 0));
      if (i >= 0) cobros.splice(i, 1);
    }
    libres.set(clienteId, cobros);
    return cobros;
  };

  for (const f of facturas as Record<string, unknown>[]) {
    const facturaId = Number(f.id);
    const nombre = String(f.nombre ?? "—");
    const facturado = Number(f.facturado ?? 0);
    const customerId = String(f.stripe_customer_id);
    const email = (f.email as string) ?? null;
    let pagoStripe: number | null = null;
    let marcada = false;
    let nota = "";
    try {
      const cobros = await cobrosLibres(Number(f.cliente_id), customerId, email);
      if (!cobros.length) {
        nota = "sin pago en Stripe por asignar este mes";
      } else {
        const vistos = cobros.map((m) => `$${m}`).join(" + ");
        pagoStripe = tomarPago(cobros, facturado);
        if (pagoStripe != null) {
          await consulta(
            `update public.factura_mensual
                set estado = 'pagado',
                    fecha_pago = coalesce(fecha_pago, $2::date),
                    fecha_factura = coalesce(fecha_factura, $2::date),
                    stripe_status = 'paid',
                    medio = coalesce(medio, 'stripe'),
                    actualizado_en = now()
              where id = $1`,
            [facturaId, hoy],
          );
          marcada = true;
          marcadas++;
          nota = "pagada en Stripe";
        } else {
          nota = `Stripe ${vistos} ≠ factura $${facturado} (revisar)`;
        }
      }
    } catch {
      nota = "error leyendo Stripe";
    }
    detalle.push({ facturaId, nombre, facturado, pagoStripe, marcada, nota });
  }

  return { revisadas: (facturas as unknown[]).length, marcadas, detalle };
}

/** Mes anterior a un "YYYY-MM". */
function mesAnterior(mes: string): string {
  const [y, m] = mes.split("-").map(Number);
  const d = new Date(Date.UTC(y!, m! - 2, 1)); // m-1 es el mes actual (0-index) → -2 es el anterior
  return d.toISOString().slice(0, 7);
}

export interface ResultadoConciliacionAuto {
  meses: string[];
  revisadas: number;
  marcadas: number;
  nombres: string[];
}

/**
 * CONCILIACIÓN AUTOMÁTICA (cron diario). Red de seguridad del webhook: barre Stripe y
 * marca "pagado" las facturas LLC pendientes que YA se pagaron pero que el webhook no
 * alcanzó a marcar (endpoint caído, evento perdido, pago anterior a la conexión).
 * Revisa el mes en curso y el anterior (pagos cerca del cambio de mes). Si marca algo,
 * deja un aviso en la campanita para que Mauro sepa que el tiempo real corrigió un hueco.
 */
export async function conciliarPagosAuto(mesActual: string): Promise<ResultadoConciliacionAuto> {
  const meses = [mesActual, mesAnterior(mesActual)];
  let revisadas = 0;
  let marcadas = 0;
  const nombres: string[] = [];
  for (const mes of meses) {
    const r = await sincronizarPagosStripe(mes);
    revisadas += r.revisadas;
    marcadas += r.marcadas;
    for (const d of r.detalle) if (d.marcada) nombres.push(d.nombre);
  }
  if (marcadas > 0) {
    const lista = nombres.slice(0, 6).join(", ") + (nombres.length > 6 ? `, +${nombres.length - 6} más` : "");
    await crearAvisoConciliacion(
      `Conciliación Stripe · ${marcadas} ${marcadas === 1 ? "pago marcado" : "pagos marcados"}`,
      `Se marcaron como pagadas facturas que Stripe ya había cobrado: ${lista}`,
    );
  }
  return { meses, revisadas, marcadas, nombres };
}
