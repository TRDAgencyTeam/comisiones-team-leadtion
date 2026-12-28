import "server-only";
import { consulta } from "@/lib/db";
import { calcLLC, calcCOL } from "@/lib/facturacion-calc";
import { primerDiaMes } from "@/lib/facturacion";
import { claveCliente, resumenDelMes, type EgresoRow } from "@/lib/egresos";
import { parseMonto } from "@/lib/numero";

/**
 * Agregador del INFORME financiero por rango de fechas (mes a mes).
 *
 * Fuente única de verdad = `resumenDelMes` (el cuadro oficial, que cuadra con el
 * Excel). REGLA: todo desglose tiene que sumar el total del que sale; lo que no se
 * puede repartir con datos reales se muestra como "sin desglose". Única excepción,
 * pedida por Mauro: los gastos de ene–ago 2026, que el Excel trae en un solo valor por
 * mes, se detallan con `egreso_detalle_historico` y se marcan como aproximados.
 * Stripe NO suma: solo define qué facturas están pagadas (cobrado vs por cobrar).
 */

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
type Fila = Record<string, unknown>;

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
export interface FuenteIng extends SeccionTotal { detalle: { concepto: string; total: number }[] }
export interface MesPunto { mes: string; ingresos: number; egresos: number; utilidad: number }
export interface UnidadIng { recurrente: number; momento: number; total: number }
/** Un concepto de egreso con los meses en que realmente se registró. */
export interface GastoItem { nombre: string; meses: string[]; usd: number; cop: number | null; nota?: string }
export interface PersonaMonto { nombre: string; monto: number; pagos: number; detalle?: string }

export interface EgresosDetalle {
  /** Categoría × mes. Suma exactamente el total de egresos que afectan la utilidad. */
  matriz: { label: string; porMes: number[]; total: number; pct: number }[];
  /** Lo que el cuadro trae en un solo valor y el detalle no alcanza a explicar. */
  sinDesglose: { meses: string[]; total: number };
  /** Meses cuyo detalle se reconstruyó (REG + listas del Excel), no salió de la plataforma. */
  reconstruidos: string[];
  nomina: (GastoItem & { area: string })[];
  nominaArea: { area: string; personas: number; usd: number }[];
  herramientas: GastoItem[];
  operativos: GastoItem[];
  credito: { cuotas: GastoItem[]; prestamos: { nombre: string; montoInicial: number; saldo: number; cuota: number; plazoMeses: number }[] };
  comisionesCS: { egreso: number; personas: PersonaMonto[]; registrado: number };
  afiliados: { egreso: number; personas: PersonaMonto[]; registrado: number };
  api: { mes: string; concepto: string; usd: number }[];
  otrosLeadtion: GastoItem[];
  comercial: GastoItem[];
  variables: GastoItem[];
  ajuste: number;
  caja: { mes: string; concepto: string; usd: number }[];
}

export interface InformeData {
  desde: string;
  hasta: string;
  etiqueta: string;
  meses: string[];
  hayDatos: boolean;
  resumen: {
    facturado: number;
    cobrado: number;
    porCobrar: number;
    egresos: number;
    utilidad: number;
    margen: number;
    inversiones: number;
    diezmo: number;
  };
  pendientes: { cliente: string; mes: string; neto: number; estado: string }[];
  porFuente: FuenteIng[];
  unidades: { leadtion: UnidadIng; agencia: UnidadIng; otros: number };
  servicios: { nombre: string; veces: number; ingreso: number }[];
  /** Facturas con varios servicios sin precio por servicio, por cliente. */
  sinDesgloseServ: { cliente: string; facturas: number; total: number }[];
  totalFacturas: number;
  clientes: { nuevos: number; cancelados: number; activos: number; facturados: number; top: { nombre: string; facturas: number; total: number }[] };
  egr: EgresosDetalle;
  mensual: MesPunto[];
}

