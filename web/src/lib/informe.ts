import "server-only";
import { consulta } from "@/lib/db";
import { tasaDelMes } from "@/lib/fx";
import { calcLLC, calcCOL } from "@/lib/facturacion-calc";
import { primerDiaMes } from "@/lib/facturacion";
import { resumenDelMes } from "@/lib/egresos";

/**
 * Agregador del INFORME financiero por rango de fechas (mes a mes).
 * Fuente única de verdad = `resumenDelMes` (el mismo cuadro oficial que cuadra con
 * el Excel) sumado por cada mes del rango. Los desgloses extra (unidades, servicios
 * más vendidos, clientes, LTV, cobrado) salen de una sola consulta a facturas.
 * Stripe NO suma: solo define qué facturas están pagadas (cobrado vs por cobrar).
 */

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Lista de 'YYYY-MM' entre desde y hasta (ambos inclusive). */
export function mesesEnRango(desde: string, hasta: string): string[] {
  const [dy, dm] = desde.split("-").map(Number);
  const [fy, fm] = hasta.split("-").map(Number);
  const out: string[] = [];
  let y = dy!, m = dm!, guard = 0;
  while ((y < fy!) || (y === fy && m <= fm!)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m++; if (m > 12) { m = 1; y++; }
    if (++guard > 120) break;
  }
  return out;
}

const MES_NOMBRE = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
export function etiquetaRango(desde: string, hasta: string): string {
  const [dy, dm] = desde.split("-").map(Number);
  const [fy, fm] = hasta.split("-").map(Number);
  if (desde === hasta) return `${MES_NOMBRE[dm! - 1]} ${dy}`;
  if (dy === fy && dm === 1 && fm === 12) return `Año ${dy}`;
  if (dy === fy) return `${MES_NOMBRE[dm! - 1]}–${MES_NOMBRE[fm! - 1]} ${dy}`;
  return `${MES_NOMBRE[dm! - 1]} ${dy} – ${MES_NOMBRE[fm! - 1]} ${fy}`;
}

export interface SeccionTotal { label: string; total: number; pct: number }
export interface MesPunto { mes: string; ingresos: number; egresos: number; utilidad: number }
export interface UnidadIng { recurrente: number; momento: number; total: number }

export interface InformeData {
  desde: string;
  hasta: string;
  etiqueta: string;
  hayDatos: boolean;
  resumen: {
    facturado: number;
    cobrado: number;
    porCobrar: number;
    egresos: number;
    utilidad: number;
    margen: number;
    inversiones: number;
    aporteCaja: number;
    diezmo: number;
  };
  porFuente: SeccionTotal[];
  unidades: { leadtion: UnidadIng; agencia: UnidadIng; sinClasificar: number };
  serviciosTop: { nombre: string; veces: number; ingreso: number }[];
  egresosCat: SeccionTotal[];
  clientes: { nuevos: number; cancelados: number; activos: number; topLTV: { nombre: string; total: number }[] };
  mensual: MesPunto[];
}

/** Agrupa un egreso (categoria/subcategoria) en la misma taxonomía del Resumen. */
function grupoEgreso(categoria: string | null, subcategoria: string | null): string {
  const en = (v: string | null, arr: string[]) => arr.includes(v ?? "");
  if (categoria === "fijo" && subcategoria === "nomina") return "Nómina";
  if (categoria === "fijo" && en(subcategoria, ["servicio_publico", "otro"])) return "Operativos fijos";
  if (categoria === "fijo" && en(subcategoria, ["herramienta", "hosting"])) return "Herramientas & Hosting";
  if (categoria === "fijo" && subcategoria === "credito") return "Cuota crédito";
  if (categoria === "fijo") return "Gastos fijos";
  if (categoria === "comision_comercial") return "Comisiones equipo comercial";
  if (en(categoria, ["comision", "api", "bono", "referido", "comision_banco"])) return "Operación Leadtion";
  return "Gastos variables";
}

