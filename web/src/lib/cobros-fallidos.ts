import "server-only";
import { consulta } from "@/lib/db";
import { configDunning, type ConfigDunning } from "@/lib/dunning";

/**
 * Lecturas del panel "Cobros fallidos" (dunning de Stripe). No cobra ni toca tarjetas:
 * solo lista los pagos que Stripe reportó fallidos, con el estado del seguimiento
 * (intentos, avisos enviados, motivo, marca) y el enlace seguro de Stripe para pagar.
 */

export interface CobroFallido {
  id: number;
  clienteId: number | null;
  clienteNombre: string;
  concepto: string | null;
  monto: number;
  moneda: string;
  intentos: number;
  recordatorios: number;
  estado: string; // activo | recuperado | cancelado
  marca: string | null; // leadtion | trd
  categoria: string | null; // leadtion | agencia | recarga | otro
  motivoTexto: string | null;
  motivoCodigo: string | null;
  hostedUrl: string | null;
  email: string | null;
  whatsapp: string | null;
  primerFallo: string | null;
  ultimoFallo: string | null;
  ultimoEnvioEmail: string | null;
  ultimoEnvioWa: string | null;
}

const iso = (v: unknown): string | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return isNaN(d.getTime()) ? null : d.toISOString();
};

function mapear(r: Record<string, unknown>): CobroFallido {
  return {
    id: Number(r.id),
    clienteId: r.cliente_id != null ? Number(r.cliente_id) : null,
    clienteNombre: String(r.nombre ?? r.cliente_nombre ?? "Cliente"),
    concepto: (r.concepto as string | null) ?? null,
    monto: Number(r.monto ?? 0),
    moneda: String(r.moneda ?? "usd"),
    intentos: Number(r.intentos ?? 1),
    recordatorios: Number(r.recordatorios ?? 0),
    estado: String(r.estado ?? "activo"),
    marca: (r.marca as string | null) ?? null,
    categoria: (r.categoria as string | null) ?? null,
    motivoTexto: (r.motivo_texto as string | null) ?? null,
    motivoCodigo: (r.motivo_codigo as string | null) ?? null,
    hostedUrl: (r.hosted_url as string | null) ?? null,
    email: (r.email as string | null) ?? null,
    whatsapp: (r.whatsapp as string | null) ?? null,
    primerFallo: iso(r.primer_fallo),
    ultimoFallo: iso(r.ultimo_fallo),
    ultimoEnvioEmail: iso(r.ultimo_envio_email),
    ultimoEnvioWa: iso(r.ultimo_envio_wa),
  };
}

const SELECT = `
  select pf.id, pf.cliente_id, pf.cliente_nombre, pf.concepto, coalesce(pf.monto,0)::float monto,
         pf.moneda, pf.intentos, pf.recordatorios, pf.estado, pf.marca, pf.categoria,
         pf.motivo_texto, pf.motivo_codigo, pf.hosted_url,
         pf.primer_fallo, pf.ultimo_fallo, pf.ultimo_envio_email, pf.ultimo_envio_wa,
         coalesce(pf.cliente_nombre, c.nombre) nombre,
         coalesce(pf.email, c.email) email,
         coalesce(pf.telefono, c.whatsapp) whatsapp
    from public.pago_fallido pf
    left join public.clientes c on c.id = pf.cliente_id`;

export interface VistaCobros {
  activos: CobroFallido[];
  resueltos: CobroFallido[]; // recuperados o cancelados (recientes)
  config: ConfigDunning;
  stripeConfigurado: boolean;
}

/** Trae el panel completo: cobros activos + resueltos recientes + config de dunning. */
export async function vistaCobrosFallidos(): Promise<VistaCobros> {
  const [activosR, resueltosR, config] = await Promise.all([
    consulta(`${SELECT} where pf.estado = 'activo' order by pf.intentos desc, pf.ultimo_fallo desc`),
    consulta(`${SELECT} where pf.estado <> 'activo' order by pf.actualizado_en desc limit 50`),
    configDunning(),
  ]);
  return {
    activos: (activosR as Record<string, unknown>[]).map(mapear),
    resueltos: (resueltosR as Record<string, unknown>[]).map(mapear),
    config,
    stripeConfigurado: Boolean(process.env.STRIPE_SECRET_KEY),
  };
}
