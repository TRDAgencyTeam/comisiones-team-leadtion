import "server-only";
import { consulta } from "@/lib/db";
import { listarSuscripciones, listarCustomers, mejorCliente, datosCustomer, stripeConfigurado } from "@/lib/stripe";

/**
 * AUTO-VINCULACIÓN Stripe ↔ plataforma (solo lectura de Stripe; nunca cobra).
 *
 * Enlaza, para TODOS los clientes del lado USD (los que aparecen en Facturación USA:
 * con factura LLC, o marcados es_leadtion — incluye agencia y recurrentes con licencia
 * incluida como María Polanía, Verónica, Alejandro Méndez), su `stripe_customer_id` y
 * su correo, tomándolos de Stripe. CONSERVADOR: solo enlaza con alta certeza —
 *   1) correo exacto; 2) nombre normalizado (sin acentos ni sufijos "LLC/PA/Real
 *   Estate…", b→v) exacto o con ≥2 palabras en común — y SIEMPRE que el match sea
 *   ÚNICO. Si hay duda, NO enlaza: queda para el desplegable manual de la pantalla de
 *   conciliación (no inventa ni arrastra datos que no son).
 * Nunca pisa un enlace ni un correo existente (coalesce). Pensado para correr solo en
 * el cron diario — no es server action, no lleva soloAdmin.
 */
export interface ResultadoVinculacion {
  vinculados: number;
  correosRellenados: number;
  nombresVinculados: string[];
}

let columnasListas = false;
/** Crea (una vez) la columna stripe_no_aplica: clientes que NO pagan por Stripe (p. ej. Zelle). */
export async function asegurarColumnasVinculacion(): Promise<void> {
  if (columnasListas) return;
  await consulta(`alter table public.clientes add column if not exists stripe_no_aplica boolean not null default false`);
  columnasListas = true;
}

/** Consulta la población USD (Facturación USA LLC o Leadtion, no cancelados). */
async function poblacionUsd(): Promise<{ id: number; nombre: string; email: string; scid: string; noAplica: boolean }[]> {
  await asegurarColumnasVinculacion();
  const rows = (await consulta(
    `select c.id, c.nombre, lower(coalesce(c.email,'')) email, coalesce(c.stripe_customer_id,'') scid,
            coalesce(c.stripe_no_aplica, false) no_aplica
       from public.clientes c
      where coalesce(c.estado_actual,'activo') <> 'cancelado'
        and (
          coalesce(c.es_leadtion, false)
          or exists (
            select 1 from public.factura_mensual f
             where f.cliente_id = c.id and f.entidad = 'LLC' and f.estado <> 'anulado'
          )
        )
      order by c.nombre`,
  )) as { id: number; nombre: string; email: string; scid: string; no_aplica: boolean }[];
  return rows.map((r) => ({ id: r.id, nombre: r.nombre, email: r.email, scid: r.scid, noAplica: Boolean(r.no_aplica) }));
}

/** Directorio de customers de Stripe (uno por customer, con nombre/correo/monto/estado). */
async function directorioStripe() {
  const subs = await listarSuscripciones();
  const porCustomer = new Map<string, { customerId: string; email: string | null; nombre: string | null; monto: number; estado: string }>();
  for (const s of subs) {
    if (!s.customerId) continue;
    const cur = porCustomer.get(s.customerId);
    if (!cur) porCustomer.set(s.customerId, { customerId: s.customerId, email: s.email, nombre: s.nombre, monto: s.montoMensualUsd ?? 0, estado: s.estado });
    else {
      if (!cur.email && s.email) cur.email = s.email;
      if (!cur.nombre && s.nombre) cur.nombre = s.nombre;
      if ((s.montoMensualUsd ?? 0) > cur.monto) cur.monto = s.montoMensualUsd ?? 0;
      if (cur.estado !== "active" && s.estado === "active") cur.estado = s.estado;
    }
  }
  // Añade TODOS los customers (incl. los que NO tienen suscripción: agencia, pagos
  // por factura única como Alejandro Méndez). Sin esto el desplegable solo mostraba
  // las pocas cuentas con suscripción activa.
  try {
    const custs = await listarCustomers();
    for (const c of custs) {
      const cur = porCustomer.get(c.customerId);
      if (!cur) porCustomer.set(c.customerId, { customerId: c.customerId, email: c.email, nombre: c.nombre, monto: 0, estado: "sin_sub" });
      else {
        if (!cur.email && c.email) cur.email = c.email;
        if (!cur.nombre && c.nombre) cur.nombre = c.nombre;
      }
    }
  } catch {
    // si falla el listado de customers, seguimos con lo de suscripciones
  }
  return porCustomer;
}

