import "server-only";
import Stripe from "stripe";
import { consulta } from "@/lib/db";

/**
 * Integración con Stripe — SOLO lectura/recepción (nunca cobra tarjetas ni guarda
 * datos de tarjeta). Config por variables de entorno (NUNCA en el código):
 *   STRIPE_SECRET_KEY      → clave secreta (sk_live_... / sk_test_...), server-only.
 *   STRIPE_WEBHOOK_SECRET  → secreto para verificar la firma del webhook (whsec_...).
 *
 * Si falta la clave, `getStripe()` lanza un error claro; `stripeConfigurado()` deja
 * que el resto de la app siga funcionando sin reventar.
 */

declare global {
  // eslint-disable-next-line no-var
  var _stripe: Stripe | undefined;
}

export function stripeConfigurado(): boolean {
  return !!process.env.STRIPE_SECRET_KEY;
}

export function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new Error(
      "Stripe no configurado: falta STRIPE_SECRET_KEY en las variables de entorno.",
    );
  }
  if (!global._stripe) {
    global._stripe = new Stripe(key, { maxNetworkRetries: 2 });
  }
  return global._stripe;
}

export interface ClienteEnlazado {
  clienteId: number | null;
  clienteNombre: string | null;
}

/**
 * Resuelve el cliente del maestro (`clientes`) a partir de los datos de Stripe y, si lo
 * encuentra, guarda el enlace `stripe_customer_id` para futuros eventos. Prioridad:
 *   1) por `stripe_customer_id` ya guardado;
 *   2) por correo (insensible a mayúsculas);
 *   3) por nombre (insensible a acentos/mayúsculas, mismo translate que usa analizarCierre).
 * Al emparejar, completa el `stripe_customer_id` y el `email` si estaban vacíos.
 */
export async function emparejarCliente(datos: {
  customerId?: string | null;
  email?: string | null;
  nombre?: string | null;
}): Promise<ClienteEnlazado> {
  const customerId = (datos.customerId ?? "").trim() || null;
  const email = (datos.email ?? "").trim().toLowerCase() || null;
  const nombre = (datos.nombre ?? "").trim() || null;

  const tomar = (rows: Record<string, unknown>[]): ClienteEnlazado | null =>
    rows.length ? { clienteId: Number(rows[0]!.id), clienteNombre: String(rows[0]!.nombre) } : null;

  // 1) por customer id ya enlazado
  if (customerId) {
    const r = await consulta(`select id, nombre from public.clientes where stripe_customer_id = $1 limit 1`, [customerId]);
    const hit = tomar(r);
    if (hit) return hit;
  }

  // 2) por correo
  let encontrado: ClienteEnlazado | null = null;
  if (email) {
    const r = await consulta(`select id, nombre from public.clientes where lower(email) = $1 order by id limit 1`, [email]);
    encontrado = tomar(r);
  }

  // 3) por nombre (sin acentos)
  if (!encontrado && nombre) {
    const r = await consulta(
      `select id, nombre from public.clientes
        where translate(lower(trim(nombre)), 'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunAEIOUUN')
            = translate(lower(trim($1)),     'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunAEIOUUN')
        order by id limit 1`,
      [nombre],
    );
    encontrado = tomar(r);
  }

  // 4) por nombre normalizado (sin sufijos "PA", "LLC", "Real Estate"…), solo si el
  //    match es ÚNICO. Ej.: Stripe "Andrea Hidalgo PA" ↔ plataforma "Andrea Hidalgo".
  if (!encontrado && nombre) {
    const todos = await consulta(`select id, nombre from public.clientes`);
    const hit = mejorCliente(nombre, (todos as Record<string, unknown>[]).map((c) => ({ id: Number(c.id), nombre: String(c.nombre) })));
    if (hit) encontrado = { clienteId: hit.id, clienteNombre: hit.nombre };
  }

  // Guarda el enlace descubierto para la próxima vez (no pisa datos existentes).
  if (encontrado && (customerId || email)) {
    await consulta(
      `update public.clientes
          set stripe_customer_id = coalesce(stripe_customer_id, $2),
              email = coalesce(email, $3)
        where id = $1`,
      [encontrado.clienteId, customerId, email],
    );
  }

  return encontrado ?? { clienteId: null, clienteNombre: nombre };
}

