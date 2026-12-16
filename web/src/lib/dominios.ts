import "server-only";
import { consulta } from "@/lib/db";
import { hoyISO } from "@/lib/fecha";

/**
 * Registro de DOMINIOS y HOSTING de la agencia, por proveedor y cuenta. Sirve para
 * saber en qué cuenta/correo está cada dominio o hosting (para habilitar/renovar) y,
 * sobre todo, para que la campanita avise cuando algo está por renovar en el mes, y
 * Mauro decida si lo cobra al cliente o lo asume TRD (egreso de agencia).
 *
 * NUNCA factura solo: solo registra y notifica. La tabla se crea sola (create if not
 * exists) para no depender de aplicar una migración a mano.
 */

export type Proveedor = "siteground" | "hostinger" | "lovable";
export type TipoDH = "dominio" | "hosting";
export type EstadoDH = "activo" | "caducado" | "pausado";
/** cobrable: true = se le cobra al cliente · false = lo paga TRD (agencia) · null = por revisar. */
/** Estado del ciclo de renovación actual (acción rápida, sin editar). */
export type RenovacionEstado = "pendiente" | "renovo" | "no_renovo" | "pago_agencia";

export const RENOVACION_LABEL: Record<RenovacionEstado, string> = {
  pendiente: "Pendiente", renovo: "Renovó", no_renovo: "No renovó", pago_agencia: "Pagó agencia",
};

export interface DominioRow {
  id: number;
  dominio: string;
  proveedor: Proveedor;
  cuenta: string | null;
  tipo: TipoDH;
  plan: string | null;
  fechaRenovacion: string | null; // YYYY-MM-DD
  autorenovacion: boolean;
  cobrable: boolean | null;
  clienteId: number | null;
  clienteNombre: string | null;
  estado: EstadoDH;
  renovacionEstado: RenovacionEstado;
  nota: string | null;
}

export const PROVEEDOR_LABEL: Record<Proveedor, string> = {
  siteground: "SiteGround", hostinger: "Hostinger", lovable: "Lovable",
};

let esquemaListo = false;
/** Crea la tabla y el índice si no existen (idempotente, una vez por proceso). */
export async function asegurarEsquemaDominios(): Promise<void> {
  if (esquemaListo) return;
  await consulta(`
    create table if not exists public.dominio_hosting (
      id bigserial primary key,
      dominio text not null,
      proveedor text not null,
      cuenta text,
      tipo text not null default 'dominio',
      plan text,
      fecha_renovacion date,
      autorenovacion boolean not null default false,
      cobrable boolean,
      cliente_id bigint,
      cliente_nombre text,
      estado text not null default 'activo',
      nota text,
      creado_en timestamptz not null default now()
    )`);
  await consulta(`create index if not exists idx_dominio_hosting_renovacion on public.dominio_hosting(fecha_renovacion)`);
  await consulta(`create unique index if not exists uq_dominio_hosting on public.dominio_hosting(lower(dominio), proveedor, coalesce(cuenta,''))`);
  // Estado del ciclo de renovación (acción rápida sin editar). Idempotente.
  await consulta(`alter table public.dominio_hosting add column if not exists renovacion_estado text not null default 'pendiente'`);
  await consulta(`alter table public.dominio_hosting add column if not exists renovacion_gestionada_en date`);
  // Historial de renovaciones (valor de cada renovación, para llevar control).
  await consulta(`
    create table if not exists public.dominio_renovacion (
      id bigserial primary key,
      dominio_id bigint not null references public.dominio_hosting(id) on delete cascade,
      fecha date not null default current_date,
      resultado text not null,          -- renovo | pago_agencia | no_renovo
      valor numeric,
      moneda text not null default 'USD',
      cobrable boolean,
      nota text,
      creado_en timestamptz not null default now()
    )`);
  await consulta(`create index if not exists idx_dominio_renovacion on public.dominio_renovacion(dominio_id, fecha desc)`);
  esquemaListo = true;
}

const mapRow = (r: Record<string, unknown>): DominioRow => ({
  id: Number(r.id),
  dominio: String(r.dominio),
  proveedor: String(r.proveedor) as Proveedor,
  cuenta: (r.cuenta as string) ?? null,
  tipo: String(r.tipo) as TipoDH,
  plan: (r.plan as string) ?? null,
  fechaRenovacion: (r.fecha as string) ?? null,
  autorenovacion: Boolean(r.autorenovacion),
  cobrable: r.cobrable == null ? null : Boolean(r.cobrable),
  clienteId: r.cliente_id == null ? null : Number(r.cliente_id),
  clienteNombre: (r.cliente_nombre as string) ?? null,
  estado: String(r.estado) as EstadoDH,
  renovacionEstado: (String(r.renovacion_estado ?? "pendiente") as RenovacionEstado),
  nota: (r.nota as string) ?? null,
});

