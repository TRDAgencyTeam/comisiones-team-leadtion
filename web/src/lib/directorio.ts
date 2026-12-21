import "server-only";
import { consulta } from "@/lib/db";
import { historialComisionesCliente } from "@/lib/afiliados";
import { datosCustomer, stripeConfigurado } from "@/lib/stripe";
import { asegurarColumnasVinculacion } from "@/lib/stripe-vinculacion";

/**
 * Módulo madre "Clientes" (directorio 360): lista de TODOS los clientes y una
 * ficha por `cliente_id` que reúne en un solo lugar lo de cada cliente —
 * tipo (Leadtion/agencia), servicios, historial de pagos, vínculo con Stripe,
 * cobros fallidos y correos, y afiliado. Reutiliza las fuentes existentes;
 * no recalcula lógica de negocio.
 */

export type EstadoCli = "activo" | "pausado" | "cancelado";
export type CobroEstado = "al_dia" | "fallido" | "pausado" | "cancelado";
export type TipoCli = "agencia" | "leadtion" | "otro";

function toISO(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v);
  return s.length >= 10 ? s.slice(0, 10) : s;
}

export interface ClienteDir {
  id: number;
  nombre: string;
  email: string | null;
  whatsapp: string | null;
  tipo: TipoCli;
  estado: EstadoCli;
  usd: boolean;
  tieneStripe: boolean;
  noStripe: boolean;
  servicios: string | null;
  ultimoPago: string | null;
  cobro: CobroEstado;
  alerta: boolean;
}

export interface ResumenDir {
  total: number;
  leadtion: number;
  agencia: number;
  alertas: number;
}

/** Lista todos los clientes con un resumen de su estado (DB pura, sin llamar a Stripe). */
export async function listarDirectorio(q = ""): Promise<ClienteDir[]> {
  await asegurarColumnasVinculacion();
  const params: unknown[] = [];
  let where = "";
  if (q.trim()) {
    params.push(`%${q.trim()}%`);
    where = `where c.nombre ilike $1 or coalesce(c.email,'') ilike $1`;
  }
  const rows = await consulta(
    `select c.id, c.nombre, c.email, c.whatsapp, c.es_leadtion, c.es_agencia,
            coalesce(c.estado_actual,'activo') estado,
            coalesce(c.stripe_no_aplica, false) no_stripe,
            (c.stripe_customer_id is not null and c.stripe_customer_id <> '') tiene_stripe,
            (c.es_leadtion or exists (
               select 1 from public.factura_mensual fm
                where fm.cliente_id = c.id and fm.entidad = 'LLC' and fm.estado <> 'anulado'
             )) usd,
            (select fm.servicios from public.factura_mensual fm
               where fm.cliente_id = c.id and fm.estado <> 'anulado'
               order by fm.mes desc nulls last limit 1) servicios,
            (select max(fm.fecha_pago) from public.factura_mensual fm
               where fm.cliente_id = c.id and fm.estado = 'pagado') ultimo_pago,
            exists (select 1 from public.pago_fallido pf
                     where pf.cliente_id = c.id and pf.estado = 'activo') fallido
       from public.clientes c
       ${where}
      order by c.nombre`,
    params,
  );
  return rows.map((r) => {
    const estado = String(r.estado) as EstadoCli;
    const tipo: TipoCli = r.es_agencia ? "agencia" : r.es_leadtion ? "leadtion" : "otro";
    const usd = Boolean(r.usd);
    const tieneStripe = Boolean(r.tiene_stripe);
    const noStripe = Boolean(r.no_stripe);
    let cobro: CobroEstado = "al_dia";
    if (estado === "cancelado") cobro = "cancelado";
    else if (estado === "pausado") cobro = "pausado";
    else if (r.fallido) cobro = "fallido";
    const alerta = cobro === "fallido" || (estado === "activo" && usd && !tieneStripe && !noStripe);
    return {
      id: Number(r.id),
      nombre: String(r.nombre),
      email: (r.email as string | null) ?? null,
      whatsapp: (r.whatsapp as string | null) ?? null,
      tipo,
      estado,
      usd,
      tieneStripe,
      noStripe,
      servicios: (r.servicios as string | null) ?? null,
      ultimoPago: toISO(r.ultimo_pago),
      cobro,
      alerta,
    };
  });
}

