import "server-only";
import { consulta } from "@/lib/db";
import {
  getAllComisiones,
  getActiveCount,
  levelInfo,
  type Afiliado,
  type ClienteAfiliado,
  type ServicioAfiliado,
  type PagoAfiliado,
  type FilaComision,
} from "@/lib/afiliados-engine";

/** Capa de datos del módulo Afiliados: carga de Supabase + glue con el motor. */

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const SRV_LABELS: Record<string, string> = {
  reactivacion: "Reactivación", agente_ai: "Agente AI",
  text_ai: "Text AI", voz_ai: "Voz AI", otro: "Personalizado",
};

export interface Base {
  afiliados: (Afiliado & { email: string | null; ingreso: string | null; notas: string | null })[];
  clientes: (ClienteAfiliado & { email: string | null; id: number })[];
  servicios: ServicioAfiliado[];
  pagos: PagoAfiliado[];
}

/** Carga las 4 tablas *_afiliados desde Supabase. */
export async function cargarBase(): Promise<Base> {
  const [af, cl, sv, pg] = await Promise.all([
    consulta(`select ref,nombre,email,tipo,ingreso,notas,comision_agencia from public.afiliados order by nombre`),
    consulta(`select id,ref,nombre,email,afiliado_ref,fecha_inicio,precio_licencia from public.clientes_afiliados`),
    consulta(`select ref,cliente_ref,tipo,precio from public.servicios_afiliados`),
    consulta(`select cliente_ref,mes_num from public.pagos_afiliados`),
  ]);
  return {
    afiliados: af.map((r) => ({
      ref: String(r.ref), nombre: String(r.nombre), email: (r.email as string) ?? null,
      tipo: r.tipo as "agencia" | "partner", ingreso: r.ingreso ? String(r.ingreso).slice(0, 10) : null,
      notas: (r.notas as string) ?? null,
      comisionAgencia: r.comision_agencia === null ? null : Number(r.comision_agencia),
    })),
    clientes: cl.map((r) => ({
      id: Number(r.id),
      ref: String(r.ref), nombre: String(r.nombre), email: (r.email as string) ?? null,
      afiliadoRef: (r.afiliado_ref as string) ?? null, fechaInicio: (r.fecha_inicio as string) ?? null,
      precioLicencia: r.precio_licencia === null ? null : Number(r.precio_licencia),
    })),
    servicios: sv.map((r) => ({
      ref: String(r.ref), clienteRef: (r.cliente_ref as string) ?? null,
      tipo: String(r.tipo), precio: r.precio === null ? null : Number(r.precio),
    })),
    pagos: pg.map((r) => ({ clienteRef: (r.cliente_ref as string) ?? null, mesNum: Number(r.mes_num) })),
  };
}

