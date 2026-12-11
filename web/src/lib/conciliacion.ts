import "server-only";
import { consulta } from "@/lib/db";
import { listarSuscripciones, listarSchedulesProgramadas, stripeConfigurado, normalizarNombre, pagosRealesCliente } from "@/lib/stripe";
import { historialMensualCliente } from "@/lib/pnl";
import { cobrosPorCliente } from "@/lib/cobros";
import { mesHoyISO } from "@/lib/fecha";

/**
 * Conciliación Stripe ↔ facturas internas (solo lectura). Compara las suscripciones de
 * Stripe (lo que debería estar cobrándose) con las facturas recurrentes del mes en la
 * plataforma, y marca diferencias: cliente sin vincular, sin factura, monto distinto,
 * en mora, o factura interna sin suscripción activa en Stripe (posible cancelación).
 * NUNCA cobra ni modifica nada.
 */

export type TipoConc = "ok" | "sin_cliente" | "sin_factura" | "monto" | "mora";

export interface FilaConc {
  subId: string;
  estadoStripe: string;
  montoStripe: number;
  moneda: string;
  descripcion: string | null;
  clienteId: number | null;
  clienteNombre: string;
  email: string | null;
  montoInterno: number | null;
  estadoFactura: string | null;
  tipo: TipoConc;
  detalle: string;
}

export interface FilaSoloInterno {
  clienteId: number;
  clienteNombre: string;
  montoInterno: number;
  estadoFactura: string;
  vinculado: boolean; // tiene stripe_customer_id pero no apareció sub activa
}

export interface VistaConciliacion {
  configurado: boolean;
  filas: FilaConc[];
  soloInterno: FilaSoloInterno[];
  resumen: { total: number; ok: number; alertas: number; montoStripeMensual: number };
  nota?: string;
}

const money = (n: number) => Math.round(n * 100) / 100;

