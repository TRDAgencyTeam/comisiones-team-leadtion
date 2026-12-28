import { soloAdmin } from "@/lib/sesion";
import { consulta } from "@/lib/db";
import { primerDiaMes } from "@/lib/facturacion";
import { resumenDelMes, tendenciaMensual, tendenciaRecurrencia } from "@/lib/egresos";
import { ClientesHeader } from "@/components/ClientesHeader";
import { TendenciaChart } from "@/components/TendenciaChart";
import { DonutChart } from "@/components/DonutChart";
import { ResumenGastos } from "@/components/ResumenGastos";
import { RecurrenciaCard } from "@/components/RecurrenciaCard";
import { TendenciaRecurrenciaCard } from "@/components/TendenciaRecurrenciaCard";
import { CoberturaCard } from "@/components/CoberturaCard";
import { coberturaPorNegocio } from "@/lib/cobertura";
import { ExportarInforme } from "@/components/ExportarInforme";
import { mesHoyISO } from "@/lib/fecha";

export const metadata = { title: "Resumen del mes" };
export const dynamic = "force-dynamic";

const usd = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
const cop = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(n);
const usd2 = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);
const mesISO = () => mesHoyISO();

const enLista = (v: string | null, arr: string[]) => arr.includes(v ?? "");
/** Agrupa los gastos que afectan la utilidad por categoría (resumen, no fila a fila).
 *  Los grupos automáticos (Operación Leadtion, Comisiones comercial) traen su
 *  detalle línea a línea para verlo desglosado y verificar que no se duplique. */
function agruparGastos(filas: { categoria: string | null; subcategoria: string | null; valorUsd: number; concepto: string }[]) {
  type G = { label: string; total: number; count: number; unidad: string; detalle: { label: string; valor: number }[] };
  const nuevo = (label: string, unidad: string): G => ({ label, total: 0, count: 0, unidad, detalle: [] });
  const g: Record<string, G> = {
    nomina: nuevo("Nómina", "personas"),
    oper: nuevo("Operativos fijos", "conceptos"),
    tools: nuevo("Herramientas & Hosting", "herramientas"),
    credito: nuevo("Cuota crédito", "cuotas"),
    fijo: nuevo("Gastos fijos", "conceptos"),
    lead: nuevo("Operación Leadtion", "conceptos"),
    comercial: nuevo("Comisiones equipo comercial", "conceptos"),
    var: nuevo("Gastos variables del mes", "conceptos"),
  };
  const conDetalle = new Set(["lead", "comercial"]);
  for (const e of filas) {
    let k: string;
    if (e.categoria === "fijo" && e.subcategoria === "nomina") k = "nomina";
    else if (e.categoria === "fijo" && enLista(e.subcategoria, ["servicio_publico", "otro"])) k = "oper";
    else if (e.categoria === "fijo" && enLista(e.subcategoria, ["herramienta", "hosting"])) k = "tools";
    else if (e.categoria === "fijo" && e.subcategoria === "credito") k = "credito";
    else if (e.categoria === "fijo") k = "fijo";
    else if (e.categoria === "comision_comercial") k = "comercial";
    else if (enLista(e.categoria, ["comision", "api", "bono", "referido", "comision_banco"])) k = "lead";
    else k = "var";
    g[k]!.total += e.valorUsd; g[k]!.count += 1;
    if (conDetalle.has(k)) g[k]!.detalle.push({ label: e.concepto, valor: e.valorUsd });
  }
  return Object.values(g).filter((x) => x.count > 0);
}

function delta(actual: number, previo: number): { txt: string; dn: boolean } | null {
  if (!previo || previo <= 0) return null;
  const p = Math.round(((actual - previo) / previo) * 100);
  return { txt: `${p >= 0 ? "▲" : "▼"} ${Math.abs(p)}%`, dn: p < 0 };
}

