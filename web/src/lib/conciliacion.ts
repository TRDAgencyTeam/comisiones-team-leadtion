import "server-only";
import { consulta } from "@/lib/db";
import { listarSuscripciones, stripeConfigurado } from "@/lib/stripe";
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

export type TipoLeadtion = "ok" | "sin_vincular" | "sin_sub_activa" | "monto";

export interface FilaLeadtion {
  clienteId: number;
  nombre: string;
  email: string | null;
  stripeCustomerId: string | null;
  cobroEsperado: number;      // lo que debería cobrar este mes según la plataforma
  subMonto: number | null;    // monto mensual de su suscripción en Stripe
  subEstado: string | null;
  subDesc: string | null;
  tipo: TipoLeadtion;
  detalle: string;
}

export interface VistaConcLeadtion {
  configurado: boolean;
  filas: FilaLeadtion[];
  resumen: { total: number; vinculados: number; sinVincular: number; sinSubActiva: number; montoStripe: number };
}

export async function vistaConciliacionLeadtion(): Promise<VistaConcLeadtion> {
  const vacio = { total: 0, vinculados: 0, sinVincular: 0, sinSubActiva: 0, montoStripe: 0 };
  if (!stripeConfigurado()) return { configurado: false, filas: [], resumen: vacio };

  const clientes = await consulta(
    `select id, nombre, lower(coalesce(email,'')) email, stripe_customer_id
       from public.clientes
      where es_leadtion and estado_actual = 'activo' and coalesce(es_agencia, false) = false
      order by nombre`,
  ) as Record<string, unknown>[];
  const ids = clientes.map((c) => Number(c.id));

  const [subs, matriz] = await Promise.all([listarSuscripciones(), cobrosPorCliente(ids, 0)]);

  // Mejor suscripción por customer: prioriza activas; si hay varias activas, suma montos.
  const subPorCustomer = new Map<string, { monto: number; estado: string; desc: string | null }>();
  for (const s of subs) {
    if (!s.customerId) continue;
    const cur = subPorCustomer.get(s.customerId);
    if (ESTADOS_ACTIVOS.has(s.estado)) {
      if (!cur || !ESTADOS_ACTIVOS.has(cur.estado)) subPorCustomer.set(s.customerId, { monto: s.montoMensualUsd, estado: s.estado, desc: s.descripcion });
      else subPorCustomer.set(s.customerId, { monto: money(cur.monto + s.montoMensualUsd), estado: cur.estado, desc: cur.desc });
    } else if (!cur) {
      subPorCustomer.set(s.customerId, { monto: s.montoMensualUsd, estado: s.estado, desc: s.descripcion });
    }
  }

  const mes = mesHoyISO();
  const filas: FilaLeadtion[] = clientes.map((c) => {
    const id = Number(c.id);
    const cid = c.stripe_customer_id ? String(c.stripe_customer_id) : null;
    const celdas = matriz.porCliente.get(id) ?? [];
    const celda = celdas.find((x) => x.mes === mes) ?? celdas[0];
    const esperado = celda ? celda.valor : 0;
    const sub = cid ? (subPorCustomer.get(cid) ?? null) : null;
    const subActiva = !!sub && ESTADOS_ACTIVOS.has(sub.estado);

    let tipo: TipoLeadtion = "ok";
    let detalle = "Vinculado · suscripción activa en Stripe";
    if (!cid) { tipo = "sin_vincular"; detalle = "Cliente Leadtion sin vincular a Stripe"; }
    else if (!subActiva) { tipo = "sin_sub_activa"; detalle = "Cliente Leadtion SIN suscripción activa en Stripe (ni membresía ni licencia) — revisar"; }
    else if (esperado > 0 && sub && Math.abs(sub.monto - esperado) > 1) {
      tipo = "monto"; detalle = `Monto distinto: Stripe ${money(sub.monto)} vs esperado ${money(esperado)}`;
    }

    return {
      clienteId: id, nombre: String(c.nombre), email: (c.email as string) || null, stripeCustomerId: cid,
      cobroEsperado: esperado, subMonto: sub ? sub.monto : null, subEstado: sub ? sub.estado : null,
      subDesc: sub ? sub.desc : null, tipo, detalle,
    };
  });

  const resumen = {
    total: filas.length,
    vinculados: filas.filter((f) => f.stripeCustomerId).length,
    sinVincular: filas.filter((f) => f.tipo === "sin_vincular").length,
    sinSubActiva: filas.filter((f) => f.tipo === "sin_sub_activa").length,
    montoStripe: money(filas.reduce((s, f) => s + (f.subEstado && ESTADOS_ACTIVOS.has(f.subEstado) ? (f.subMonto ?? 0) : 0), 0)),
  };
  return { configurado: true, filas, resumen };
}