/* ───────────────────────────── Ingresos ───────────────────────────── */

const F_LEADTION = "Leadtion (membresías + soporte)";
const F_API = "API WhatsApp vendida";
const F_RESEL = "Reselling (Leadtion)";
const F_RESERVA = "Reservas de Reactivación";
const F_WEB = "Mantenimiento web, hosting y dominios";
const F_AFIL = "Comisiones de afiliación (GHL, Brevo)";
const F_PART = "Participaciones y comisiones por venta";
const F_AJUSTE = "Ajuste de cuadre (cuadro oficial)";
const F_OTROS = "Otros ingresos";

/** Un "otro ingreso" se registra con un nombre distinto cada mes ("Leadtion (47) +
 *  Afiliado", "WhatsApp API $12 (18)"…). Aquí se une bajo su fuente real. */
function fuenteDeOtro(concepto: string, categoria: string | null): string {
  if (categoria === "leadtion") return F_LEADTION;
  if (categoria === "whatsapp_api") return F_API;
  if (categoria === "ajuste") return F_AJUSTE;
  if (categoria === "afiliado" || categoria === "afiliacion") return F_AFIL;
  if (categoria === "reserva") return F_RESERVA;
  if (categoria === "mantenimiento" || categoria === "hosting" || /dominio|hosting|mantenimiento/i.test(concepto)) return F_WEB;
  if (/elite agent|comisi[oó]n por venta/i.test(concepto)) return F_PART;
  return F_OTROS;
}

/** Servicio del catálogo que corresponde a un nombre escrito a mano en la factura. */
const CLAVE_POR_TEXTO: [RegExp, string][] = [
  [/canva/i, "licencia_canva"], [/social media/i, "social_media_advance"], [/google ads/i, "google_ads"],
  [/ads pro/i, "ads_pro_business"], [/seo/i, "seo_web"], [/reactivaci/i, "reactivacion"], [/level up/i, "level_up"],
  [/text ai|agente ia/i, "agente_ai"], [/grabaci/i, "grabacion_contenido"], [/hosting/i, "renov_hosting"],
  [/mantenimiento/i, "mantenimiento_web"], [/plan marketing|plan dynamic/i, "plan_ads_ia_crm"], [/meta ads/i, "meta_ads"],
];
const claveDeTexto = (t: string) => CLAVE_POR_TEXTO.find(([re]) => re.test(t))?.[1] ?? null;

const PLAN = "Plan Marketing Ads + IA + CRM";
/** Partes del texto de servicios, sin romper el "+" que es parte del nombre del plan. */
const partesDe = (servicios: string) =>
  servicios.replaceAll(PLAN, "Plan Marketing").split(" + ").map((x) => x.trim()).filter(Boolean);

const VARIOS = "Facturas con varios servicios (sin desglose por servicio)";

interface LineaInf { clave: string | null; nombre: string | null; peso: number }

/**
 * Reparte una factura en sus servicios. 1) Ítems guardados. 2) Desglose escrito
 * ("$597 + $397") solo si suma el total. 3) Si no hay forma de saber cuánto vale
 * cada servicio, NO se le asigna todo a uno: queda como "varios servicios".
 */