export default async function ResumenPage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  await soloAdmin();
  const sp = await searchParams;
  const mes = sp.mes && /^\d{4}-\d{2}$/.test(sp.mes) ? sp.mes : mesISO();

  const [r, tendencia, tendRec, cnt] = await Promise.all([
    resumenDelMes(mes),
    tendenciaMensual(mes, 8),
    tendenciaRecurrencia(mes, 6),
    consulta(
      `select count(*) filter (where recurrente) rec, count(*) filter (where not recurrente) mom
         from public.factura_mensual where mes = $1 and estado <> 'anulado'`,
      [primerDiaMes(mes)],
    ),
  ]);
  // Cobertura solo del mes en curso (usa costos/comisiones actuales, no históricos).
  const cobertura = mes === mesISO()
    ? await coberturaPorNegocio(r.recurrencia.fijaNeto, r.ingresos.leadtion + r.ingresos.reselling)
    : null;
  const rec = Number(cnt[0]?.rec ?? 0), mom = Number(cnt[0]?.mom ?? 0);
  const prev = tendencia.length >= 2 ? tendencia[tendencia.length - 2]! : null;
  const dIng = prev ? delta(r.ingresos.total, prev.ingresos) : null;
  // Utilidad del mes = ingresos − egresos (columna "Utilidad" del cuadro, antes del diezmo).
  const prevBruta = prev ? prev.ingresos - prev.egresosUtilidad : 0;
  const dUtil = prev ? delta(r.utilidadBruta, prevBruta) : null;
  const margenBruto = r.ingresos.total > 0 ? Math.round((r.utilidadBruta / r.ingresos.total) * 100) : 0;
  const aporteCaja = Math.round((r.utilidadBruta - r.cajaOficial) * 100) / 100;
  const gruposGasto = agruparGastos(r.egresos.afectanUtilidad);
  const egresosTotales = r.egresos.totalAfectan + r.cajaOficial;

  return (
    <main className="cf">
      <ClientesHeader mes={mes} activo="resumen" tasa={r.tasa} navMes />

      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 10 }}>
        <ExportarInforme mesActual={mes} />
      </div>

      <div className="cf-kpis">
        <div className="cf-kpi hero">
          <div className="lbl">Total ingresos del mes</div>
          <div className="big">{usd(r.ingresos.total)}</div>
          <div className="sub">USD · {new Intl.NumberFormat("es-CO", { notation: "compact", maximumFractionDigits: 1 }).format(r.ingresos.total * r.tasa)} COP</div>
          {dIng && <div className="cf-delta">{dIng.txt} vs. mes anterior</div>}
        </div>
        <div className="cf-kpi"><div className="lbl">Egresos del mes</div><div className="big">{usd(r.egresos.totalAfectan)}</div><div className="sub">gastos que afectan la utilidad</div></div>
        <div className="cf-kpi"><div className="lbl">Utilidad del mes</div><div className="big">{usd(r.utilidadBruta)}</div><div className="sub">ingresos − egresos · {margenBruto}% margen</div>{dUtil && <div className={`cf-delta${dUtil.dn ? " dn" : ""}`}>{dUtil.txt} vs. mes anterior</div>}</div>
        <div className="cf-kpi"><div className="lbl">Clientes activos</div><div className="big">{rec + mom}</div><div className="sub" style={{ display: "flex", gap: 6, marginTop: 6 }}><span className="cf-chip llc">{rec} recurrentes</span><span className="cf-chip col">{mom} del momento</span></div></div>
      </div>

      <div className="cf-charts">
        <div className="cf-card">
          <h3>Tendencia de ingresos vs egresos <span className="cf-legend">· egresos que afectan la utilidad · pasa el cursor</span></h3>
          <TendenciaChart datos={tendencia.map((t) => ({ mes: t.mes, ingresos: t.ingresos, neta: t.neta, egresos: t.egresosUtilidad }))} />
        </div>
        <div className="cf-card"><h3>Ingresos por fuente</h3><DonutChart fuentes={r.ingresos.porFuente} total={r.ingresos.total} /></div>
      </div>

      <RecurrenciaCard
        fijaNeto={r.recurrencia.fijaNeto} fijaClientes={r.recurrencia.fijaClientes}
        momentoNeto={r.recurrencia.momentoNeto} momentoClientes={r.recurrencia.momentoClientes}
        leadtionRec={r.ingresos.leadtion + r.ingresos.reselling} apiVendida={r.ingresos.apiVendida}
      />

      <TendenciaRecurrenciaCard datos={tendRec} />

      {cobertura && <CoberturaCard cobertura={cobertura} />}

      <div className="cf-ie">
        <div className="cf-card">
          <h3>Ingresos</h3>
          <div className="cf-li"><span>Clientes USA (LLC)</span><b>{usd2(r.ingresos.clientesUsa)}</b></div>
          <div className="cf-li"><span>Clientes Colombia <small style={{ color: "var(--faint)" }}>antes de IVA ÷ tasa</small></span><b>{usd2(r.ingresos.clientesCol)}</b></div>
          {r.ingresos.colombiaCop.antes > 0 && (
            <div className="cf-li-det">
              <span>Facturado antes de IVA</span><b>{cop(r.ingresos.colombiaCop.antes)}</b>
              <span>+ IVA (se cobra, no es ganancia)</span><b>{cop(r.ingresos.colombiaCop.iva)}</b>
              <span>= Total cobrado con IVA</span><b>{cop(r.ingresos.colombiaCop.conIva)}</b>
            </div>
          )}
          {r.ingresos.leadtion > 0 && <div className="cf-li"><span>Leadtion (membresías + soporte) <small style={{ color: "var(--faint)" }}>licencias</small></span><b>{usd2(r.ingresos.leadtion)}</b></div>}
          {r.ingresos.apiVendida > 0 && <div className="cf-li"><span>API WhatsApp vendida <small style={{ color: "var(--faint)" }}>{r.ingresos.apiVendidaCuentas} cuentas · $12 c/u (bruto; costo en egresos)</small></span><b>{usd2(r.ingresos.apiVendida)}</b></div>}
          <div className="cf-li"><span>Reselling (Leadtion) <small style={{ color: "var(--faint)" }}>lo reportas a fin de mes</small></span><b>{usd2(r.ingresos.reselling)}</b></div>
          {r.ingresos.otros.map((o) => (<div key={o.id} className="cf-li"><span>{o.concepto}</span><b>{usd2(o.valorUsd)}</b></div>))}
          <div className="cf-li tot"><span>Total ingresos</span><b>{usd2(r.ingresos.total)}</b></div>
        </div>
        <ResumenGastos grupos={gruposGasto} totalAfectan={r.egresos.totalAfectan} totalCaja={r.cajaOficial} egresosTotales={egresosTotales} tasa={r.tasa} />
      </div>

      <div className="cf-util-strip">
        <div className="cf-util"><div className="lbl">Utilidad del mes</div><div className="v">{usd2(r.utilidadBruta)}</div></div>
        <div className="cf-util"><div className="lbl">− Inversiones y gastos (incl. diezmo {usd(r.diezmo)})</div><div className="v">−{usd2(r.cajaOficial)}</div></div>
        <div className="cf-util net"><div className="lbl">= Aporte a caja del mes</div><div className="v">{usd2(aporteCaja)}</div></div>
      </div>

      <p className="cf-nota">La utilidad del mes es ingresos − egresos. De esa utilidad salen las inversiones y gastos (incluido el diezmo del 10%); lo que queda es el aporte a la caja. La caja disponible acumulada la ves en la pestaña Caja.</p>
    </main>
  );
}
