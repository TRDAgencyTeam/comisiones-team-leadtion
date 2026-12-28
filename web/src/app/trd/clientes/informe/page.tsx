import type { ReactNode } from "react";
import { soloAdmin } from "@/lib/sesion";
import { agregarInforme, type GastoItem, type InformeData, type PersonaMonto } from "@/lib/informe";
import { mesHoyISO } from "@/lib/fecha";
import { AREAS } from "@/lib/catalogos";
import { BotonImprimir } from "./BotonImprimir";

export const metadata = { title: "Informe financiero" };
export const dynamic = "force-dynamic";

const usd = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
const usd2 = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
const cop = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(n);
const num0 = (n: number) => (Math.round(n) === 0 ? "–" : new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 }).format(n));

const MES_CORTO = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
const mesCorto = (m: string) => MES_CORTO[Number(m.slice(5, 7)) - 1]!;
const mesAnio = (m: string) => `${mesCorto(m)} ${m.slice(0, 4)}`;

/** "Sep–Dic" si son seguidos; "Sep, Nov" si hay huecos. */
function textoMeses(ms: string[]): string {
  if (!ms.length) return "—";
  const idx = ms.map((m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)));
  const seguidos = idx.every((v, i) => i === 0 || v === idx[i - 1]! + 1);
  if (ms.length === 1) return mesCorto(ms[0]!);
  return seguidos ? `${mesCorto(ms[0]!)}–${mesCorto(ms.at(-1)!)}` : ms.map(mesCorto).join(", ");
}
const areaLabel = (a: string) => AREAS.find((x) => x.value === a)?.label.split("— ")[1] ?? (a === "FL" ? "Freelance" : a === "—" ? "Sin área registrada" : a);