function lineasDeFactura(f: Fila, items: Fila[] | undefined): LineaInf[] {
  const clave = (f.servicio_clave as string) || null;
  const conMonto = (items ?? []).filter((i) => Number(i.monto ?? 0) > 0);
  if (conMonto.length) {
    return conMonto.map((i) => ({ clave: (i.servicio_clave as string) || claveDeTexto(String(i.concepto ?? "")), nombre: String(i.concepto ?? "Servicio"), peso: Number(i.monto) }));
  }
  const texto = String(f.servicios ?? "").trim();
  const partes = partesDe(texto);
  if (partes.length <= 1) return [{ clave: clave ?? claveDeTexto(texto), nombre: texto || null, peso: 1 }];
  if (partes.length === 2 && partes.some((p) => /^meta ads$/i.test(p)) && partes.some((p) => /^google ads$/i.test(p))) {
    return [{ clave: "meta_ads", nombre: "Meta Ads + Google Ads", peso: 1 }];
  }
  const montos = String(f.precio_desglose ?? "").replace(/\([^)]*\)/g, "").split(" + ")
    .map((s) => (/^\$?\s*[\d.,]+$/.test(s.trim()) ? parseMonto(s.trim()) : null));
  const suma = montos.reduce<number>((s, m) => s + (m ?? 0), 0);
  if (montos.length === partes.length && montos.every((m) => m != null) && Math.abs(suma - Number(f.facturado ?? 0)) < 1) {
    return partes.map((p, i) => ({
      // "Meta Ads" dentro de un cliente con el plan = el plan de marketing.
      clave: /^meta ads$/i.test(p) && clave ? clave : claveDeTexto(p) ?? clave, nombre: p, peso: montos[i]!,
    }));
  }
  // Componentes que ya son parte del plan de marketing (o hosting con su dominio): un solo servicio.
  const incluido = (p: string) => /^(meta ads|google ads|email marketing|plan marketing|leadtion( (crm|trd|text ai))?)$/i.test(p);
  if (partes.every(incluido) || partes.every((p) => /hosting|dominio/i.test(p))) return [{ clave: clave ?? claveDeTexto(texto), nombre: null, peso: 1 }];
  return [{ clave, nombre: VARIOS, peso: 1 }];
}

/* ───────────────────────────── Egresos ───────────────────────────── */

const G_SIN = "Diferencia sin detalle (cuadro)";
/** Categoría del informe para un egreso que afecta la utilidad. */
function grupoEgreso(categoria: string | null, subcategoria: string | null): string {
  const en = (v: string | null, arr: string[]) => arr.includes(v ?? "");
  if (categoria === "fijo" && subcategoria === "nomina") return "Nómina";
  if (categoria === "fijo" && en(subcategoria, ["servicio_publico", "otro"])) return "Operativos fijos";
  if (categoria === "fijo" && en(subcategoria, ["herramienta", "hosting"])) return "Herramientas y hosting";
  if (categoria === "fijo" && subcategoria === "credito") return "Cuota crédito";
  if (categoria === "fijo") return G_SIN;
  if (categoria === "comision_comercial") return "Comisiones equipo comercial";
  if (en(categoria, ["comision", "api", "bono", "referido", "comision_banco"])) return "Operación Leadtion";
  if (categoria === "ajuste") return "Ajuste de cuadre";
  return "Gastos variables";
}

/** Une los gastos variables que cambian de nombre cada mes ("Weglot / M.Totalhealth"). */
const FAMILIA: [RegExp, string][] = [
  [/^gastos variables del mes/i, "Gastos variables sin desglose (Excel)"],
  [/bomberos/i, "Videos y gráficos de apoyo (bomberos)"],
  [/representaci[oó]n/i, "Gastos de representación"], [/grabaci[oó]n/i, "Grabación de contenido (tercerizada)"],
  [/publicidad leadtion/i, "Publicidad Leadtion"], [/weglot/i, "Weglot (traductor)"], [/google flow/i, "Google Flow (créditos)"],
  [/dominio/i, "Dominios y hosting (compras y renovaciones)"], [/clode|cloude|claude/i, "Claude (recargas)"], [/sowork/i, "Sowork (personas adicionales)"],
];
const familiaVariable = (c: string) => FAMILIA.find(([re]) => re.test(c))?.[1] ?? c.trim();

const familiaLeadtion = (e: EgresoRow) =>
  e.categoria === "bono" ? "Bonos por reactivación de clientes" : "Comisión retiro de banco";

type ConMes = EgresoRow;