export function resumenDirectorio(lista: ClienteDir[]): ResumenDir {
  return {
    total: lista.length,
    leadtion: lista.filter((c) => c.tipo === "leadtion").length,
    agencia: lista.filter((c) => c.tipo === "agencia").length,
    alertas: lista.filter((c) => c.alerta).length,
  };
}

export interface PagoDir {
  mes: string;
  servicios: string | null;
  facturado: number;
  medio: string | null;
  estado: string;
  fechaPago: string | null;
  entidad: string;
}
export interface CobroDir {
  estado: string;
  intentos: number;
  recordatorios: number;
  ultimoFallo: string | null;
  ultimoEnvioEmail: string | null;
  ultimoEnvioWa: string | null;
  concepto: string | null;
  monto: number;
  marca: string | null;
}
export interface StripeDir {
  vinculado: boolean;
  noAplica: boolean;
  customerId: string | null;
  emailPlataforma: string | null;
  emailStripe: string | null;
  telefonoStripe: string | null;
  coincideEmail: boolean | null;
  suscripcion: string | null;
  error: boolean;
}
export interface AfiliadoFila { mes: string; concepto: string; monto: number; pagado: boolean; fechaPago: string | null }
export interface AfiliadoDir {
  ref: string;
  nombre: string;
  totalDevengado: number;
  totalPagado: number;
  pagadas: number;
  filas: AfiliadoFila[];
}
export interface FichaDir {
  id: number;
  nombre: string;
  email: string | null;
  whatsapp: string | null;
  tipo: TipoCli;
  estado: EstadoCli;
  motivoEstado: string | null;
  fechaActivacion: string | null;
  plan: string | null;
  valorLicencia: number | null;
  soporteValor: number | null;
  incluyeCrm: boolean;
  serviciosAdicionales: string | null;
  notas: string | null;
  facturas: PagoDir[];
  nFacturas: number;
  totalFacturado: number;
  ultimoPago: string | null;
  stripe: StripeDir;
  cobros: CobroDir[];
  afiliado: AfiliadoDir | null;
}