export function mesActual(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export interface DashboardAfiliados {
  afiliadosActivos: number;
  clientesTotales: number;
  pendienteMes: number;
  pagadoMes: number;
  mes: string;
  pendientes: FilaComision[]; // del mes actual
}

export async function dashboardAfiliados(now = new Date()): Promise<{ base: Base; dash: DashboardAfiliados; filas: FilaComision[] }> {
  const base = await cargarBase();
  const filas = getAllComisiones(base.afiliados, base.clientes, base.servicios, base.pagos, now);
  const mes = mesActual(now);
  const delMes = filas.filter((f) => f.mes === mes);
  const afiliadosActivos = base.afiliados.filter((a) => getActiveCount(a.ref, base.clientes, now) > 0).length;
  return {
    base,
    filas,
    dash: {
      afiliadosActivos,
      clientesTotales: base.clientes.length,
      pendienteMes: round2(delMes.filter((f) => !f.pagado).reduce((s, f) => s + f.monto, 0)),
      pagadoMes: round2(delMes.filter((f) => f.pagado).reduce((s, f) => s + f.monto, 0)),
      mes,
      pendientes: delMes.filter((f) => !f.pagado),
    },
  };
}

/** Total de comisiones de afiliados (referidos Leadtion) acumuladas en un mes 'YYYY-MM'. */
export async function comisionesAfiliadosDelMes(mesISO: string): Promise<number> {
  const base = await cargarBase();
  const filas = getAllComisiones(base.afiliados, base.clientes, base.servicios, base.pagos, new Date());
  const total = filas.filter((f) => f.mes === mesISO).reduce((s, f) => s + f.monto, 0);
  return Math.round(total * 100) / 100;
}

/** Nivel y % actual de un afiliado. */
export function nivelAfiliado(afRef: string, clientes: ClienteAfiliado[], now = new Date()) {
  const n = getActiveCount(afRef, clientes, now);
  return { activos: n, ...levelInfo(n) };
}

// --- Resúmenes para las vistas de perfiles/tarjetas ---

export interface AfiliadoResumen {
  ref: string; nombre: string; email: string | null; tipo: "agencia" | "partner";
  ingreso: string | null; notas: string | null; comisionAgencia: number | null;
  activos: number; totalClientes: number; nivel: number; pct: number; totalPagado: number;
}
export interface ClienteResumen {
  id: number;
  ref: string; nombre: string; email: string | null; afiliadoRef: string | null;
  afiliadoNombre: string; afiliadoTipo: string; fechaInicio: string | null;
  precioLicencia: number | null; servicios: { tipo: string; precio: number | null }[];
  totalPagado: number;
}

/** Suma de comisiones pagadas por cliente (montos reales de pagos_afiliados). */
async function pagadoPorCliente(): Promise<Map<string, number>> {
  const rows = await consulta(
    `select cliente_ref, coalesce(sum(monto),0)::float total
       from public.pagos_afiliados group by cliente_ref`,
  );
  const m = new Map<string, number>();
  for (const r of rows) m.set(String(r.cliente_ref), round2(Number(r.total)));
  return m;
}

/** Resumen para las tarjetas: afiliados con stats + clientes con consumo. */
export async function cargarResumen(now = new Date()): Promise<{
  base: Base; afiliados: AfiliadoResumen[]; clientes: ClienteResumen[];
}> {
  const [base, pagado] = await Promise.all([cargarBase(), pagadoPorCliente()]);

  const clientes: ClienteResumen[] = base.clientes.map((c) => {
    const af = base.afiliados.find((a) => a.ref === c.afiliadoRef);
    return {
      id: c.id,
      ref: c.ref, nombre: c.nombre, email: c.email, afiliadoRef: c.afiliadoRef,
      afiliadoNombre: af?.nombre ?? "—", afiliadoTipo: af?.tipo ?? "",
      fechaInicio: c.fechaInicio, precioLicencia: c.precioLicencia,
      servicios: base.servicios.filter((s) => s.clienteRef === c.ref).map((s) => ({ tipo: s.tipo, precio: s.precio })),
      totalPagado: pagado.get(c.ref) ?? 0,
    };
  });

  const afiliados: AfiliadoResumen[] = base.afiliados.map((a) => {
    const susClientes = base.clientes.filter((c) => c.afiliadoRef === a.ref);
    const nv = nivelAfiliado(a.ref, base.clientes, now);
    const totalPagado = round2(susClientes.reduce((s, c) => s + (pagado.get(c.ref) ?? 0), 0));
    return {
      ref: a.ref, nombre: a.nombre, email: a.email, tipo: a.tipo, ingreso: a.ingreso,
      notas: a.notas, comisionAgencia: a.comisionAgencia,
      activos: nv.activos, totalClientes: susClientes.length, nivel: nv.nivel, pct: nv.pct, totalPagado,
    };
  });

  return { base, afiliados, clientes };
}

// ──────────────────────────────────────────────────────────────────────────────
// Historial de comisiones (devengo mes a mes) con detalle de pago real, para las
// fichas de afiliado y de cliente: cada cliente referido genera 3 comisiones (mes
// 0,1,2); aquí se les pega la fecha y el monto REAL pagado de pagos_afiliados.
// ──────────────────────────────────────────────────────────────────────────────

export interface ComisionDetalle extends FilaComision {
  fechaPago: string | null;   // 'YYYY-MM-DD' si ya se pagó
  montoPagado: number | null; // monto real registrado al pagar
}
export interface GrupoClienteComision {
  clienteRef: string; clienteNombre: string; fechaInicio: string | null;
  afiliadoRef: string; afiliadoNombre: string; tipo: "agencia" | "partner";
  filas: ComisionDetalle[]; totalDevengado: number; totalPagado: number; pagadas: number;
}

/** Detalle de pagos reales por (cliente_ref, mes_num): fecha + monto. */
async function detallePagosAfiliados(): Promise<Map<string, { fecha: string | null; monto: number | null }>> {
  const rows = await consulta(
    `select cliente_ref, mes_num, to_char(fecha_pago,'YYYY-MM-DD') fecha, monto from public.pagos_afiliados`,
  );
  const m = new Map<string, { fecha: string | null; monto: number | null }>();
  for (const r of rows) {
    m.set(`${String(r.cliente_ref)}#${Number(r.mes_num)}`, {
      fecha: r.fecha ? String(r.fecha) : null,
      monto: r.monto === null ? null : Number(r.monto),
    });
  }
  return m;
}

/** Todas las comisiones (3 meses/cliente) con fecha y monto reales de pago. */
export async function comisionesConDetalle(now = new Date()): Promise<{ base: Base; filas: ComisionDetalle[] }> {
  const [base, det] = await Promise.all([cargarBase(), detallePagosAfiliados()]);
  const filas = getAllComisiones(base.afiliados, base.clientes, base.servicios, base.pagos, now).map((f) => {
    const d = det.get(`${f.clienteRef}#${f.mesIdx}`);
    return { ...f, fechaPago: d?.fecha ?? null, montoPagado: d?.monto ?? null };
  });
  return { base, filas };
}

/** Agrupa filas de comisión por cliente (ordenadas por mes), con totales. */
export function agruparComisionesPorCliente(filas: ComisionDetalle[]): GrupoClienteComision[] {
  const porRef = new Map<string, GrupoClienteComision>();
  for (const f of filas) {
    let g = porRef.get(f.clienteRef);
    if (!g) {
      g = {
        clienteRef: f.clienteRef, clienteNombre: f.clienteNombre, fechaInicio: null,
        afiliadoRef: f.afiliadoRef, afiliadoNombre: f.afiliadoNombre, tipo: f.tipo,
        filas: [], totalDevengado: 0, totalPagado: 0, pagadas: 0,
      };
      porRef.set(f.clienteRef, g);
    }
    g.filas.push(f);
    g.totalDevengado = round2(g.totalDevengado + f.monto);
    if (f.pagado) { g.totalPagado = round2(g.totalPagado + (f.montoPagado ?? f.monto)); g.pagadas += 1; }
  }
  for (const g of porRef.values()) g.filas.sort((a, b) => a.mesIdx - b.mesIdx);
  return [...porRef.values()];
}

/** Historial de comisiones de UN afiliado, agrupado por cliente. */
export async function historialComisionesAfiliado(ref: string, now = new Date()): Promise<GrupoClienteComision[]> {
  const { base, filas } = await comisionesConDetalle(now);
  const grupos = agruparComisionesPorCliente(filas.filter((f) => f.afiliadoRef === ref));
  // completa fechaInicio desde la base
  for (const g of grupos) {
    const cl = base.clientes.find((c) => c.ref === g.clienteRef);
    g.fechaInicio = cl?.fechaInicio ?? null;
  }
  // más recientes primero por fecha de inicio
  return grupos.sort((a, b) => (b.filas[0]?.mes ?? "").localeCompare(a.filas[0]?.mes ?? ""));
}

/** Historial de comisiones de UN cliente referido (por su ref de afiliados). */
export async function historialComisionesCliente(clienteRef: string, now = new Date()): Promise<GrupoClienteComision | null> {
  const { base, filas } = await comisionesConDetalle(now);
  const grupos = agruparComisionesPorCliente(filas.filter((f) => f.clienteRef === clienteRef));
  if (grupos.length === 0) return null;
  const g = grupos[0]!;
  const cl = base.clientes.find((c) => c.ref === clienteRef);
  g.fechaInicio = cl?.fechaInicio ?? null;
  return g;
}