/**
 * Cambia cada "Gastos Fijos" / "Gastos Variables del mes" del Excel por su detalle
 * histórico. El total del mes NO cambia: lo que el detalle no explica (o explica de más)
 * queda en una fila de diferencia. Las herramientas y la contadora que el cuadro tenía en
 * variables pasan a su categoría real, para ver el costo del año en un solo renglón.
 */
function desglosarHistorico(filas: ConMes[], hist: Fila[]): { filas: ConMes[]; meses: string[] } {
  const meses = new Set<string>();
  const out = filas.flatMap((e) => {
    const tipo = e.categoria === "fijo" && !e.subcategoria ? "fijo"
      : e.categoria === "variable" && /^gastos variables del mes/i.test(e.concepto) ? "variable" : null;
    const det = tipo ? hist.filter((h) => h.mes === e.mes && h.reemplaza === tipo) : [];
    if (!det.length) return [e];
    meses.add(e.mes);
    const nuevas: ConMes[] = det.map((h) => {
      const sub = String(h.subcategoria);
      return {
        ...e, id: -1, concepto: String(h.concepto), marca: (h.area as string) ?? null, valorUsd: Number(h.valor_usd),
        valorCop: h.valor_cop != null ? Number(h.valor_cop) : null,
        categoria: sub === "variable" ? "variable" : "fijo", subcategoria: sub === "variable" ? null : sub,
      };
    });
    const dif = r2(e.valorUsd - nuevas.reduce((s, n) => s + n.valorUsd, 0));
    if (dif) nuevas.push({ ...e, id: -1, concepto: G_SIN, valorUsd: dif, valorCop: null, categoria: "fijo", subcategoria: null });
    return nuevas;
  });
  return { filas: out, meses: [...meses].sort() };
}

/** Agrupa egresos por nombre: meses en que se registró, total USD y COP. */
function agrupar(filas: ConMes[], nombreDe: (e: ConMes) => string): GastoItem[] {
  const map = new Map<string, { nombre: string; meses: Set<string>; usd: number; cop: number; todosCop: boolean }>();
  for (const e of filas) {
    const nombre = nombreDe(e);
    const k = nombre.toLowerCase();
    const g = map.get(k) ?? { nombre, meses: new Set<string>(), usd: 0, cop: 0, todosCop: true };
    g.nombre = nombre; g.meses.add(e.mes); g.usd += e.valorUsd;
    if (e.valorCop != null) g.cop += e.valorCop; else g.todosCop = false;
    map.set(k, g);
  }
  return [...map.values()]
    .map((g) => ({ nombre: g.nombre, meses: [...g.meses].sort(), usd: r2(g.usd), cop: g.todosCop ? r2(g.cop) : null }))
    .sort((a, b) => b.usd - a.usd);
}

/** Nombre estable de una herramienta que se renombró ("Freepik" → "Freepik / Magnific"). */
function nombresHerramienta(filas: ConMes[]): (e: ConMes) => string {
  const nombres = [...new Set(filas.map((e) => e.concepto))];
  const canon = new Map<string, string>();
  for (const n of nombres) {
    const largo = nombres.filter((x) => x !== n && (x.startsWith(`${n} /`) || x.startsWith(`${n} | Cuenta General`)));
    canon.set(n, largo[0] ?? n);
  }
  return (e) => canon.get(e.concepto) ?? e.concepto;
}

function sumarPersonas(rows: Fila[]): PersonaMonto[] {
  return rows.map((r) => ({ nombre: String(r.nombre ?? "Sin asignar"), monto: r2(Number(r.monto ?? 0)), pagos: Number(r.pagos ?? 0), detalle: (r.detalle as string) || undefined }));
}