export async function listarDominios(): Promise<DominioRow[]> {
  await asegurarEsquemaDominios();
  const rows = await consulta(
    `select id, dominio, proveedor, cuenta, tipo, plan, to_char(fecha_renovacion,'YYYY-MM-DD') fecha,
            autorenovacion, cobrable, cliente_id, cliente_nombre, estado, renovacion_estado, nota
       from public.dominio_hosting
      order by proveedor, cuenta nulls first, dominio`,
  );
  return rows.map(mapRow);
}

export async function obtenerDominio(id: number): Promise<DominioRow | null> {
  await asegurarEsquemaDominios();
  const rows = await consulta(
    `select id, dominio, proveedor, cuenta, tipo, plan, to_char(fecha_renovacion,'YYYY-MM-DD') fecha,
            autorenovacion, cobrable, cliente_id, cliente_nombre, estado, renovacion_estado, nota
       from public.dominio_hosting where id=$1`,
    [id],
  );
  return rows.length ? mapRow(rows[0]!) : null;
}

/** ¿Cuántos registros hay? (para mostrar el botón de importación inicial solo si está vacío). */
export async function hayDominios(): Promise<number> {
  await asegurarEsquemaDominios();
  const r = await consulta(`select count(*)::int n from public.dominio_hosting`);
  return Number(r[0]?.n ?? 0);
}

/** Historial de renovaciones de un dominio (valor de cada una). */
export interface RenovacionHist {
  id: number; fecha: string; resultado: RenovacionEstado; valor: number | null; moneda: string; cobrable: boolean | null; nota: string | null;
}
export async function historialRenovaciones(dominioId: number): Promise<RenovacionHist[]> {
  await asegurarEsquemaDominios();
  const rows = await consulta(
    `select id, to_char(fecha,'YYYY-MM-DD') fecha, resultado, valor, moneda, cobrable, nota
       from public.dominio_renovacion where dominio_id=$1 order by fecha desc, id desc`,
    [dominioId],
  ).catch(() => [] as Record<string, unknown>[]);
  return rows.map((r) => ({
    id: Number(r.id), fecha: String(r.fecha), resultado: String(r.resultado) as RenovacionEstado,
    valor: r.valor == null ? null : Number(r.valor), moneda: String(r.moneda ?? "USD"),
    cobrable: r.cobrable == null ? null : Boolean(r.cobrable), nota: (r.nota as string) ?? null,
  }));
}

/** Renovaciones por vencer (≤ `dias` días) o ya vencidas y activas — para la campanita. */
export interface RenovacionPendiente {
  id: number; dominio: string; proveedor: Proveedor; cuenta: string | null; tipo: TipoDH;
  cobrable: boolean | null; clienteNombre: string | null; fecha: string; dias: number; estado: EstadoDH;
  renovacionEstado: RenovacionEstado;
}
export async function renovacionesPendientes(dias = 30): Promise<RenovacionPendiente[]> {
  const hoy = hoyISO();
  // "No renovó" queda en la lista pero NO se avisa ni se cobra a futuro.
  const rows = await consulta(
    `select id, dominio, proveedor, cuenta, tipo, cobrable, cliente_nombre, estado,
            coalesce(renovacion_estado,'pendiente') renovacion_estado,
            to_char(fecha_renovacion,'YYYY-MM-DD') fecha, (fecha_renovacion - $1::date) dias
       from public.dominio_hosting
      where estado <> 'pausado' and coalesce(renovacion_estado,'pendiente') <> 'no_renovo'
        and fecha_renovacion is not null
        and fecha_renovacion <= ($1::date + (($2::int)::text || ' days')::interval)
      order by fecha_renovacion asc`,
    [hoy, dias],
  ).catch(() => [] as Record<string, unknown>[]); // tabla aún no creada → sin alertas
  return rows.map((r) => ({
    id: Number(r.id), dominio: String(r.dominio), proveedor: String(r.proveedor) as Proveedor,
    cuenta: (r.cuenta as string) ?? null, tipo: String(r.tipo) as TipoDH,
    cobrable: r.cobrable == null ? null : Boolean(r.cobrable),
    clienteNombre: (r.cliente_nombre as string) ?? null,
    fecha: String(r.fecha), dias: Number(r.dias), estado: String(r.estado) as EstadoDH,
    renovacionEstado: String(r.renovacion_estado ?? "pendiente") as RenovacionEstado,
  }));
}
