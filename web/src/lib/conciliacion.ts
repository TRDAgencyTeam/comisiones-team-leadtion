import "server-only";
import { consulta } from "@/lib/db";
import { listarSuscripciones, stripeConfigurado } from "@/lib/stripe";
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