async function detalleEgresos(delCuadro: ConMes[], caja: ConMes[], meses: string[], total: number, d1: string, d2: string): Promise<EgresosDetalle> {
  const hist = await consulta(
    `select to_char(mes,'YYYY-MM') mes, reemplaza, subcategoria, concepto, area, valor_usd, valor_cop
       from public.egreso_detalle_historico where mes >= $1 and mes <= $2 order by mes, id`, [d1, d2]);
  const { filas: egresos, meses: reconstruidos } = desglosarHistorico(delCuadro, hist as Fila[]);
  const matrizMap = new Map<string, number[]>();
  for (const e of egresos) {
    const k = grupoEgreso(e.categoria, e.subcategoria);
    const fila = matrizMap.get(k) ?? meses.map(() => 0);
    fila[meses.indexOf(e.mes)]! += e.valorUsd;
    matrizMap.set(k, fila);
  }
  const matriz = [...matrizMap.entries()].map(([label, pm]) => {
    const t = r2(pm.reduce((s, v) => s + v, 0));
    return { label, porMes: pm.map(r2), total: t, pct: total > 0 ? Math.round((t / total) * 100) : 0 };
  }).sort((a, b) => b.total - a.total);

  const de = (grupo: string) => egresos.filter((e) => grupoEgreso(e.categoria, e.subcategoria) === grupo);
  const cat = (c: string) => egresos.filter((e) => e.categoria === c);
  const suma = (l: ConMes[]) => r2(l.reduce((s, e) => s + e.valorUsd, 0));

  const sin = de(G_SIN);
  const nomFilas = de("Nómina");
  const areaDe = new Map(nomFilas.map((e) => [e.concepto.toLowerCase(), e.marca ?? "—"]));
  const nomina = agrupar(nomFilas, (e) => e.concepto).map((p) => ({ ...p, area: areaDe.get(p.nombre.toLowerCase()) ?? "—" }));
  const areas = new Map<string, { personas: number; usd: number }>();
  for (const p of nomina) {
    const a = areas.get(p.area) ?? { personas: 0, usd: 0 };
    a.personas += 1; a.usd += p.usd; areas.set(p.area, a);
  }
  const herrFilas = de("Herramientas y hosting");

  const [prestamos, cs, afil] = await Promise.all([
    consulta(`select nombre, monto_inicial, saldo, cuota, plazo_meses from public.credito where activo`),
    // Comisiones CS efectivamente liquidadas, por persona y corte.
    consulta(
      `select c.nombre, sum(h.monto) monto, count(*) pagos
         from public.comision_hitos h left join public.colaboradores c on c.id = h.colaborador_id
        where h.fecha_corte >= $1 and h.fecha_corte < ($2::date + interval '1 month')
        group by c.nombre order by 2 desc`, [d1, d2]),
    // Pagos reales a cada afiliado (el afiliado se llega por el cliente referido).
    consulta(
      `select a.nombre, sum(p.monto) monto, count(*) pagos, string_agg(distinct ca.nombre, ', ') detalle
         from public.pagos_afiliados p
         left join public.clientes_afiliados ca on ca.ref = p.cliente_ref
         left join public.afiliados a on a.ref = ca.afiliado_ref
        where p.fecha_pago::date >= $1::date and p.fecha_pago::date < ($2::date + interval '1 month')
        group by a.nombre order by 2 desc`, [d1, d2]),
  ]);
  const personasCS = sumarPersonas(cs as Fila[]);
  const personasAf = sumarPersonas(afil as Fila[]);

  return {
    matriz,
    sinDesglose: { meses: [...new Set(sin.map((e) => e.mes))].sort(), total: suma(sin) },
    reconstruidos,
    nomina,
    nominaArea: [...areas.entries()].map(([area, a]) => ({ area, personas: a.personas, usd: r2(a.usd) })).sort((a, b) => b.usd - a.usd),
    herramientas: agrupar(herrFilas, nombresHerramienta(herrFilas)),
    operativos: agrupar(de("Operativos fijos"), (e) => e.concepto),
    credito: {
      cuotas: agrupar(de("Cuota crédito"), (e) => e.concepto),
      prestamos: (prestamos as Fila[]).map((p) => ({ nombre: String(p.nombre), montoInicial: Number(p.monto_inicial), saldo: Number(p.saldo), cuota: Number(p.cuota), plazoMeses: Number(p.plazo_meses) })),
    },
    comisionesCS: { egreso: suma(cat("comision")), personas: personasCS, registrado: r2(personasCS.reduce((s, p) => s + p.monto, 0)) },
    afiliados: { egreso: suma(cat("referido")), personas: personasAf, registrado: r2(personasAf.reduce((s, p) => s + p.monto, 0)) },
    api: cat("api").map((e) => ({ mes: e.mes, concepto: e.concepto, usd: e.valorUsd })).sort((a, b) => a.mes.localeCompare(b.mes)),
    otrosLeadtion: agrupar([...cat("bono"), ...cat("comision_banco")], familiaLeadtion),
    comercial: agrupar(cat("comision_comercial"), (e) => e.concepto),
    variables: agrupar(de("Gastos variables"), (e) => familiaVariable(e.concepto)),
    ajuste: suma(cat("ajuste")),
    caja: caja.map((e) => ({ mes: e.mes, concepto: e.concepto, usd: r2(e.valorUsd) })).filter((e) => e.usd !== 0),
  };
}