function BarrasMes({ datos }: { datos: InformeData["mensual"] }) {
  const max = Math.max(1, ...datos.map((d) => Math.max(d.ingresos, d.egresos)));
  const W = 720, H = 220, padL = 62, padB = 26, padT = 10;
  const innerW = W - padL - 8, innerH = H - padB - padT;
  const grupo = innerW / datos.length;
  const bw = Math.min(16, grupo / 3);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Ingresos vs egresos por mes" style={{ display: "block" }}>
      {[0, 0.5, 1].map((t) => {
        const y = padT + innerH * (1 - t);
        return (
          <g key={t}>
            <line x1={padL} y1={y} x2={W - 8} y2={y} stroke="#e7e7e7" strokeWidth={1} />
            <text x={padL - 6} y={y + 3} fontSize={9} fill="#777" textAnchor="end">{usd(max * t)}</text>
          </g>
        );
      })}
      {datos.map((d, i) => {
        const x = padL + i * grupo + grupo / 2;
        const hi = (d.ingresos / max) * innerH, he = (d.egresos / max) * innerH;
        return (
          <g key={d.mes}>
            <rect x={x - bw - 1} y={padT + innerH - hi} width={bw} height={Math.max(0, hi)} fill="#257de0" rx={2} />
            <rect x={x + 1} y={padT + innerH - he} width={bw} height={Math.max(0, he)} fill="#f47230" rx={2} />
            <text x={x} y={H - 10} fontSize={9} fill="#666" textAnchor="middle">{mesCorto(d.mes)}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Sub({ titulo, total, children }: { titulo: string; total?: string; children: ReactNode }) {
  return (
    <div className="inf-sub-sec">
      <h4><span>{titulo}</span>{total && <span>{total}</span>}</h4>
      {children}
    </div>
  );
}

/** Tabla de gastos: qué fue, en qué meses se registró y cuánto costó. */
function TablaGastos({ filas, conCop, total }: { filas: GastoItem[]; conCop?: boolean; total?: boolean }) {
  const suma = filas.reduce((s, f) => s + f.usd, 0);
  return (
    <table className="inf-tbl">
      <thead><tr><th>Concepto</th><th>Meses</th><th className="r">N.º</th>{conCop && <th className="r">COP</th>}<th className="r">Prom. mes</th><th className="r">Total USD</th></tr></thead>
      <tbody>
        {filas.map((f) => (
          <tr key={f.nombre}>
            <td>{f.nombre}</td><td className="m">{textoMeses(f.meses)}</td><td className="r">{f.meses.length}</td>
            {conCop && <td className="r">{f.cop != null ? cop(f.cop) : "—"}</td>}
            <td className="r">{usd2(f.usd / Math.max(1, f.meses.length))}</td><td className="r b">{usd2(f.usd)}</td>
          </tr>
        ))}
        {total && <tr className="t"><td>Total</td><td /><td />{conCop && <td />}<td /><td className="r">{usd2(suma)}</td></tr>}
      </tbody>
    </table>
  );
}

/** Pagos por persona y, si no cuadra con el egreso del período, la diferencia a la vista. */
function TablaPersonas({ filas, egreso, registrado, colDetalle }: { filas: PersonaMonto[]; egreso: number; registrado: number; colDetalle?: string }) {
  const dif = Math.round((egreso - registrado) * 100) / 100;
  return (
    <table className="inf-tbl">
      <thead><tr><th>Persona</th>{colDetalle && <th>{colDetalle}</th>}<th className="r">Pagos</th><th className="r">Total USD</th></tr></thead>
      <tbody>
        {filas.map((p) => (
          <tr key={p.nombre}><td>{p.nombre}</td>{colDetalle && <td className="m">{p.detalle ?? "—"}</td>}<td className="r">{p.pagos}</td><td className="r b">{usd2(p.monto)}</td></tr>
        ))}
        {Math.abs(dif) >= 0.01 && <tr><td className="m">Aún sin liquidar o sin persona asignada</td>{colDetalle && <td />}<td /><td className="r m">{usd2(dif)}</td></tr>}
        <tr className="t"><td>Egreso del período</td>{colDetalle && <td />}<td /><td className="r">{usd2(egreso)}</td></tr>
      </tbody>
    </table>
  );
}

const SECCIONES = "resumen,graf,ingresos,momento,serv,clientes,egresos,nomina,herr,oplead,variables,rentab";

export default async function InformePage({ searchParams }: { searchParams: Promise<{ desde?: string; hasta?: string; sec?: string }> }) {
  await soloAdmin();
  const sp = await searchParams;
  const hoy = mesHoyISO();
  const re = /^\d{4}-\d{2}$/;
  const desde = sp.desde && re.test(sp.desde) ? sp.desde : hoy;
  const hastaRaw = sp.hasta && re.test(sp.hasta) ? sp.hasta : hoy;
  const hasta = hastaRaw < desde ? desde : hastaRaw;
  const sec = new Set((sp.sec ?? SECCIONES).split(",").map((s) => s.trim()).filter(Boolean));

  const d = await agregarInforme(desde, hasta);

  if (!d.hayDatos) {
    return (
      <div className="inf-wrap">
        <p style={{ padding: 24 }}>No hay datos financieros en el período <b>{d.etiqueta}</b>. Elige otro rango.</p>
      </div>
    );
  }

  const fechaGen = new Date().toLocaleDateString("es-CO", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Bogota" });
  const e = d.egr;
  const u = d.unidades;
  const pctDe = (n: number, t: number) => (t > 0 ? `${Math.round((n / t) * 100)}%` : "0%");

  // Indicadores solo sobre los meses que sí tienen nómina detallada.
  const mesesNom = new Set(e.nomina.flatMap((p) => p.meses));
  const ingNom = d.mensual.filter((m) => mesesNom.has(m.mes)).reduce((s, m) => s + m.ingresos, 0);
  const totNom = e.nomina.reduce((s, p) => s + p.usd, 0);
  const totHerr = e.herramientas.reduce((s, h) => s + h.usd, 0);
  const mesesHerr = new Set(e.herramientas.flatMap((h) => h.meses)).size;
  const sin = e.sinDesglose;
  const notaSin = e.reconstruidos.length > 0
    ? <p className="inf-nota">{textoMeses(e.reconstruidos)}: el total de cada mes es el del cuadro oficial. La nómina sale del registro contable (REG); herramientas, operativos y crédito son aproximados, según la lista de gastos fijos del Excel. Lo que no coincide queda en &quot;Diferencia sin detalle&quot; ({usd2(sin.total)}).</p>
    : null;
  const totalCaja = e.caja.reduce((s, c) => s + c.usd, 0) + d.resumen.diezmo;
  const redondeo = Math.round((d.resumen.inversiones - totalCaja) * 100) / 100;

  return (
    <div className="inf-wrap">
      <style>{`
        .inf-wrap{max-width:820px;margin:0 auto;padding:16px;color:#1a1a1a;-webkit-print-color-adjust:exact;print-color-adjust:exact;}
        .inf-toolbar{display:flex;justify-content:flex-end;gap:8px;margin-bottom:12px;}
        .inf-print{background:#1a1a1a;color:#fff;border:none;border-radius:8px;padding:9px 18px;font-size:14px;cursor:pointer;}
        .inf-sheet{background:#fff;border:0.5px solid #e2e2e2;border-radius:6px;padding:30px 34px;}
        .inf-head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #1a1a1a;padding-bottom:12px;margin-bottom:20px;}
        .inf-h1{font-size:19px;font-weight:600;margin:0;color:#1a1a1a;}
        .inf-sub{color:#666;font-size:12px;}
        .inf-hero-lbl{color:#666;font-size:11px;text-transform:uppercase;letter-spacing:.04em;margin-bottom:2px;}
        .inf-hero{font-size:32px;font-weight:600;line-height:1;margin-bottom:14px;}
        .inf-kpis{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:16px;}
        .inf-kpi{flex:1;min-width:120px;border-radius:6px;padding:10px 12px;background:#f4f4f4;}
        .inf-kpi .k{font-size:11px;color:#666;}
        .inf-kpi .v{font-size:16px;font-weight:600;color:#1a1a1a;}
        .inf-sec{margin-top:26px;}
        .inf-sec h3{font-size:15px;font-weight:600;margin:0 0 10px;border-bottom:1px solid #1a1a1a;padding-bottom:5px;color:#1a1a1a;}
        .inf-sub-sec{margin-top:16px;}
        .inf-sub-sec h4{display:flex;justify-content:space-between;font-size:12.5px;font-weight:600;margin:0 0 4px;color:#1a1a1a;}
        .inf-tbl{width:100%;margin-top:0;border-collapse:collapse;font-size:11.5px;font-variant-numeric:tabular-nums;color:#1a1a1a;}
        .inf-tbl th{color:#666;text-align:left;font-weight:400;font-size:10.5px;text-transform:none;letter-spacing:0;background:none;border-bottom:0.5px solid #ccc;padding:4px 8px 4px 0;}
        .inf-tbl td{padding:3.5px 8px 3.5px 0;border-bottom:0.5px solid #efefef;color:#1a1a1a;}
        .inf-tbl th:last-child,.inf-tbl td:last-child{padding-right:0;}
        .inf-tbl .r{text-align:right;white-space:nowrap;}
        .inf-tbl .b{font-weight:500;}
        .inf-tbl .m{color:#777;}
        .inf-tbl .d td{color:#777;font-size:10.5px;padding-left:14px;border-bottom:none;padding-top:1px;padding-bottom:1px;}
        .inf-tbl .d td.r{padding-left:0;}
        .inf-tbl .t td{font-weight:600;border-top:0.5px solid #1a1a1a;border-bottom:none;}
        .inf-mat{font-size:9.5px;}
        .inf-mat th,.inf-mat td{padding-right:5px;font-size:9.5px;}
        .inf-nota{font-size:11px;color:#666;margin:8px 0 0;line-height:1.45;}
        .inf-foot{border-top:0.5px solid #e2e2e2;margin-top:26px;padding-top:8px;display:flex;justify-content:space-between;color:#888;font-size:10px;}
        @media print{
          @page{margin:14mm 12mm;}
          .inf-toolbar{display:none;}
          .inf-wrap{max-width:none;padding:0;}
          .inf-sheet{border:none;border-radius:0;padding:0;}
          .inf-tbl tr,.inf-kpis,.inf-corto{break-inside:avoid;}
          .inf-sec h3,.inf-sub-sec h4{break-after:avoid;}
          .inf-tbl thead{display:table-header-group;}
          .inf-sec{margin-top:20px;}
          .inf-foot{margin-top:12px;break-before:avoid;}
        }
      `}</style>

      <div className="inf-toolbar"><BotonImprimir /></div>

      <div className="inf-sheet">
        <div className="inf-head">
          <div>
            <h1 className="inf-h1">Informe financiero</h1>
            <div className="inf-sub">{d.etiqueta} · TRD / Leadtion</div>
          </div>
          <div style={{ textAlign: "right", color: "#777", fontSize: 11 }}>Generado<br />{fechaGen}</div>
        </div>

        {sec.has("resumen") && (
          <>
            <div className="inf-hero-lbl">Facturado en el período</div>
            <div className="inf-hero">{usd(d.resumen.facturado)}</div>
            <div className="inf-kpis">
              <div className="inf-kpi"><div className="k">Cobrado</div><div className="v">{usd(d.resumen.cobrado)}</div></div>
              <div className="inf-kpi"><div className="k">Por cobrar</div><div className="v">{usd(d.resumen.porCobrar)}</div></div>
              <div className="inf-kpi"><div className="k">Egresos</div><div className="v">{usd(d.resumen.egresos)}</div></div>
              <div className="inf-kpi"><div className="k">Utilidad</div><div className="v" style={{ color: d.resumen.utilidad >= 0 ? "#2b7a4b" : "#b23" }}>{usd(d.resumen.utilidad)}</div></div>
              <div className="inf-kpi"><div className="k">Margen</div><div className="v">{d.resumen.margen.toLocaleString("es-CO")}%</div></div>
            </div>
            {d.pendientes.length > 0 && (
              <Sub titulo="Qué está por cobrar" total={usd2(d.resumen.porCobrar)}>
                <table className="inf-tbl"><tbody>
                  {d.pendientes.map((p, i) => <tr key={i}><td>{p.cliente}</td><td className="m">{mesAnio(p.mes)}</td><td className="r b">{usd2(p.neto)}</td></tr>)}
                </tbody></table>
              </Sub>
            )}
          </>
        )}

        {sec.has("graf") && (
          <div className="inf-sec inf-corto">
            <h3>Ingresos vs egresos por mes</h3>
            <div style={{ display: "flex", gap: 16, fontSize: 11, color: "#666", marginBottom: 4 }}>
              <span><span style={{ display: "inline-block", width: 9, height: 9, background: "#257de0", borderRadius: 2, marginRight: 4 }} />Ingresos</span>
              <span><span style={{ display: "inline-block", width: 9, height: 9, background: "#f47230", borderRadius: 2, marginRight: 4 }} />Egresos</span>
            </div>
            <BarrasMes datos={d.mensual} />
          </div>
        )}

        {sec.has("ingresos") && (
          <div className="inf-sec">
            <h3>Ingresos</h3>
            <Sub titulo="Por unidad">
              <table className="inf-tbl">
                <thead><tr><th>Unidad</th><th className="r">Recurrente</th><th className="r">Del momento</th><th className="r">Total</th><th className="r">%</th></tr></thead>
                <tbody>
                  <tr><td>Leadtion <span className="m">(membresías, servicios, GHL)</span></td><td className="r">{usd2(u.leadtion.recurrente)}</td><td className="r">{usd2(u.leadtion.momento)}</td><td className="r b">{usd2(u.leadtion.total)}</td><td className="r">{pctDe(u.leadtion.total, d.resumen.facturado)}</td></tr>
                  <tr><td>Agencia <span className="m">(servicios)</span></td><td className="r">{usd2(u.agencia.recurrente)}</td><td className="r">{usd2(u.agencia.momento)}</td><td className="r b">{usd2(u.agencia.total)}</td><td className="r">{pctDe(u.agencia.total, d.resumen.facturado)}</td></tr>
                  {u.otros !== 0 && <tr><td>Otros <span className="m">(afiliaciones, participaciones, ajuste)</span></td><td /><td /><td className="r b">{usd2(u.otros)}</td><td className="r">{pctDe(u.otros, d.resumen.facturado)}</td></tr>}
                  <tr className="t"><td>Total facturado</td><td /><td /><td className="r">{usd2(d.resumen.facturado)}</td><td /></tr>
                </tbody>
              </table>
            </Sub>
            <Sub titulo="Por fuente">
              <table className="inf-tbl">
                <tbody>
                  {d.porFuente.flatMap((f) => [
                    <tr key={f.label}><td>{f.label}</td><td className="r b">{usd2(f.total)}</td><td className="r">{f.pct}%</td></tr>,
                    ...f.detalle.map((x) => <tr key={`${f.label}-${x.concepto}`} className="d"><td>{x.concepto}</td><td className="r">{usd2(x.total)}</td><td /></tr>),
                  ])}
                  <tr className="t"><td>Total facturado</td><td className="r">{usd2(d.resumen.facturado)}</td><td /></tr>
                </tbody>
              </table>
            </Sub>
          </div>
        )}

        {sec.has("momento") && (
          <div className="inf-sec inf-corto">
            <h3>Servicios del momento (puntuales)</h3>
            <table className="inf-tbl"><tbody>
              <tr><td>Leadtion</td><td className="r b">{usd2(u.leadtion.momento)}</td></tr>
              <tr><td>Agencia</td><td className="r b">{usd2(u.agencia.momento)}</td></tr>
              <tr className="t"><td>Total puntuales</td><td className="r">{usd2(u.leadtion.momento + u.agencia.momento)}</td></tr>
            </tbody></table>
          </div>
        )}

        {sec.has("serv") && d.servicios.length > 0 && (
          <div className="inf-sec">
            <h3>Servicios facturados</h3>
            <table className="inf-tbl">
              <thead><tr><th>Servicio</th><th className="r">Veces</th><th className="r">Ingreso</th></tr></thead>
              <tbody>
                {d.servicios.map((s) => <tr key={s.nombre}><td>{s.nombre}</td><td className="r">{s.veces}</td><td className="r b">{usd2(s.ingreso)}</td></tr>)}
                <tr className="t"><td>Total facturado a clientes (USA + Colombia)</td><td /><td className="r">{usd2(d.totalFacturas)}</td></tr>
              </tbody>
            </table>
            {d.sinDesgloseServ.length > 0 && (
              <Sub titulo="Facturas con varios servicios y un solo precio">
                <table className="inf-tbl">
                  <thead><tr><th>Cliente</th><th className="r">Facturas</th><th className="r">Total</th></tr></thead>
                  <tbody>{d.sinDesgloseServ.map((v) => <tr key={v.cliente}><td>{v.cliente}</td><td className="r">{v.facturas}</td><td className="r b">{usd2(v.total)}</td></tr>)}</tbody>
                </table>
                <p className="inf-nota">Estas facturas no guardan cuánto vale cada servicio, por eso no se reparten.</p>
              </Sub>
            )}
          </div>
        )}

        {sec.has("clientes") && (
          <div className="inf-sec">
            <h3>Clientes</h3>
            <div className="inf-kpis">
              <div className="inf-kpi"><div className="k">Con factura en el período</div><div className="v">{d.clientes.facturados}</div></div>
              <div className="inf-kpi"><div className="k">Nuevos en el directorio</div><div className="v">{d.clientes.nuevos}</div></div>
              <div className="inf-kpi"><div className="k">Cancelados</div><div className="v">{d.clientes.cancelados}</div></div>
              <div className="inf-kpi"><div className="k">Activos hoy</div><div className="v">{d.clientes.activos}</div></div>
            </div>
            <table className="inf-tbl">
              <thead><tr><th>Clientes que más facturaron en el período</th><th className="r">Facturas</th><th className="r">Total neto</th></tr></thead>
              <tbody>{d.clientes.top.map((c) => <tr key={c.nombre}><td>{c.nombre}</td><td className="r">{c.facturas}</td><td className="r b">{usd2(c.total)}</td></tr>)}</tbody>
            </table>
          </div>
        )}

        {sec.has("egresos") && e.matriz.length > 0 && (
          <div className="inf-sec">
            <h3>Egresos por categoría</h3>
            <div className="inf-kpis">
              <div className="inf-kpi"><div className="k">Total egresos</div><div className="v">{usd(d.resumen.egresos)}</div></div>
              <div className="inf-kpi"><div className="k">Promedio por mes</div><div className="v">{usd(d.resumen.egresos / d.meses.length)}</div></div>
              {ingNom > 0 && <div className="inf-kpi"><div className="k">Nómina / ingresos ({textoMeses([...mesesNom].sort())})</div><div className="v">{pctDe(totNom, ingNom)}</div></div>}
              {mesesHerr > 0 && <div className="inf-kpi"><div className="k">Herramientas por mes</div><div className="v">{usd(totHerr / mesesHerr)}</div></div>}
            </div>
            <table className={`inf-tbl ${d.meses.length <= 12 ? "inf-mat" : ""}`}>
              <thead><tr><th>US$</th>{d.meses.length <= 12 && d.meses.map((m) => <th key={m} className="r">{mesCorto(m)}</th>)}<th className="r">Total</th><th className="r">%</th></tr></thead>
              <tbody>
                {e.matriz.map((f) => (
                  <tr key={f.label}><td>{f.label}</td>{d.meses.length <= 12 && f.porMes.map((v, i) => <td key={i} className="r">{num0(v)}</td>)}<td className="r b">{num0(f.total)}</td><td className="r">{f.pct}%</td></tr>
                ))}
                <tr className="t"><td>Total</td>{d.meses.length <= 12 && d.mensual.map((m) => <td key={m.mes} className="r">{num0(m.egresos)}</td>)}<td className="r">{num0(d.resumen.egresos)}</td><td /></tr>
              </tbody>
            </table>
            {notaSin}
          </div>
        )}

        {sec.has("nomina") && e.nomina.length > 0 && (
          <div className="inf-sec">
            <h3>Nómina por persona</h3>
            <table className="inf-tbl">
              <thead><tr><th>Persona</th><th>Área</th><th>Meses</th><th className="r">N.º</th><th className="r">COP</th><th className="r">Total USD</th><th className="r">%</th></tr></thead>
              <tbody>
                {e.nomina.map((p) => (
                  <tr key={p.nombre}><td>{p.nombre}</td><td className="m">{areaLabel(p.area)}</td><td className="m">{textoMeses(p.meses)}</td><td className="r">{p.meses.length}</td><td className="r">{p.cop != null ? cop(p.cop) : "—"}</td><td className="r b">{usd2(p.usd)}</td><td className="r">{pctDe(p.usd, totNom)}</td></tr>
                ))}
                <tr className="t"><td>Total · {e.nomina.length} personas</td><td /><td /><td /><td className="r">{cop(e.nomina.reduce((s, p) => s + (p.cop ?? 0), 0))}</td><td className="r">{usd2(totNom)}</td><td /></tr>
              </tbody>
            </table>
            <Sub titulo="Por área">
              <table className="inf-tbl"><tbody>
                {e.nominaArea.map((a) => <tr key={a.area}><td>{areaLabel(a.area)}</td><td className="r m">{a.personas} {a.personas === 1 ? "persona" : "personas"}</td><td className="r b">{usd2(a.usd)}</td><td className="r">{pctDe(a.usd, totNom)}</td></tr>)}
              </tbody></table>
            </Sub>
            <p className="inf-nota">Salario fijo y pagos a freelance. Las comisiones van aparte.</p>
            {!sec.has("egresos") && notaSin}
          </div>
        )}

        {sec.has("herr") && (e.herramientas.length > 0 || e.operativos.length > 0 || e.credito.cuotas.length > 0) && (
          <div className="inf-sec">
            <h3>Herramientas, operativos y crédito</h3>
            {e.herramientas.length > 0 && <Sub titulo="Herramientas y hosting"><TablaGastos filas={e.herramientas} total /></Sub>}
            {e.operativos.length > 0 && <Sub titulo="Operativos fijos"><TablaGastos filas={e.operativos} conCop total /></Sub>}
            {e.credito.cuotas.length > 0 && (
              <Sub titulo="Crédito">
                <TablaGastos filas={e.credito.cuotas} conCop />
                {e.credito.prestamos.map((p) => (
                  <p key={p.nombre} className="inf-nota">{p.nombre}: monto inicial {cop(p.montoInicial)} a {p.plazoMeses} meses, cuota {cop(p.cuota)}, saldo registrado hoy {cop(p.saldo)}.</p>
                ))}
              </Sub>
            )}
            {!sec.has("egresos") && notaSin}
          </div>
        )}

        {sec.has("oplead") && (e.comisionesCS.egreso > 0 || e.afiliados.egreso > 0 || e.api.length > 0 || e.comercial.length > 0) && (
          <div className="inf-sec">
            <h3>Operación Leadtion y comisiones</h3>
            {e.afiliados.egreso + e.afiliados.registrado > 0 && <Sub titulo="Afiliados"><TablaPersonas filas={e.afiliados.personas} egreso={e.afiliados.egreso} registrado={e.afiliados.registrado} colDetalle="Clientes referidos" /></Sub>}
            {e.comisionesCS.egreso + e.comisionesCS.registrado > 0 && <Sub titulo="Comisiones del equipo Leadtion (CS)"><TablaPersonas filas={e.comisionesCS.personas} egreso={e.comisionesCS.egreso} registrado={e.comisionesCS.registrado} /></Sub>}
            {e.comercial.length > 0 && <Sub titulo="Comisiones del equipo comercial"><TablaGastos filas={e.comercial} /></Sub>}
            {e.api.length > 0 && (
              <Sub titulo="API de WhatsApp">
                <table className="inf-tbl"><tbody>
                  {e.api.map((a) => <tr key={a.mes}><td className="m">{mesAnio(a.mes)}</td><td>{a.concepto}</td><td className="r b">{usd2(a.usd)}</td></tr>)}
                  <tr className="t"><td>Total</td><td /><td className="r">{usd2(e.api.reduce((s, a) => s + a.usd, 0))}</td></tr>
                </tbody></table>
              </Sub>
            )}
            {e.otrosLeadtion.length > 0 && <Sub titulo="Bonos y costos bancarios"><TablaGastos filas={e.otrosLeadtion} /></Sub>}
          </div>
        )}

        {sec.has("variables") && (e.variables.length > 0 || e.caja.length > 0) && (
          <div className="inf-sec">
            <h3>Gastos variables e inversiones</h3>
            {e.variables.length > 0 && <Sub titulo="Gastos variables"><TablaGastos filas={e.variables} total /></Sub>}
            {(e.caja.length > 0 || d.resumen.diezmo > 0) && (
              <Sub titulo="Inversiones y gastos de caja (no bajan la utilidad)">
                <table className="inf-tbl"><tbody>
                  {e.caja.map((c, i) => <tr key={i}><td className="m">{mesAnio(c.mes)}</td><td>{c.concepto}</td><td className="r b">{usd2(c.usd)}</td></tr>)}
                  <tr><td className="m">Período</td><td>Diezmo (10% de la utilidad)</td><td className="r b">{usd2(d.resumen.diezmo)}</td></tr>
                  {Math.abs(redondeo) >= 0.01 && <tr><td /><td className="m">Diferencia con el cuadro oficial</td><td className="r m">{usd2(redondeo)}</td></tr>}
                  <tr className="t"><td>Total</td><td /><td className="r">{usd2(d.resumen.inversiones)}</td></tr>
                </tbody></table>
              </Sub>
            )}
          </div>
        )}

        {sec.has("rentab") && !sec.has("ingresos") && (
          <div className="inf-sec inf-corto">
            <h3>Cuánto deja cada unidad</h3>
            <table className="inf-tbl">
              <thead><tr><th>Unidad</th><th className="r">Ingreso</th><th className="r">% del total</th></tr></thead>
              <tbody>
                <tr><td>Leadtion</td><td className="r b">{usd2(u.leadtion.total)}</td><td className="r">{pctDe(u.leadtion.total, d.resumen.facturado)}</td></tr>
                <tr><td>Agencia</td><td className="r b">{usd2(u.agencia.total)}</td><td className="r">{pctDe(u.agencia.total, d.resumen.facturado)}</td></tr>
              </tbody>
            </table>
          </div>
        )}

        <div className="inf-foot"><span>TRD / Leadtion · Confidencial</span><span>Generado el {fechaGen}</span></div>
      </div>
    </div>
  );
}