// ──────────────────────────────────────────────────────────────────────────────
// Normalización de nombres para emparejar Stripe ↔ plataforma.
// Los customers de Stripe suelen venir como "Nombre Apellido Real Estate LLC",
// "Camia LLC", "BMGH Services", etc. Quitamos sufijos corporativos, acentos y
// colapsamos b/v (typos comunes: Sandobal/Sandoval) para comparar por palabras.
// ──────────────────────────────────────────────────────────────────────────────

const SUFIJOS_CORP = /\b(llc|inc|incorporated|corp|corporation|co|ltd|ltda|sas|sa|pllc|pa|realty|realtor|realtors|real\s*estate|properties|property|propiedades|services|service|group|grupo|team|agency|agencia|investments|investment|enterprises|enterprise|holdings|solutions|consulting|marketing|digital|international|usa|llc\.?)\b/g;

/** Nombre normalizado: minúsculas, sin acentos, sin sufijos corporativos, b→v. */
export function normalizarNombre(s: string | null | undefined): string {
  return (s ?? "")
    .toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")  // quita acentos
    .replace(/[.,&/()\-_]/g, " ")
    .replace(SUFIJOS_CORP, " ")
    .replace(/\bb\b/g, "v").replace(/b/g, "v")          // colapsa b→v (Sandobal=Sandoval)
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Palabras significativas del nombre (>=3 letras), para match por intersección. */
export function tokensNombre(s: string | null | undefined): Set<string> {
  return new Set(normalizarNombre(s).split(" ").filter((t) => t.length >= 3));
}

/**
 * Elige el mejor cliente para un nombre de Stripe entre una lista de candidatos.
 * Confiado (devuelve match) cuando: el nombre normalizado coincide exacto, o
 * comparten >=2 palabras significativas — y ese match es ÚNICO (si empatan varios,
 * devuelve null para que se resuelva a mano y no enlazar mal).
 */
export function mejorCliente(
  nombreStripe: string | null | undefined,
  candidatos: { id: number; nombre: string }[],
): { id: number; nombre: string } | null {
  const norm = normalizarNombre(nombreStripe);
  if (!norm) return null;
  const toks = tokensNombre(nombreStripe);
  let mejor: { id: number; nombre: string } | null = null;
  let mejorPuntaje = 0;
  let empate = false;
  for (const c of candidatos) {
    const cNorm = normalizarNombre(c.nombre);
    let puntaje = 0;
    if (cNorm && cNorm === norm) puntaje = 100;
    else {
      const cToks = tokensNombre(c.nombre);
      let comunes = 0;
      for (const t of toks) if (cToks.has(t)) comunes++;
      if (comunes >= 2) puntaje = 10 + comunes;
    }
    if (puntaje === 0) continue;
    if (puntaje > mejorPuntaje) { mejorPuntaje = puntaje; mejor = { id: c.id, nombre: c.nombre }; empate = false; }
    else if (puntaje === mejorPuntaje) empate = true;
  }
  return mejor && !empate ? mejor : null;
}

/** Correo + nombre + teléfono del customer de Stripe (fuente de contacto para avisos). */
export async function datosCustomer(customerId: string): Promise<{ email: string | null; nombre: string | null; telefono: string | null }> {
  try {
    const c = await getStripe().customers.retrieve(customerId);
    if (c && !("deleted" in c && c.deleted)) {
      const cust = c as Stripe.Customer;
      return { email: cust.email ?? null, nombre: cust.name ?? null, telefono: cust.phone ?? null };
    }
  } catch {
    // ignora: si no se puede leer, se empareja con lo que venga en el invoice
  }
  return { email: null, nombre: null, telefono: null };
}

export interface SuscripcionStripe {
  id: string;
  customerId: string | null;
  email: string | null;
  nombre: string | null;
  estado: string;          // active | past_due | unpaid | trialing | canceled | ...
  montoMensualUsd: number;  // normalizado a mensual (año → /12)
  moneda: string;
  descripcion: string | null;
  cancelAtPeriodEnd: boolean;
}

export interface CustomerStripe {
  customerId: string;
  email: string | null;
  nombre: string | null;
}

/**
 * Lista TODOS los customers de Stripe (tengan o no suscripción). Necesario porque
 * muchos clientes (agencia, pagos por factura única como Alejandro Méndez) existen
 * como customer pero NO tienen suscripción, así que no salen en `listarSuscripciones`.
 */
export async function listarCustomers(limite = 100): Promise<CustomerStripe[]> {
  const s = getStripe();
  const out: CustomerStripe[] = [];
  let startingAfter: string | undefined;
  for (let pagina = 0; pagina < 10; pagina++) { // tope de seguridad (hasta 1000)
    const res = await s.customers.list({
      limit: Math.min(limite, 100),
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    for (const c of res.data) {
      if ("deleted" in c && c.deleted) continue;
      out.push({ customerId: c.id, email: c.email ?? null, nombre: c.name ?? null });
    }
    if (!res.has_more) break;
    startingAfter = res.data.at(-1)?.id;
  }
  return out;
}

const intervaloAMes = (interval: string | undefined, count: number | undefined): number => {
  const n = count && count > 0 ? count : 1;
  if (interval === "year") return 1 / (12 * n);
  if (interval === "week") return (52 / 12) / n;
  if (interval === "day") return (365 / 12) / n;
  return 1 / n; // month
};

export interface PagoRealMes { mes: string; monto: number; detalle: string; cobros: number[] }

/**
 * Reúne TODOS los cargos reales de un cliente, deduplicados por id, desde 3 fuentes:
 *   1) cargos pegados a su customer id;
 *   2) cargos de OTROS customers con el mismo correo (checkout invitado que creó customer);
 *   3) cargos "invitado" sin customer, cruzados por correo vía Search API.
 * Cada fuente va en su try/catch: si una falla (p. ej. Search no soporta el campo),
 * se usan las demás. Así se capturan pagos como el inicial de reactivación ($497) que
 * Stripe muestra como "Pago relacionado como invitado" y no cuelga del customer.
 *
 * Los correos para las fuentes 2 y 3 se toman de la UNIÓN de: el correo que venga de la
 * plataforma + el correo del PROPIO customer en Stripe. Esto es clave cuando la plataforma
 * no tiene correo ("sin correo"): Stripe sí lo tiene en la ficha del cliente, así que el
 * pago "invitado" se captura igual sin depender del dato interno.
 */
async function cargosCrudosCliente(
  s: Stripe, customerId: string, email?: string | null,
): Promise<Stripe.Charge[]> {
  const porId = new Map<string, Stripe.Charge>();
  const agregar = (chs: Stripe.Charge[]) => { for (const ch of chs) porId.set(ch.id, ch); };
  const listarPorCustomer = async (cid: string) => {
    let startingAfter: string | undefined;
    for (let pagina = 0; pagina < 10; pagina++) {
      const res = await s.charges.list({ customer: cid, limit: 100, ...(startingAfter ? { starting_after: startingAfter } : {}) });
      agregar(res.data);
      if (!res.has_more || res.data.length === 0) break;
      startingAfter = res.data[res.data.length - 1]!.id;
    }
  };
  // 1) cargos del customer
  try { await listarPorCustomer(customerId); } catch { /* sigue con las demás fuentes */ }

  // Reúne correos: el de la plataforma + el del propio customer en Stripe.
  const correos = new Set<string>();
  const anadirCorreo = (e?: string | null) => { const c = (e ?? "").trim().toLowerCase(); if (c) correos.add(c); };
  anadirCorreo(email);
  try {
    const c = await s.customers.retrieve(customerId);
    if (c && !("deleted" in c && c.deleted)) anadirCorreo((c as Stripe.Customer).email);
  } catch { /* si no se puede leer el customer, usa el correo que venga (si viene) */ }

  for (const correo of correos) {
    // 2) otros customers con el mismo correo
    try {
      const custs = await s.customers.list({ email: correo, limit: 100 });
      for (const c of custs.data) {
        if (c.id === customerId) continue;
        try { await listarPorCustomer(c.id); } catch { /* ignora ese customer */ }
      }
    } catch { /* ignora */ }
    // 3) cargos "invitado" por correo (Search API; probamos varios campos por si uno no está soportado)
    for (const campo of ["billing_details.email", "receipt_email"]) {
      try {
        let page: string | undefined;
        for (let i = 0; i < 5; i++) {
          const res = await s.charges.search({ query: `${campo}:"${correo}"`, limit: 100, ...(page ? { page } : {}) });
          agregar(res.data);
          if (!res.has_more || !res.next_page) break;
          page = res.next_page;
        }
      } catch { /* ese campo no está soportado por Search: se omite */ }
    }
  }
  return [...porId.values()];
}

/**
 * Pagos REALES de un cliente en Stripe, agrupados por mes (solo cobros exitosos).
 * EXCLUYE las auto-recargas de API WhatsApp (<= recargaMax o patrón) y las
 * verificaciones 3DS/tarjeta (<= $1). Devuelve los pagos de productos reales
 * (membresía, reactivación, agente IA, etc.) para reconstruir el historial.
 * `email` permite capturar pagos "invitado" que no cuelgan del customer (ver arriba).
 */
export async function pagosRealesCliente(
  customerId: string,
  recargaMax = 15,
  recargaPatron?: string | null,
  email?: string | null,
): Promise<{ meses: PagoRealMes[]; total: number }> {
  const s = getStripe();
  let recargaRe: RegExp | null = null;
  try { if (recargaPatron) recargaRe = new RegExp(recargaPatron, "i"); } catch { recargaRe = null; }
  const limpiar = (d: string) => d.replace(/^\s*\d+\s*[×x]\s*/i, "").replace(/\s*\(at\s+\$?[\d.,]+\s*\/\s*\w+\)/i, "").trim();
  const porMes = new Map<string, { monto: number; conceptos: Set<string>; cobros: number[] }>();
  let cargos: Stripe.Charge[];
  try {
    cargos = await cargosCrudosCliente(s, customerId, email);
  } catch {
    return { meses: [], total: 0 };
  }
  for (const ch of cargos) {
    if (ch.status !== "succeeded" || !ch.paid || ch.refunded) continue;
    const monto = (ch.amount_captured || ch.amount || 0) / 100;
    const desc = ch.description || "";
    if (monto <= 1) continue;                                   // verificación 3DS / tarjeta
    if (monto <= recargaMax) continue;                          // auto-recarga API ($10/$12)
    if (recargaRe && desc && recargaRe.test(desc.toLowerCase())) continue;
    const mes = new Date(ch.created * 1000).toISOString().slice(0, 7);
    const cur = porMes.get(mes) ?? { monto: 0, conceptos: new Set<string>(), cobros: [] };
    cur.monto += monto;
    cur.cobros.push(monto);
    if (desc) cur.conceptos.add(limpiar(desc));
    porMes.set(mes, cur);
  }
  const meses = [...porMes.entries()]
    .map(([mes, v]) => ({ mes, monto: Math.round(v.monto * 100) / 100, detalle: [...v.conceptos].join(", "), cobros: v.cobros }))
    .sort((a, b) => a.mes.localeCompare(b.mes));
  return { meses, total: Math.round(meses.reduce((t, m) => t + m.monto, 0) * 100) / 100 };
}

// ──────────────────────────────────────────────────────────────────────────────
// Diagnóstico (solo lectura): para un customer, muestra QUÉ devuelve cada fuente de
// cargos y si alguna falla, SIN tragarse los errores. Sirve para entender por qué un
// pago "invitado" (p. ej. el $497 de reactivación) no aparece: correo distinto en el
// cargo, Search API no soportada/erroba, o el cargo no cuelga por ningún lado.
// ──────────────────────────────────────────────────────────────────────────────

export interface CargoDiag {
  id: string; monto: number; creado: string; estado: string; pagado: boolean; reembolsado: boolean;
  billingEmail: string | null; receiptEmail: string | null; customer: string | null; desc: string | null;
}
export interface FuenteDiag { ok: boolean; error: string | null; n: number; cargos: CargoDiag[] }
export interface DiagnosticoStripe {
  configurado: boolean;
  customerId: string;
  emailPlataforma: string | null;
  emailStripe: string | null;
  correosUsados: string[];
  porCustomer: FuenteDiag;
  otrosCustomers: FuenteDiag & { nCustomers: number };
  searchBilling: FuenteDiag;
  searchReceipt: FuenteDiag;
}

const aDiag = (ch: Stripe.Charge): CargoDiag => ({
  id: ch.id,
  monto: (ch.amount_captured || ch.amount || 0) / 100,
  creado: new Date(ch.created * 1000).toISOString().slice(0, 10),
  estado: ch.status,
  pagado: !!ch.paid,
  reembolsado: !!ch.refunded,
  billingEmail: ch.billing_details?.email ?? null,
  receiptEmail: ch.receipt_email ?? null,
  customer: typeof ch.customer === "string" ? ch.customer : (ch.customer?.id ?? null),
  desc: ch.description ?? null,
});

/** Diagnóstico por customer: qué cargos ve cada fuente y qué errores da (sin tragarlos). */
export async function diagnosticoStripeCliente(
  customerId: string, emailPlataforma?: string | null,
): Promise<DiagnosticoStripe> {
  const base: DiagnosticoStripe = {
    configurado: stripeConfigurado(), customerId,
    emailPlataforma: emailPlataforma ?? null, emailStripe: null, correosUsados: [],
    porCustomer: { ok: false, error: null, n: 0, cargos: [] },
    otrosCustomers: { ok: false, error: null, n: 0, cargos: [], nCustomers: 0 },
    searchBilling: { ok: false, error: null, n: 0, cargos: [] },
    searchReceipt: { ok: false, error: null, n: 0, cargos: [] },
  };
  if (!base.configurado) return base;
  const s = getStripe();
  const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

  // Correo del propio customer en Stripe
  try {
    const c = await s.customers.retrieve(customerId);
    if (c && !("deleted" in c && c.deleted)) base.emailStripe = (c as Stripe.Customer).email ?? null;
  } catch (e) { void msg(e); }

  const correos = new Set<string>();
  for (const e of [emailPlataforma, base.emailStripe]) { const c = (e ?? "").trim().toLowerCase(); if (c) correos.add(c); }
  base.correosUsados = [...correos];

  // 1) cargos del customer
  try {
    const res = await s.charges.list({ customer: customerId, limit: 100 });
    base.porCustomer = { ok: true, error: null, n: res.data.length, cargos: res.data.map(aDiag) };
  } catch (e) { base.porCustomer.error = msg(e); }

  // 2) otros customers con el mismo correo
  try {
    let nCustomers = 0; const cargos: CargoDiag[] = [];
    for (const correo of correos) {
      const custs = await s.customers.list({ email: correo, limit: 100 });
      for (const c of custs.data) {
        if (c.id === customerId) continue;
        nCustomers++;
        const res = await s.charges.list({ customer: c.id, limit: 100 });
        cargos.push(...res.data.map(aDiag));
      }
    }
    base.otrosCustomers = { ok: true, error: null, n: cargos.length, cargos, nCustomers };
  } catch (e) { base.otrosCustomers.error = msg(e); }

  // 3a) Search por billing_details.email
  try {
    const cargos: CargoDiag[] = [];
    for (const correo of correos) {
      const res = await s.charges.search({ query: `billing_details.email:"${correo}"`, limit: 100 });
      cargos.push(...res.data.map(aDiag));
    }
    base.searchBilling = { ok: true, error: null, n: cargos.length, cargos };
  } catch (e) { base.searchBilling.error = msg(e); }

  // 3b) Search por receipt_email
  try {
    const cargos: CargoDiag[] = [];
    for (const correo of correos) {
      const res = await s.charges.search({ query: `receipt_email:"${correo}"`, limit: 100 });
      cargos.push(...res.data.map(aDiag));
    }
    base.searchReceipt = { ok: true, error: null, n: cargos.length, cargos };
  } catch (e) { base.searchReceipt.error = msg(e); }

  return base;
}

/** Suscripción PROGRAMADA que aún no inicia (Stripe "Comienza el …" = subscription schedule). */
export interface SchedulePendiente {
  customerId: string | null;
  email: string | null;
  nombre: string | null;
  montoMensualUsd: number | null; // null si no se pudo leer el precio
  descripcion: string | null;
  inicio: string | null;          // 'YYYY-MM-DD' de inicio de la primera fase
}

/**
 * Lista las suscripciones PROGRAMADAS (subscription schedules en estado not_started):
 * memberships que el cliente ya tiene creadas pero que empiezan en una fecha futura
 * (p. ej. "Comienza el 13 dic 2026"). Stripe NO las devuelve en subscriptions.list, por
 * eso había que leerlas aparte. Defensivo: si la API o el shape fallan, devuelve [].
 */
export async function listarSchedulesProgramadas(): Promise<SchedulePendiente[]> {
  const s = getStripe();
  const out: SchedulePendiente[] = [];
  const leer = async (conPrecio: boolean) => {
    let startingAfter: string | undefined;
    for (let pagina = 0; pagina < 5; pagina++) {
      const res = await s.subscriptionSchedules.list({
        limit: 100,
        expand: conPrecio ? ["data.customer", "data.phases.items.price"] : ["data.customer"],
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      });
      for (const sch of res.data) {
        if (sch.status !== "not_started") continue;
        const cust = sch.customer as unknown;
        const custObj = cust && typeof cust === "object" && !("deleted" in (cust as object) && (cust as { deleted?: boolean }).deleted) ? (cust as Stripe.Customer) : null;
        const phase = sch.phases?.[0];
        let monto = 0; let leido = false; let desc: string | null = null;
        for (const it of phase?.items ?? []) {
          const price = (it as { price?: unknown }).price;
          if (price && typeof price === "object") {
            const p = price as Stripe.Price;
            monto += ((p.unit_amount ?? 0) / 100) * ((it as { quantity?: number }).quantity ?? 1) * intervaloAMes(p.recurring?.interval, p.recurring?.interval_count ?? undefined);
            desc = p.nickname || desc;
            leido = true;
          }
        }
        out.push({
          customerId: typeof cust === "string" ? cust : (custObj?.id ?? null),
          email: custObj?.email ?? null,
          nombre: custObj?.name ?? null,
          montoMensualUsd: leido ? Math.round(monto * 100) / 100 : null,
          descripcion: desc,
          inicio: phase?.start_date ? new Date(phase.start_date * 1000).toISOString().slice(0, 10) : null,
        });
      }
      if (!res.has_more || res.data.length === 0) break;
      startingAfter = res.data[res.data.length - 1]!.id;
    }
  };
  try { await leer(true); }
  catch { try { out.length = 0; await leer(false); } catch { /* sin schedules */ } }
  return out;
}

/**
 * Lista las suscripciones de Stripe para conciliar (solo lectura). Por defecto trae las
 * que deberían estar facturando (active, past_due, unpaid, trialing, paused). Normaliza
 * el monto a MENSUAL en la moneda de la suscripción.
 */
export async function listarSuscripciones(opts?: { estados?: string[]; limite?: number }): Promise<SuscripcionStripe[]> {
  const estados = opts?.estados ?? ["active", "past_due", "unpaid", "trialing", "paused"];
  const limite = opts?.limite ?? 100;
  const s = getStripe();
  const out: SuscripcionStripe[] = [];
  for (const estado of estados) {
    try {
      let startingAfter: string | undefined;
      for (let pagina = 0; pagina < 5; pagina++) { // tope de seguridad
        const res = await s.subscriptions.list({
          status: estado as Stripe.SubscriptionListParams.Status,
          limit: Math.min(limite, 100),
          expand: ["data.customer"],
          ...(startingAfter ? { starting_after: startingAfter } : {}),
        });
        for (const sub of res.data) {
          const cust = sub.customer;
          const custObj = cust && typeof cust === "object" && !("deleted" in cust && cust.deleted) ? (cust as Stripe.Customer) : null;
          let monto = 0;
          let moneda = sub.currency ?? "usd";
          for (const it of sub.items?.data ?? []) {
            const price = it.price;
            const unit = (price?.unit_amount ?? 0) / 100;
            const qty = it.quantity ?? 1;
            const factor = intervaloAMes(price?.recurring?.interval, price?.recurring?.interval_count ?? undefined);
            monto += unit * qty * factor;
            if (price?.currency) moneda = price.currency;
          }
          out.push({
            id: sub.id,
            customerId: typeof cust === "string" ? cust : (custObj?.id ?? null),
            email: custObj?.email ?? null,
            nombre: custObj?.name ?? null,
            estado: sub.status,
            montoMensualUsd: Math.round(monto * 100) / 100,
            moneda,
            descripcion: (sub.items?.data?.[0]?.price?.nickname) || (sub.description ?? null),
            cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
          });
        }
        if (!res.has_more || res.data.length === 0) break;
        startingAfter = res.data[res.data.length - 1]!.id;
      }
    } catch {
      // si un estado falla, sigue con los demás
    }
  }
  return out;
}