export interface PropuestaVinc {
  clienteId: number;
  nombre: string;
  emailActual: string;
  emailPropuesto: string;
  customerId: string;
  nombreStripe: string;
  razon: "correo" | "nombre";
}
export interface CandidatoStripe {
  customerId: string;
  nombre: string;
  monto: number;
  estado: string;
}
export interface VistaVinculacion {
  stripeOk: boolean;
  totalUsd: number;
  yaVinculados: { nombre: string; email: string }[];
  propuestas: PropuestaVinc[];
  sinMatch: { clienteId: number; nombre: string; email: string }[];
  candidatos: CandidatoStripe[];
  correosARellenar: { nombre: string; email: string }[];
}

/**
 * VISTA PREVIA — NO escribe nada. Corre la MISMA lógica conservadora de
 * emparejamiento que `vincularClientesStripeAuto` pero solo para mostrar qué
 * propondría, para que el dueño confirme antes de que el cron lo aplique en bloque.
 */
export async function previsualizarVinculacionStripe(): Promise<VistaVinculacion> {
  const vacio: VistaVinculacion = { stripeOk: false, totalUsd: 0, yaVinculados: [], propuestas: [], sinMatch: [], candidatos: [], correosARellenar: [] };
  if (!stripeConfigurado()) return vacio;

  const clientes = await poblacionUsd();
  const porCustomer = await directorioStripe();
  const customers = [...porCustomer.values()];

  const yaVinculados = clientes.filter((c) => c.scid).map((c) => ({ nombre: c.nombre, email: c.email }));

  const pendientes = clientes.filter((c) => !c.scid && !c.noAplica);
  const porEmail = new Map<string, { id: number; nombre: string; email: string }>();
  for (const p of pendientes) if (p.email) porEmail.set(p.email, { id: p.id, nombre: p.nombre, email: p.email });
  const libres = new Map<number, { id: number; nombre: string; email: string }>();
  for (const p of pendientes) libres.set(p.id, { id: p.id, nombre: p.nombre, email: p.email });
  const usados = new Set<string>();
  for (const c of clientes) if (c.scid) usados.add(c.scid);

  const propuestas: PropuestaVinc[] = [];
  const emparejados = new Set<number>();
  for (const cust of customers) {
    if (usados.has(cust.customerId)) continue;
    const em = (cust.email ?? "").trim().toLowerCase();
    let hit: { id: number; nombre: string; email: string } | null = null;
    let razon: "correo" | "nombre" = "correo";
    if (em && porEmail.has(em)) { hit = porEmail.get(em)!; razon = "correo"; }
    if (!hit) { const m = mejorCliente(cust.nombre, [...libres.values()]); if (m) { hit = libres.get(m.id)!; razon = "nombre"; } }
    if (!hit) continue;
    propuestas.push({
      clienteId: hit.id, nombre: hit.nombre, emailActual: hit.email,
      emailPropuesto: em, customerId: cust.customerId, nombreStripe: cust.nombre ?? "", razon,
    });
    emparejados.add(hit.id);
    libres.delete(hit.id);
    if (em) porEmail.delete(em);
    usados.add(cust.customerId);
  }

  const sinMatch = pendientes
    .filter((c) => !emparejados.has(c.id))
    .map((c) => ({ clienteId: c.id, nombre: c.nombre, email: c.email }));

  // Cuentas de Stripe que quedaron SIN emparejar: el pool para resolver dudosos a mano.
  const candidatos: CandidatoStripe[] = customers
    .filter((c) => !usados.has(c.customerId))
    .map((c) => ({ customerId: c.customerId, nombre: c.nombre ?? "(sin nombre)", monto: c.monto, estado: c.estado }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre));

  const correosARellenar = clientes
    .filter((c) => c.scid && !c.email && porCustomer.get(c.scid)?.email)
    .map((c) => ({ nombre: c.nombre, email: porCustomer.get(c.scid)!.email! }));

  return {
    stripeOk: true,
    totalUsd: clientes.length,
    yaVinculados,
    propuestas,
    sinMatch,
    candidatos,
    correosARellenar,
  };
}