export async function fichaDirectorio(id: number): Promise<FichaDir | null> {
  await asegurarColumnasVinculacion();
  const base = await consulta(
    `select id, nombre, email, whatsapp, es_leadtion, es_agencia,
            coalesce(estado_actual,'activo') estado, motivo_estado, fecha_activacion,
            plan, valor_licencia_general, soporte_valor, incluye_crm_en_marketing,
            servicios_adicionales, notas, coalesce(stripe_customer_id,'') scid,
            coalesce(stripe_no_aplica, false) no_aplica
       from public.clientes where id = $1`,
    [id],
  );
  if (base.length === 0) return null;
  const r = base[0]!;

  const [facRows, cobroRows] = await Promise.all([
    consulta(
      `select mes, servicios, facturado, medio, estado, fecha_pago, entidad, recurrente, stripe_status
         from public.factura_mensual
        where cliente_id = $1 and estado <> 'anulado'
        order by mes desc nulls last`,
      [id],
    ),
    consulta(
      `select estado, intentos, recordatorios, ultimo_fallo, ultimo_envio_email,
              ultimo_envio_wa, concepto, monto, marca
         from public.pago_fallido
        where cliente_id = $1
        order by ultimo_fallo desc nulls last`,
      [id],
    ),
  ]);

  const facturas: PagoDir[] = facRows.map((f) => ({
    mes: toISO(f.mes)!,
    servicios: (f.servicios as string | null) ?? null,
    facturado: Number(f.facturado ?? 0),
    medio: (f.medio as string | null) ?? null,
    estado: String(f.estado),
    fechaPago: toISO(f.fecha_pago),
    entidad: (f.entidad as string) ?? "LLC",
  }));
  const pagadas = facturas.filter((f) => f.estado === "pagado");
  const totalFacturado = Math.round(pagadas.reduce((s, f) => s + f.facturado, 0) * 100) / 100;
  const ultimoPago = pagadas.map((f) => f.fechaPago).filter(Boolean).sort().at(-1) ?? null;

  const cobros: CobroDir[] = cobroRows.map((c) => ({
    estado: String(c.estado),
    intentos: Number(c.intentos ?? 0),
    recordatorios: Number(c.recordatorios ?? 0),
    ultimoFallo: toISO(c.ultimo_fallo),
    ultimoEnvioEmail: toISO(c.ultimo_envio_email),
    ultimoEnvioWa: toISO(c.ultimo_envio_wa),
    concepto: (c.concepto as string | null) ?? null,
    monto: Number(c.monto ?? 0),
    marca: (c.marca as string | null) ?? null,
  }));

  // Suscripción: del último recurrente con estado de Stripe conocido.
  const recStatus = facRows.find((f) => f.recurrente && f.stripe_status)?.stripe_status as string | undefined;

  const scid = String(r.scid || "");
  const emailPlataforma = (r.email as string | null) ?? null;
  const stripe: StripeDir = {
    vinculado: scid !== "",
    noAplica: Boolean(r.no_aplica),
    customerId: scid || null,
    emailPlataforma,
    emailStripe: null,
    telefonoStripe: null,
    coincideEmail: null,
    suscripcion: recStatus ?? null,
    error: false,
  };
  if (scid && stripeConfigurado()) {
    try {
      const d = await datosCustomer(scid);
      stripe.emailStripe = d.email ?? null;
      stripe.telefonoStripe = d.telefono ?? null;
      if (stripe.emailStripe && emailPlataforma) {
        stripe.coincideEmail = stripe.emailStripe.trim().toLowerCase() === emailPlataforma.trim().toLowerCase();
      }
    } catch {
      stripe.error = true;
    }
  }

  let afiliado: AfiliadoDir | null = null;
  try {
    const g = await historialComisionesCliente(`cl-mem-${id}`);
    if (g) {
      afiliado = {
        ref: g.clienteRef,
        nombre: g.afiliadoNombre,
        totalDevengado: g.totalDevengado,
        totalPagado: g.totalPagado,
        pagadas: g.pagadas,
        filas: g.filas.map((f) => ({ mes: f.mes, concepto: f.concepto, monto: f.monto, pagado: f.pagado, fechaPago: f.fechaPago })),
      };
    }
  } catch {
    afiliado = null;
  }

  return {
    id: Number(r.id),
    nombre: String(r.nombre),
    email: emailPlataforma,
    whatsapp: (r.whatsapp as string | null) ?? null,
    tipo: r.es_agencia ? "agencia" : r.es_leadtion ? "leadtion" : "otro",
    estado: String(r.estado) as EstadoCli,
    motivoEstado: (r.motivo_estado as string | null) ?? null,
    fechaActivacion: toISO(r.fecha_activacion),
    plan: (r.plan as string | null) ?? null,
    valorLicencia: r.valor_licencia_general === null ? null : Number(r.valor_licencia_general),
    soporteValor: r.soporte_valor === null ? null : Number(r.soporte_valor),
    incluyeCrm: Boolean(r.incluye_crm_en_marketing),
    serviciosAdicionales: (r.servicios_adicionales as string | null) ?? null,
    notas: (r.notas as string | null) ?? null,
    facturas,
    nFacturas: facturas.length,
    totalFacturado,
    ultimoPago,
    stripe,
    cobros,
    afiliado,
  };
}