export async function vistaConciliacion(): Promise<VistaConciliacion> {
  if (!stripeConfigurado()) {
    return { configurado: false, filas: [], soloInterno: [], resumen: { total: 0, ok: 0, alertas: 0, montoStripeMensual: 0 } };
  }

  const mes = `${mesHoyISO()}-01`;
  const [subs, clientesLink, facturas] = await Promise.all([
    listarSuscripciones(),
    consulta(
      `select id, nombre, lower(coalesce(email,'')) email, stripe_customer_id
         from public.clientes where stripe_customer_id is not null`),
    consulta(
      `select cliente_id, id factura_id, coalesce(facturado,0)::float facturado, estado
         from public.factura_mensual
        where mes = $1 and recurrente = true and entidad = 'LLC' and estado <> 'anulado'
          and cliente_id is not null`,
      [mes]),
  ]);

  // Índices para emparejar.
  const porCustomer = new Map<string, Record<string, unknown>>();
  const porEmail = new Map<string, Record<string, unknown>>();
  for (const c of clientesLink as Record<string, unknown>[]) {
    if (c.stripe_customer_id) porCustomer.set(String(c.stripe_customer_id), c);
    if (c.email) porEmail.set(String(c.email), c);
  }
  const facturaDeCliente = new Map<number, Record<string, unknown>>();
  for (const f of facturas as Record<string, unknown>[]) facturaDeCliente.set(Number(f.cliente_id), f);

  const clientesConSub = new Set<number>();
  const filas: FilaConc[] = [];

  for (const s of subs) {
    const cli = (s.customerId && porCustomer.get(s.customerId)) || (s.email && porEmail.get(s.email.toLowerCase())) || null;
    const clienteId = cli ? Number(cli.id) : null;
    if (clienteId) clientesConSub.add(clienteId);
    const factura = clienteId != null ? facturaDeCliente.get(clienteId) : undefined;
    const montoInterno = factura ? Number(factura.facturado) : null;
    const estadoFactura = factura ? String(factura.estado) : null;

    const enMora = s.estado === "past_due" || s.estado === "unpaid";
    let tipo: TipoConc = "ok";
    let detalle = "Todo cuadra";
    if (!clienteId) { tipo = "sin_cliente"; detalle = "La suscripción de Stripe no está vinculada a un cliente de la plataforma"; }
    else if (enMora) { tipo = "mora"; detalle = `En mora en Stripe (${s.estado}) — ver Cobros fallidos`; }
    else if (!factura) { tipo = "sin_factura"; detalle = "Stripe cobra esta suscripción pero no hay factura recurrente este mes"; }
    else if (Math.abs((montoInterno ?? 0) - s.montoMensualUsd) > 1) {
      tipo = "monto"; detalle = `Monto distinto: Stripe ${money(s.montoMensualUsd)} vs plataforma ${money(montoInterno ?? 0)}`;
    }

    filas.push({
      subId: s.id, estadoStripe: s.estado, montoStripe: s.montoMensualUsd, moneda: s.moneda,
      descripcion: s.descripcion, clienteId, clienteNombre: String(cli?.nombre ?? s.nombre ?? "—"),
      email: s.email, montoInterno, estadoFactura, tipo, detalle,
    });
  }

  // Facturas internas recurrentes (USA) de este mes que no tienen suscripción activa en Stripe.
  const soloInterno: FilaSoloInterno[] = [];
  const nombres = await consulta(
    `select id, nombre, coalesce(stripe_customer_id,'') scid from public.clientes
      where id = any($1::bigint[])`,
    [Array.from(facturaDeCliente.keys())],
  );
  const infoCli = new Map<number, Record<string, unknown>>();
  for (const r of nombres as Record<string, unknown>[]) infoCli.set(Number(r.id), r);
  for (const [cid, f] of facturaDeCliente) {
    if (clientesConSub.has(cid)) continue;
    const info = infoCli.get(cid);
    soloInterno.push({
      clienteId: cid,
      clienteNombre: String(info?.nombre ?? f.cliente_nombre ?? "—"),
      montoInterno: Number(f.facturado),
      estadoFactura: String(f.estado),
      vinculado: Boolean(info?.scid),
    });
  }
  soloInterno.sort((a, b) => Number(b.vinculado) - Number(a.vinculado) || b.montoInterno - a.montoInterno);

  const alertas = filas.filter((f) => f.tipo !== "ok").length;
  const montoStripeMensual = money(filas.reduce((s, f) => s + f.montoStripe, 0));
  return {
    configurado: true,
    filas,
    soloInterno,
    resumen: { total: filas.length, ok: filas.length - alertas, alertas, montoStripeMensual },
    nota: subs.length >= 100 ? "Se listaron 100 suscripciones (puede haber más)." : undefined,
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// Vista CENTRADA EN LITHIUM (Leadtion): la lista de clientes activos de Leadtion y
// su vínculo con Stripe. Alerta cuando un cliente Leadtion NO tiene suscripción
// activa en Stripe (ni membresía ni licencia) — p. ej. Patricia, que pagó un servicio
// en cuotas que ya terminó y debería pasar a membresía/soporte.
// ──────────────────────────────────────────────────────────────────────────────

const ESTADOS_ACTIVOS = new Set(["active", "trialing", "past_due"]);

export type TipoLeadtion = "ok" | "sin_vincular" | "sin_sub_activa" | "monto" | "servicio" | "programada";

export interface FilaLeadtion {
  clienteId: number;
  nombre: string;
  email: string | null;
  stripeCustomerId: string | null;
  cobroEsperado: number;      // lo que debería cobrar este mes según la plataforma
  subMonto: number | null;    // MEMBRESÍA mensual en Stripe (sin recargas, sin cuotas)
  subEstado: string | null;
  subDesc: string | null;
  servicioMonto: number | null; // servicio/cuota activo (Agente IA, Reactivación) — informativo
  servicioDesc: string | null;
  tipo: TipoLeadtion;
  detalle: string;
}

/** Cliente con API de WhatsApp REVENDIDA (se la vendemos ~$12; nos cuesta $10). */
export interface RevendidaRow {
  clienteId: number;
  nombre: string;
  esAgencia: boolean;
  valorPlataforma: number;      // lo que la plataforma dice que le revendemos (api_valor, debería ser 12)
  stripeRecarga: number | null; // recarga detectada en Stripe (si aparece como suscripción de recarga)
  vinculado: boolean;
}

/** Customer de Stripe que no empareja con ningún cliente Leadtion (para el desplegable). */
export interface SubSinVincular {
  customerId: string;
  nombre: string;
  monto: number;        // membresía + servicio (sin recargas)
  desc: string | null;
  estado: string;
}

export interface VistaConcLeadtion {
  configurado: boolean;
  filas: FilaLeadtion[];
  subsSinVincular: SubSinVincular[];
  revendidas: RevendidaRow[];
  clientesParaVincular: { id: number; nombre: string }[]; // todos los activos, para el desplegable "sin cliente"
  resumen: { total: number; vinculados: number; sinVincular: number; sinSubActiva: number; montoStripe: number };
}

type ClaseSub = "recarga" | "membresia" | "servicio";

/** Limpia la descripción cruda de Stripe ("1 × Plan ... (at $69/month)"). */
function limpiarDesc(d: string | null): string | null {
  if (!d) return null;
  return d.replace(/^\s*\d+\s*[×x]\s*/i, "").replace(/\s*\(at\s+\$?[\d.,]+\s*\/\s*\w+\)/i, "").trim() || null;
}

/**
 * Clasifica una suscripción de Stripe según su monto mensual y descripción:
 *  - recarga: API de WhatsApp / 3DS / top-up (monto <= recarga_monto_max o patrón). NO cuenta.
 *  - servicio: cuota/servicio de alto valor (Agente IA, Reactivación) — no es la membresía.
 *  - membresia: licencia/soporte recurrente (34/69/87/119/157). Es lo que se concilia.
 */
function clasificarSub(desc: string | null, monto: number, recargaMax: number, recargaRe: RegExp | null): ClaseSub {
  if (monto <= recargaMax) return "recarga";
  if (recargaRe && desc && recargaRe.test(desc.toLowerCase())) return "recarga";
  if (monto <= 200) return "membresia";
  return "servicio";
}

export async function vistaConciliacionLeadtion(): Promise<VistaConcLeadtion> {
  const vacio = { total: 0, vinculados: 0, sinVincular: 0, sinSubActiva: 0, montoStripe: 0 };
  if (!stripeConfigurado()) return { configurado: false, filas: [], subsSinVincular: [], revendidas: [], clientesParaVincular: [], resumen: vacio };

  const clientes = await consulta(
    `select id, nombre, lower(coalesce(email,'')) email, stripe_customer_id
       from public.clientes
      where es_leadtion and estado_actual = 'activo' and coalesce(es_agencia, false) = false
      order by nombre`,
  ) as Record<string, unknown>[];
  const ids = clientes.map((c) => Number(c.id));

  const [subs, progs, matriz, cfgRows, todos, ignorados] = await Promise.all([
    listarSuscripciones(),
    listarSchedulesProgramadas(),
    cobrosPorCliente(ids, 0),
    consulta(`select coalesce(recarga_monto_max,15)::float rm, recarga_patron from public.config_dunning limit 1`),
    // TODOS los clientes (agencia incluidos) para saber qué customers de Stripe ya tienen dueño.
    consulta(`select id, coalesce(stripe_customer_id,'') scid, lower(coalesce(email,'')) email, nombre, estado_actual from public.clientes`),
    consulta(`select customer_id from public.stripe_ignorar`).catch(() => [] as Record<string, unknown>[]),
  ]);
  // Memberships programadas (Stripe "Comienza el …") por customer.
  const progPorCustomer = new Map<string, { monto: number | null; inicio: string | null; desc: string | null }>();
  for (const p of progs) {
    if (!p.customerId) continue;
    if (!progPorCustomer.has(p.customerId)) progPorCustomer.set(p.customerId, { monto: p.montoMensualUsd, inicio: p.inicio, desc: p.descripcion });
  }
  const recargaMax = cfgRows.length ? Number(cfgRows[0]!.rm) : 15;
  let recargaRe: RegExp | null = null;
  try { if (cfgRows[0]?.recarga_patron) recargaRe = new RegExp(String(cfgRows[0]!.recarga_patron), "i"); } catch { recargaRe = null; }

  // Agrega por customer: MEMBRESÍA (lo que se concilia) y SERVICIO (cuota, informativo).
  // Las RECARGAS (API WhatsApp) se ignoran por completo: ni se suman ni se muestran.
  interface Agg { membresia: number; servicio: number; estado: string; desc: string | null; servicioDesc: string | null; nombre: string | null }
  const aggPorCustomer = new Map<string, Agg>();
  const recargaPorCustomer = new Map<string, number>(); // recarga API WhatsApp detectada en Stripe
  for (const s of subs) {
    if (!s.customerId) continue;
    const clase = clasificarSub(s.descripcion, s.montoMensualUsd, recargaMax, recargaRe);
    if (clase === "recarga") {
      if (ESTADOS_ACTIVOS.has(s.estado)) recargaPorCustomer.set(s.customerId, money((recargaPorCustomer.get(s.customerId) ?? 0) + s.montoMensualUsd));
      continue;
    }
    const activa = ESTADOS_ACTIVOS.has(s.estado);
    const cur = aggPorCustomer.get(s.customerId) ?? { membresia: 0, servicio: 0, estado: "", desc: null, servicioDesc: null, nombre: s.nombre };
    if (!cur.nombre && s.nombre) cur.nombre = s.nombre;
    if (clase === "membresia") {
      if (activa) { cur.membresia = money(cur.membresia + s.montoMensualUsd); cur.estado = s.estado; cur.desc = limpiarDesc(s.descripcion) ?? cur.desc; }
      else if (!cur.estado) { cur.estado = s.estado; cur.desc = limpiarDesc(s.descripcion) ?? cur.desc; }
    } else { // servicio
      if (activa) { cur.servicio = money(cur.servicio + s.montoMensualUsd); cur.servicioDesc = limpiarDesc(s.descripcion) ?? cur.servicioDesc; if (!cur.estado) cur.estado = s.estado; }
    }
    aggPorCustomer.set(s.customerId, cur);
  }

  const mes = mesHoyISO();
  const usados = new Set<string>();
  const filas: FilaLeadtion[] = clientes.map((c) => {
    const id = Number(c.id);
    const cid = c.stripe_customer_id ? String(c.stripe_customer_id) : null;
    if (cid) usados.add(cid);
    const celdas = matriz.porCliente.get(id) ?? [];
    const celda = celdas.find((x) => x.mes === mes) ?? celdas[0];
    const esperado = celda ? celda.valor : 0;
    const agg = cid ? (aggPorCustomer.get(cid) ?? null) : null;
    const prog = cid ? (progPorCustomer.get(cid) ?? null) : null;
    const membresia = agg?.membresia ?? 0;
    const servicio = agg?.servicio ?? 0;

    let tipo: TipoLeadtion = "ok";
    let detalle = "Vinculado · membresía activa en Stripe";
    if (!cid) { tipo = "sin_vincular"; detalle = "Cliente Leadtion sin vincular a Stripe"; }
    else if (membresia > 0) {
      if (esperado > 0 && Math.abs(membresia - esperado) > 1) {
        tipo = "monto"; detalle = `Monto distinto: Stripe ${money(membresia)} vs esperado ${money(esperado)}`;
      }
    } else if (servicio > 0) {
      tipo = "servicio"; detalle = "Servicio/cuota activo en Stripe (aún no pasa a membresía recurrente)";
    } else if (cid && prog) {
      const ini = prog.inicio ? new Date(prog.inicio + "T00:00:00").toLocaleDateString("es-CO", { day: "2-digit", month: "short", year: "numeric" }) : "—";
      tipo = "programada"; detalle = `Membresía programada en Stripe (inicia ${ini})${prog.monto ? ` · ${money(prog.monto)}/mes` : ""}`;
    } else {
      tipo = "sin_sub_activa"; detalle = "Cliente Leadtion SIN suscripción activa en Stripe (ni membresía ni licencia) — revisar";
    }

    return {
      clienteId: id, nombre: String(c.nombre), email: (c.email as string) || null, stripeCustomerId: cid,
      cobroEsperado: esperado,
      subMonto: membresia > 0 ? membresia : (tipo === "programada" ? prog!.monto : null),
      subEstado: tipo === "programada" ? "scheduled" : (agg?.estado || null), subDesc: agg?.desc ?? (tipo === "programada" ? prog!.desc : null),
      servicioMonto: servicio > 0 ? servicio : null, servicioDesc: agg?.servicioDesc ?? null,
      tipo, detalle,
    };
  });

  // Customers de Stripe (con membresía o servicio, nunca pura recarga) que no están
  // vinculados a ningún cliente Leadtion → candidatos para el desplegable manual.
  // Se excluyen los que YA son cliente (de agencia o no): por scid, correo o nombre, para
  // no confundir con "sin cliente" a quienes sí existen (Andrea Hidalgo, Jhon Roa, Katherine…).
  const scidTodos = new Set<string>();
  const emailTodos = new Set<string>();
  const nombreTodos = new Set<string>();
  for (const t of todos as Record<string, unknown>[]) {
    if (t.scid) scidTodos.add(String(t.scid));
    if (t.email) emailTodos.add(String(t.email));
    const n = normalizarNombre(String(t.nombre ?? ""));
    if (n) nombreTodos.add(n);
  }
  const ignoradosSet = new Set<string>((ignorados as Record<string, unknown>[]).map((r) => String(r.customer_id)));
  const emailSub = new Map<string, string>(); // customerId → email (de las suscripciones)
  for (const s of subs) if (s.customerId && s.email) emailSub.set(s.customerId, s.email.toLowerCase());
  const subsSinVincular: SubSinVincular[] = [];
  for (const [cid, a] of aggPorCustomer) {
    if (usados.has(cid) || scidTodos.has(cid) || ignoradosSet.has(cid)) continue;
    const em = emailSub.get(cid);
    if (em && emailTodos.has(em)) continue;
    const nn = normalizarNombre(a.nombre ?? "");
    if (nn && nombreTodos.has(nn)) continue;
    const monto = money(a.membresia + a.servicio);
    if (monto <= 0) continue;
    subsSinVincular.push({ customerId: cid, nombre: a.nombre || "(sin nombre)", monto, desc: a.desc ?? a.servicioDesc, estado: a.estado || "—" });
  }
  subsSinVincular.sort((x, y) => x.nombre.localeCompare(y.nombre));

  const clientesParaVincular = (todos as Record<string, unknown>[])
    .filter((t) => String(t.estado_actual) !== "cancelado")
    .map((t) => ({ id: Number(t.id), nombre: String(t.nombre) }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre));

  // Cuentas con API de WhatsApp REVENDIDA (api_estado='vendida'), activas. Correlaciona
  // el valor de la plataforma (debería ser $12) con la recarga detectada en Stripe.
  const scidDe = new Map<number, string>();
  for (const t of todos as Record<string, unknown>[]) if (t.scid) scidDe.set(Number(t.id), String(t.scid));
  const revRows = await consulta(
    `select id, nombre, coalesce(es_agencia,false) ag, coalesce(api_valor,0)::float api_valor
       from public.clientes where api_estado='vendida' and estado_actual='activo' order by nombre`,
  ) as Record<string, unknown>[];
  const revendidas: RevendidaRow[] = revRows.map((r) => {
    const id = Number(r.id);
    const cid = scidDe.get(id);
    return {
      clienteId: id, nombre: String(r.nombre), esAgencia: Boolean(r.ag),
      valorPlataforma: Number(r.api_valor),
      stripeRecarga: cid ? (recargaPorCustomer.get(cid) ?? null) : null,
      vinculado: !!cid,
    };
  });

  const resumen = {
    total: filas.length,
    vinculados: filas.filter((f) => f.stripeCustomerId).length,
    sinVincular: filas.filter((f) => f.tipo === "sin_vincular").length,
    sinSubActiva: filas.filter((f) => f.tipo === "sin_sub_activa").length,
    montoStripe: money(filas.reduce((s, f) => s + (f.subMonto ?? 0), 0)),
  };
  return { configurado: true, filas, subsSinVincular, revendidas, clientesParaVincular, resumen };
}

// ──────────────────────────────────────────────────────────────────────────────
// Consolidado real (solo lectura): compara, para TODOS los clientes vinculados a
// Stripe, el total que muestra HOY la plataforma (proyección/real) contra el total
// REAL pagado en Stripe (suscripciones + servicios, sin recargas de API). Pensado
// para revisar en un solo cuadro antes de aplicar la consolidación — NO modifica nada.
// ──────────────────────────────────────────────────────────────────────────────

export interface MesConsolidado { mes: string; plataforma: number; stripe: number; detalle: string }
export interface FilaConsolidado {
  clienteId: number;
  nombre: string;
  email: string | null;
  stripeCustomerId: string;
  plataformaTotal: number;
  stripeTotal: number;
  delta: number;            // stripeTotal - plataformaTotal (lo que cambiaría)
  meses: MesConsolidado[];  // unión de meses de ambos lados, para el detalle
  error: boolean;           // true si no se pudo leer Stripe de este cliente
}
export interface VistaConsolidado {
  configurado: boolean;
  filas: FilaConsolidado[];
  resumen: { total: number; conDiferencia: number; sumaPlataforma: number; sumaStripe: number; errores: number };
}

/** Ejecuta tareas con concurrencia limitada (evita ráfagas que pasen el rate-limit de Stripe). */
async function enLotes<T, R>(items: T[], limite: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limite, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function vistaConsolidadoReal(): Promise<VistaConsolidado> {
  if (!stripeConfigurado()) {
    return { configurado: false, filas: [], resumen: { total: 0, conDiferencia: 0, sumaPlataforma: 0, sumaStripe: 0, errores: 0 } };
  }
  const cfg = await consulta(`select coalesce(recarga_monto_max,15)::float rm, recarga_patron from public.config_dunning limit 1`);
  const recargaMax = cfg.length ? Number(cfg[0]!.rm) : 15;
  const patron = cfg[0]?.recarga_patron ? String(cfg[0]!.recarga_patron) : null;

  const clientes = await consulta(
    `select id, nombre, coalesce(stripe_customer_id,'') scid, coalesce(email,'') email
       from public.clientes where stripe_customer_id is not null and coalesce(stripe_customer_id,'') <> '' order by nombre`,
  ) as { id: number; nombre: string; scid: string; email: string }[];

  const filas = await enLotes(clientes, 6, async (c): Promise<FilaConsolidado> => {
    let stripeTotal = 0; let stripeMeses: { mes: string; monto: number; detalle: string }[] = []; let error = false;
    try {
      const r = await pagosRealesCliente(c.scid, recargaMax, patron, c.email || null);
      stripeTotal = r.total; stripeMeses = r.meses;
    } catch { error = true; }
    let plat: { mes: string; valor: number; concepto: string }[] = [];
    try {
      const h = await historialMensualCliente(Number(c.id));
      plat = h.map((x) => ({ mes: x.mes, valor: x.valor, concepto: x.concepto }));
    } catch { /* sin historial */ }
    const plataformaTotal = money(plat.reduce((s, p) => s + p.valor, 0));
    const stripeMap = new Map(stripeMeses.map((m) => [m.mes, m]));
    const platMap = new Map(plat.map((p) => [p.mes, p]));
    const mesesSet = new Set<string>([...stripeMap.keys(), ...platMap.keys()]);
    const meses: MesConsolidado[] = [...mesesSet].sort().map((m) => ({
      mes: m,
      plataforma: money(platMap.get(m)?.valor ?? 0),
      stripe: money(stripeMap.get(m)?.monto ?? 0),
      detalle: stripeMap.get(m)?.detalle || platMap.get(m)?.concepto || "",
    }));
    return {
      clienteId: Number(c.id), nombre: c.nombre, email: c.email || null, stripeCustomerId: c.scid,
      plataformaTotal, stripeTotal: money(stripeTotal), delta: money(stripeTotal - plataformaTotal), meses, error,
    };
  });

  // Mayor diferencia primero (los errores al final).
  filas.sort((a, b) => Number(a.error) - Number(b.error) || Math.abs(b.delta) - Math.abs(a.delta));
  const resumen = {
    total: filas.length,
    conDiferencia: filas.filter((f) => !f.error && Math.abs(f.delta) >= 1).length,
    sumaPlataforma: money(filas.reduce((s, f) => s + f.plataformaTotal, 0)),
    sumaStripe: money(filas.reduce((s, f) => s + f.stripeTotal, 0)),
    errores: filas.filter((f) => f.error).length,
  };
  return { configurado: true, filas, resumen };
}