/* ───────────────────────────── Informe ───────────────────────────── */

export async function agregarInforme(desde: string, hasta: string): Promise<InformeData> {
  const meses = mesesEnRango(desde, hasta);
  const primerDesde = primerDiaMes(desde);
  const primerHasta = primerDiaMes(hasta);

  // 1) Cuadro oficial mes a mes (fuente única de verdad).
  const resumenes = await Promise.all(meses.map((m) => resumenDelMes(m)));

  let facturado = 0, egresos = 0, utilidad = 0, inversiones = 0, diezmo = 0;
  const fuenteMap = new Map<string, { total: number; detalle: Map<string, number> }>();
  const sumarFuente = (label: string, valor: number, concepto?: string) => {
    if (!valor) return;
    const f = fuenteMap.get(label) ?? { total: 0, detalle: new Map<string, number>() };
    f.total += valor;
    if (concepto) f.detalle.set(concepto, (f.detalle.get(concepto) ?? 0) + valor);
    fuenteMap.set(label, f);
  };
  const mensual: MesPunto[] = [];
  const egrFilas: ConMes[] = [];
  const cajaFilas: ConMes[] = [];
  resumenes.forEach((r, i) => {
    facturado += r.ingresos.total;
    egresos += r.egresos.totalAfectan;
    utilidad += r.utilidadBruta;
    inversiones += r.cajaOficial;
    diezmo += r.diezmo;
    sumarFuente("Clientes USA", r.ingresos.clientesUsa);
    sumarFuente("Clientes Colombia", r.ingresos.clientesCol);
    sumarFuente(F_LEADTION, r.ingresos.leadtion);
    sumarFuente(F_API, r.ingresos.apiVendida);
    sumarFuente(F_RESEL, r.ingresos.reselling);
    for (const o of r.ingresos.otros) {
      const fuente = fuenteDeOtro(o.concepto, o.categoria);
      const conDetalle = [F_WEB, F_PART, F_OTROS, F_RESERVA].includes(fuente);
      sumarFuente(fuente, o.valorUsd, conDetalle ? o.concepto : undefined);
    }
    egrFilas.push(...r.egresos.afectanUtilidad);
    cajaFilas.push(...r.egresos.saleDeCaja.filter((e) => e.categoria !== "diezmo"));
    mensual.push({ mes: meses[i]!, ingresos: r2(r.ingresos.total), egresos: r2(r.egresos.totalAfectan), utilidad: r2(r.utilidadBruta) });
  });
  facturado = r2(facturado); egresos = r2(egresos); utilidad = r2(utilidad); inversiones = r2(inversiones); diezmo = r2(diezmo);

  // 2) Facturas del rango con sus ítems: unidades, servicios, clientes y cartera.
  const [facturas, items, catalogo] = await Promise.all([
    consulta(
      `select f.id, f.entidad, to_char(f.mes,'YYYY-MM') mes, f.facturado, f.medio, f.iva_pct, f.estado, f.tasa,
              coalesce(f.recurrente,false) rec, f.servicio_clave, f.servicios, f.precio_desglose, f.cliente_id,
              coalesce(c.nombre, f.cliente_nombre) cliente
         from public.factura_mensual f left join public.clientes c on c.id = f.cliente_id
        where f.mes >= $1 and f.mes <= $2 and coalesce(f.estado,'') <> 'anulado' order by f.mes, f.id`, [primerDesde, primerHasta]),
    consulta(
      `select i.factura_id, i.servicio_clave, i.concepto, i.monto
         from public.factura_item i join public.factura_mensual f on f.id = i.factura_id
        where f.mes >= $1 and f.mes <= $2 order by i.orden, i.id`, [primerDesde, primerHasta]),
    consulta(`select clave, nombre, categoria, marca from public.servicio_catalogo`),
  ]);
  const itemsDe = new Map<number, Fila[]>();
  for (const it of items as Fila[]) {
    const id = Number(it.factura_id);
    itemsDe.set(id, [...(itemsDe.get(id) ?? []), it]);
  }
  const cat = new Map((catalogo as Fila[]).map((c) => [String(c.clave), c]));

  // Misma tasa que usó el Resumen de cada mes, para que los netos sean idénticos.
  const tasaMes = new Map(meses.map((m, i) => [m, resumenes[i]!.tasa]));

  const lead: UnidadIng = { recurrente: 0, momento: 0, total: 0 };
  const agen: UnidadIng = { recurrente: 0, momento: 0, total: 0 };
  let porCobrar = 0, totalFacturas = 0;
  const pendientes: InformeData["pendientes"] = [];
  const servMap = new Map<string, { veces: number; ingreso: number }>();
  const cliMap = new Map<string, { nombre: string; facturas: number; total: number }>();
  const variosMap = new Map<string, { cliente: string; facturas: number; total: number }>();

  for (const f of facturas as Fila[]) {
    const mesF = String(f.mes);
    const tasa = f.tasa != null ? Number(f.tasa) : (tasaMes.get(mesF) ?? 0);
    const neto = f.entidad === "LLC"
      ? calcLLC(Number(f.facturado ?? 0), (f.medio as string) ?? null).neto
      : calcCOL(Number(f.facturado ?? 0), Number(f.iva_pct ?? 0), tasa).netoUsd;
    if (!neto) continue;
    totalFacturas += neto;

    // Cada servicio suma SOLO su parte (el neto se reparte según el monto de cada ítem).
    const lineas = lineasDeFactura(f, itemsDe.get(Number(f.id)));
    const peso = lineas.reduce((s, l) => s + l.peso, 0) || 1;
    for (const l of lineas) {
      const valor = neto * (l.peso / peso);
      const c = l.clave ? cat.get(l.clave) : undefined;
      // La unidad la define el SERVICIO, no la etiqueta del cliente.
      const unidad = c?.marca === "leadtion" ? lead : agen;
      if (Boolean(f.rec) && c?.categoria !== "puntual") unidad.recurrente += valor; else unidad.momento += valor;
      const nombre = l.clave === "multa_mora" ? "Multas por mora"
        : l.nombre === VARIOS || l.nombre === "Meta Ads + Google Ads" ? l.nombre
        : (c?.nombre as string) ?? l.nombre ?? "Otros servicios";
      const s = servMap.get(nombre) ?? { veces: 0, ingreso: 0 };
      s.veces += 1; s.ingreso += valor; servMap.set(nombre, s);
    }

    const nombreCli = String(f.cliente ?? "—");
    const k = claveCliente(nombreCli);
    if (lineas[0]?.nombre === VARIOS) {
      const v = variosMap.get(k) ?? { cliente: nombreCli, facturas: 0, total: 0 };
      v.facturas += 1; v.total += neto; variosMap.set(k, v);
    }
    const cl = cliMap.get(k) ?? { nombre: nombreCli, facturas: 0, total: 0 };
    if (nombreCli.length < cl.nombre.length) cl.nombre = nombreCli;
    cl.facturas += 1; cl.total += neto; cliMap.set(k, cl);

    if (String(f.estado) !== "pagado") {
      porCobrar += neto;
      pendientes.push({ cliente: nombreCli, mes: mesF, neto: r2(neto), estado: String(f.estado) });
    }
  }
  totalFacturas = r2(totalFacturas); porCobrar = r2(porCobrar);

  const fuente = (l: string) => fuenteMap.get(l)?.total ?? 0;
  lead.recurrente += fuente(F_LEADTION) + fuente(F_API) + fuente(F_RESEL);
  lead.momento += fuente(F_RESERVA);
  agen.momento += fuente(F_WEB);
  for (const u of [lead, agen]) { u.recurrente = r2(u.recurrente); u.momento = r2(u.momento); u.total = r2(u.recurrente + u.momento); }
  const otros = r2(fuente(F_AFIL) + fuente(F_PART) + fuente(F_OTROS) + fuente(F_AJUSTE));

  // 3) Clientes del directorio + detalle de egresos.
  const [nuevosRows, cancelRows, activosRows, egr] = await Promise.all([
    consulta(`select count(*)::int n from public.clientes where fecha_activacion >= $1 and fecha_activacion < ($2::date + interval '1 month')`, [primerDesde, primerHasta]),
    consulta(`select count(*)::int n from public.clientes where fecha_cancelacion >= $1 and fecha_cancelacion < ($2::date + interval '1 month')`, [primerDesde, primerHasta]),
    consulta(`select count(*)::int n from public.clientes where estado_actual = 'activo' and fecha_activacion is not null`),
    detalleEgresos(egrFilas, cajaFilas, meses, egresos, primerDesde, primerHasta),
  ]);
  const n = (rows: unknown[]) => Number((rows[0] as Fila | undefined)?.n ?? 0);

  return {
    desde, hasta, etiqueta: etiquetaRango(desde, hasta), meses,
    hayDatos: facturado > 0 || egresos > 0,
    resumen: {
      facturado, cobrado: r2(facturado - porCobrar), porCobrar, egresos, utilidad,
      margen: facturado > 0 ? r2((utilidad / facturado) * 100) : 0, inversiones, diezmo,
    },
    pendientes,
    porFuente: [...fuenteMap.entries()]
      .map(([label, f]) => ({
        label, total: r2(f.total), pct: facturado > 0 ? Math.round((f.total / facturado) * 100) : 0,
        detalle: [...f.detalle.entries()].map(([concepto, total]) => ({ concepto, total: r2(total) })).sort((a, b) => b.total - a.total),
      }))
      .sort((a, b) => b.total - a.total),
    unidades: { leadtion: lead, agencia: agen, otros },
    servicios: [...servMap.entries()].map(([nombre, v]) => ({ nombre, veces: v.veces, ingreso: r2(v.ingreso) })).sort((a, b) => b.ingreso - a.ingreso),
    sinDesgloseServ: [...variosMap.values()].map((v) => ({ ...v, total: r2(v.total) })).sort((a, b) => b.total - a.total),
    totalFacturas,
    clientes: {
      nuevos: n(nuevosRows), cancelados: n(cancelRows), activos: n(activosRows), facturados: cliMap.size,
      top: [...cliMap.values()].map((c) => ({ ...c, total: r2(c.total) })).sort((a, b) => b.total - a.total).slice(0, 15),
    },
    egr,
    mensual,
  };
}