export async function agregarInforme(desde: string, hasta: string): Promise<InformeData> {
  const meses = mesesEnRango(desde, hasta);
  const primerDesde = primerDiaMes(desde);
  const primerHasta = primerDiaMes(hasta);

  // 1) Cuadro oficial mes a mes (fuente única de verdad).
  const resumenes = await Promise.all(meses.map((m) => resumenDelMes(m)));

  let facturado = 0, egresos = 0, utilidad = 0, inversiones = 0, diezmo = 0;
  const fuenteMap = new Map<string, number>();
  const egrMap = new Map<string, number>();
  const mensual: MesPunto[] = [];
  resumenes.forEach((r, i) => {
    facturado += r.ingresos.total;
    egresos += r.egresos.totalAfectan;
    utilidad += r.utilidadBruta;
    inversiones += r.cajaOficial;
    diezmo += r.diezmo;
    for (const f of r.ingresos.porFuente) fuenteMap.set(f.etiqueta, (fuenteMap.get(f.etiqueta) ?? 0) + f.valor);
    for (const e of r.egresos.afectanUtilidad) {
      const k = grupoEgreso(e.categoria, e.subcategoria);
      egrMap.set(k, (egrMap.get(k) ?? 0) + e.valorUsd);
    }
    mensual.push({ mes: meses[i]!, ingresos: r2(r.ingresos.total), egresos: r2(r.egresos.totalAfectan), utilidad: r2(r.utilidadBruta) });
  });
  facturado = r2(facturado); egresos = r2(egresos); utilidad = r2(utilidad); inversiones = r2(inversiones); diezmo = r2(diezmo);

  // Extras que son todos de la unidad Leadtion (membresías auto, API vendida, reselling).
  const extrasLeadtion = r2(resumenes.reduce((s, r) => s + r.ingresos.leadtion + r.ingresos.apiVendida + r.ingresos.reselling, 0));

  // 2) Facturas del rango (una sola consulta) para: cobrado/por cobrar, unidades,
  //    servicios más vendidos y servicios del momento.
  const facturas = await consulta(
    `select f.entidad, to_char(f.mes,'YYYY-MM') mes, f.facturado, f.medio, f.iva_pct, f.estado, f.tasa, coalesce(f.recurrente,false) rec,
            f.servicio_clave, f.servicios, f.cliente_id,
            coalesce(c.es_agencia,false) es_agencia, coalesce(c.es_leadtion,false) es_leadtion,
            sc.nombre serv_nombre
       from public.factura_mensual f
       left join public.clientes c on c.id = f.cliente_id
       left join public.servicio_catalogo sc on sc.clave = f.servicio_clave
      where f.mes >= $1 and f.mes <= $2 and coalesce(f.estado,'') <> 'anulado'`,
    [primerDesde, primerHasta],
  );

  // Tasa por mes para netos COP cuando la factura no trae tasa propia.
  const tasaCache = new Map<string, number>();
  for (const m of meses) tasaCache.set(m, (await tasaDelMes(m)).cop);

  const lead: UnidadIng = { recurrente: 0, momento: 0, total: 0 };
  const agen: UnidadIng = { recurrente: 0, momento: 0, total: 0 };
  let sinClasificar = 0;
  let porCobrar = 0;
  const servMap = new Map<string, { veces: number; ingreso: number }>();

  for (const f of facturas as Record<string, unknown>[]) {
    const entidad = f.entidad as string;
    const mesF = f.mes ? String(f.mes).slice(0, 7) : hasta;
    const tasa = f.tasa != null ? Number(f.tasa) : (tasaCache.get(mesF) ?? tasaCache.values().next().value ?? 0);
    const neto = entidad === "LLC"
      ? calcLLC(Number(f.facturado ?? 0), (f.medio as string) ?? null).neto
      : calcCOL(Number(f.facturado ?? 0), Number(f.iva_pct ?? 0), tasa).netoUsd;

    // Unidad por cliente (es_agencia → Agencia; resto → Leadtion; sin cliente → sin clasificar).
    const rec = Boolean(f.rec);
    if (f.cliente_id == null) { sinClasificar += neto; }
    else if (Boolean(f.es_agencia)) { if (rec) agen.recurrente += neto; else agen.momento += neto; }
    else { if (rec) lead.recurrente += neto; else lead.momento += neto; }

    // Por cobrar = facturas no pagadas (estado distinto de 'pagado').
    if (String(f.estado) !== "pagado") porCobrar += neto;

    // Servicios más vendidos (por nombre de catálogo; si no hay, por servicio_clave/servicios).
    const nombre = (f.serv_nombre as string) || (f.servicio_clave as string) || "Otros servicios";
    const prev = servMap.get(nombre) ?? { veces: 0, ingreso: 0 };
    prev.veces += 1; prev.ingreso += neto;
    servMap.set(nombre, prev);
  }

  lead.recurrente = r2(lead.recurrente + extrasLeadtion); // membresías/api/reselling = Leadtion recurrente
  lead.momento = r2(lead.momento); lead.recurrente = r2(lead.recurrente);
  lead.total = r2(lead.recurrente + lead.momento);
  agen.recurrente = r2(agen.recurrente); agen.momento = r2(agen.momento); agen.total = r2(agen.recurrente + agen.momento);
  sinClasificar = r2(sinClasificar);
  porCobrar = r2(porCobrar);
  const cobrado = r2(facturado - porCobrar);

  const serviciosTop = [...servMap.entries()]
    .map(([nombre, v]) => ({ nombre, veces: v.veces, ingreso: r2(v.ingreso) }))
    .sort((a, b) => b.ingreso - a.ingreso)
    .slice(0, 12);

  // 3) Clientes: nuevos y cancelados dentro del rango, activos hoy, y top LTV (histórico).
  const [nuevosRows, cancelRows, activosRows, ltvRows] = await Promise.all([
    consulta(`select count(*)::int n from public.clientes where fecha_activacion >= $1 and fecha_activacion < ($2::date + interval '1 month')`, [primerDesde, primerHasta]),
    consulta(`select count(*)::int n from public.clientes where fecha_cancelacion >= $1 and fecha_cancelacion < ($2::date + interval '1 month')`, [primerDesde, primerHasta]),
    consulta(`select count(*)::int n from public.clientes where estado_actual = 'activo'`),
    // LTV = total facturado histórico (neto antes de costos) por cliente. Aproximación
    // útil: suma de 'facturado' de todas sus facturas no anuladas (LLC descuenta pasarela).
    consulta(
      `select coalesce(c.nombre, f.cliente_nombre) nombre,
              sum(case when f.entidad='LLC' then f.facturado else 0 end) llc,
              sum(case when f.entidad<>'LLC' then f.facturado else 0 end) col,
              max(coalesce(f.tasa,0)) tasa
         from public.factura_mensual f
         left join public.clientes c on c.id = f.cliente_id
        where coalesce(f.estado,'') <> 'anulado' and (f.cliente_id is not null or f.cliente_nombre is not null)
        group by coalesce(c.nombre, f.cliente_nombre)`,
    ),
  ]);
  const tasaRef = tasaCache.get(hasta) ?? tasaCache.values().next().value ?? 4000;
  const topLTV = (ltvRows as Record<string, unknown>[])
    .map((r) => {
      const llc = calcLLC(Number(r.llc ?? 0), null).neto;
      const t = Number(r.tasa ?? 0) > 0 ? Number(r.tasa) : tasaRef;
      const col = t > 0 ? Number(r.col ?? 0) / t : 0;
      return { nombre: String(r.nombre ?? "—"), total: r2(llc + col) };
    })
    .filter((x) => x.total > 0)
    .sort((a, b) => b.total - a.total)
    .slice(0, 10);

  const margen = facturado > 0 ? r2((utilidad / facturado) * 100) : 0;
  const aporteCaja = r2(utilidad - inversiones);

  const totalFuente = [...fuenteMap.values()].reduce((s, v) => s + v, 0) || 1;
  const porFuente: SeccionTotal[] = [...fuenteMap.entries()]
    .map(([label, total]) => ({ label, total: r2(total), pct: Math.round((total / totalFuente) * 100) }))
    .sort((a, b) => b.total - a.total);

  const totalEgr = [...egrMap.values()].reduce((s, v) => s + v, 0) || 1;
  const egresosCat: SeccionTotal[] = [...egrMap.entries()]
    .map(([label, total]) => ({ label, total: r2(total), pct: Math.round((total / totalEgr) * 100) }))
    .sort((a, b) => b.total - a.total);

  const hayDatos = facturado > 0 || egresos > 0;

  return {
    desde, hasta, etiqueta: etiquetaRango(desde, hasta), hayDatos,
    resumen: { facturado, cobrado, porCobrar, egresos, utilidad, margen, inversiones, aporteCaja, diezmo },
    porFuente,
    unidades: { leadtion: lead, agencia: agen, sinClasificar },
    serviciosTop,
    egresosCat,
    clientes: {
      nuevos: Number((nuevosRows[0] as Record<string, unknown>)?.n ?? 0),
      cancelados: Number((cancelRows[0] as Record<string, unknown>)?.n ?? 0),
      activos: Number((activosRows[0] as Record<string, unknown>)?.n ?? 0),
      topLTV,
    },
    mensual,
  };
}