export async function vincularClientesStripeAuto(): Promise<ResultadoVinculacion> {
  const vacio: ResultadoVinculacion = { vinculados: 0, correosRellenados: 0, nombresVinculados: [] };
  if (!stripeConfigurado()) return vacio;

  // Población USD: aparecen en Facturación USA (factura LLC no anulada) o son Leadtion.
  const clientes = await poblacionUsd();

  // Directorio de customers de Stripe (uno por customer; prioriza el que trae nombre/correo).
  const porCustomer = await directorioStripe();
  const customers = [...porCustomer.values()];

  // Candidatos libres (sin enlazar) y customers ya usados por alguien.
  const pendientes = clientes.filter((c) => !c.scid && !c.noAplica);
  const porEmail = new Map<string, { id: number; nombre: string }>();
  for (const p of pendientes) if (p.email) porEmail.set(p.email, { id: p.id, nombre: p.nombre });
  const libres = new Map<number, { id: number; nombre: string }>();
  for (const p of pendientes) libres.set(p.id, { id: p.id, nombre: p.nombre });
  const usados = new Set<string>();
  for (const c of clientes) if (c.scid) usados.add(c.scid);

  let vinculados = 0;
  const nombresVinculados: string[] = [];
  for (const cust of customers) {
    if (usados.has(cust.customerId)) continue;
    let hit: { id: number; nombre: string } | null = null;
    const em = (cust.email ?? "").trim().toLowerCase();
    if (em && porEmail.has(em)) hit = porEmail.get(em)!;
    if (!hit) hit = mejorCliente(cust.nombre, [...libres.values()]); // exacto normalizado o ≥2 palabras, único
    if (!hit) continue; // sin match confiado → queda para el desplegable manual
    await consulta(
      `update public.clientes
          set stripe_customer_id = coalesce(stripe_customer_id, $2),
              email = coalesce(email, $3)
        where id = $1`,
      [hit.id, cust.customerId, em || null],
    );
    vinculados++;
    nombresVinculados.push(hit.nombre);
    libres.delete(hit.id);
    if (em) porEmail.delete(em);
    usados.add(cust.customerId);
  }

  // Relleno de correo para clientes YA enlazados que no tienen correo en la plataforma
  // (p. ej. el caso "correo no verificado"): se toma del customer de Stripe.
  let correosRellenados = 0;
  const linkSinCorreo = clientes.filter((c) => c.scid && !c.email);
  for (const c of linkSinCorreo) {
    let email = porCustomer.get(c.scid)?.email ?? null;
    if (!email) { try { email = (await datosCustomer(c.scid)).email; } catch { email = null; } }
    if (email) {
      await consulta(`update public.clientes set email = coalesce(email, $2) where id = $1`, [c.id, email.toLowerCase()]);
      correosRellenados++;
    }
  }

  return { vinculados, correosRellenados, nombresVinculados };
}
