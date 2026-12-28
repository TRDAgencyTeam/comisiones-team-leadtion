import { soloAdmin } from "@/lib/sesion";
import { agregarInforme, type SeccionTotal } from "@/lib/informe";
import { mesHoyISO } from "@/lib/fecha";
import { BotonImprimir } from "./BotonImprimir";

export const metadata = { title: "Informe financiero" };
export const dynamic = "force-dynamic";

const usd = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
const usd2 = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);

const MES_CORTO = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

function BarrasMes({ datos }: { datos: { mes: string; ingresos: number; egresos: number; utilidad: number }[] }) {
  const max = Math.max(1, ...datos.map((d) => Math.max(d.ingresos, d.egresos)));
  const W = 720, H = 220, padL = 44, padB = 26, padT = 10;
  const innerW = W - padL - 8, innerH = H - padB - padT;
  const n = datos.length;
  const grupo = innerW / n;
  const bw = Math.min(16, grupo / 3);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Ingresos vs egresos por mes" style={{ display: "block" }}>
      {[0, 0.5, 1].map((t) => {
        const y = padT + innerH * (1 - t);
        return (
          <g key={t}>
            <line x1={padL} y1={y} x2={W - 8} y2={y} stroke="#e7e7e7" strokeWidth={1} />
            <text x={padL - 6} y={y + 3} fontSize={9} fill="#888" textAnchor="end">{usd(max * t)}</text>
          </g>
        );
      })}
      {datos.map((d, i) => {
        const x = padL + i * grupo + grupo / 2;
        const hi = (d.ingresos / max) * innerH, he = (d.egresos / max) * innerH;
        return (
          <g key={i}>
            <rect x={x - bw - 1} y={padT + innerH - hi} width={bw} height={Math.max(0, hi)} fill="#257de0" rx={2} />
            <rect x={x + 1} y={padT + innerH - he} width={bw} height={Math.max(0, he)} fill="#f47230" rx={2} />
            <text x={x} y={H - 10} fontSize={9} fill="#666" textAnchor="middle">{MES_CORTO[Number(d.mes.slice(5, 7)) - 1]}</text>
          </g>
        );
      })}
    </svg>
  );
}

function BarraCat({ filas, color }: { filas: SeccionTotal[]; color: string }) {
  const max = Math.max(1, ...filas.map((f) => f.total));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
      {filas.map((f) => (
        <div key={f.label}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 2 }}>
            <span>{f.label}</span><span style={{ fontWeight: 500 }}>{usd(f.total)} · {f.pct}%</span>
          </div>
          <div style={{ height: 7, background: "#eee", borderRadius: 4 }}>
            <div style={{ width: `${Math.round((f.total / max) * 100)}%`, height: 7, background: color, borderRadius: 4 }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export default async function InformePage({ searchParams }: { searchParams: Promise<{ desde?: string; hasta?: string; sec?: string }> }) {
  await soloAdmin();
  const sp = await searchParams;
  const hoy = mesHoyISO();
  const re = /^\d{4}-\d{2}$/;
  const desde = sp.desde && re.test(sp.desde) ? sp.desde : hoy;
  const hastaRaw = sp.hasta && re.test(sp.hasta) ? sp.hasta : hoy;
  const hasta = hastaRaw < desde ? desde : hastaRaw;
  const sec = new Set((sp.sec ?? "resumen,ingresos,momento,serv,clientes,egresos,rentab,graf").split(",").map((s) => s.trim()).filter(Boolean));

  const d = await agregarInforme(desde, hasta);

  if (!d.hayDatos) {
    return (
      <div className="inf-wrap">
        <p style={{ padding: 24 }}>No hay datos financieros en el período <b>{d.etiqueta}</b>. Elige otro rango.</p>
      </div>
    );
  }

  const fechaGen = new Date().toLocaleDateString("es-CO", { day: "numeric", month: "long", year: "numeric" });

  return (
    <div className="inf-wrap">
      <style>{`
        .inf-wrap{max-width:820px;margin:0 auto;padding:16px;color:#1a1a1a;}
        .inf-toolbar{display:flex;justify-content:flex-end;gap:8px;margin-bottom:12px;}
        .inf-print{background:#1a1a1a;color:#fff;border:none;border-radius:8px;padding:9px 18px;font-size:14px;cursor:pointer;}
        .inf-sheet{background:#fff;border:0.5px solid #e2e2e2;border-radius:6px;padding:30px 34px;}
        .inf-head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #1a1a1a;padding-bottom:12px;margin-bottom:20px;}
        .inf-h1{font-size:19px;font-weight:600;margin:0;}
        .inf-sub{color:#666;font-size:12px;}
        .inf-hero-lbl{color:#666;font-size:11px;text-transform:uppercase;letter-spacing:.04em;margin-bottom:2px;}
        .inf-hero{font-size:32px;font-weight:600;line-height:1;margin-bottom:14px;}
        .inf-kpis{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:22px;}
        .inf-kpi{flex:1;min-width:120px;border-radius:6px;padding:10px 12px;}
        .inf-kpi .k{font-size:11px;}
        .inf-kpi .v{font-size:16px;font-weight:600;color:#1a1a1a;}
        .inf-sec{margin-top:24px;}
        .inf-sec h3{font-size:14px;font-weight:600;margin:0 0 10px;border-bottom:0.5px solid #e2e2e2;padding-bottom:5px;}
        .inf-tbl{width:100%;border-collapse:collapse;font-size:12px;}
        .inf-tbl th{color:#666;text-align:left;font-weight:400;border-bottom:0.5px solid #ddd;padding:5px 0;}
        .inf-tbl td{padding:5px 0;border-bottom:0.5px solid #f2f2f2;}
        .inf-foot{border-top:0.5px solid #e2e2e2;margin-top:26px;padding-top:8px;display:flex;justify-content:space-between;color:#999;font-size:10px;}
        @media print{
          .inf-toolbar{display:none;}
          .inf-wrap{max-width:none;padding:0;}
          .inf-sheet{border:none;border-radius:0;padding:0;}
          .inf-sec{break-inside:avoid;}
        }
      `}</style>

      <div className="inf-toolbar"><BotonImprimir /></div>

      <div className="inf-sheet">
        <div className="inf-head">
          <div>
            <h1 className="inf-h1">Informe financiero</h1>
            <div className="inf-sub">{d.etiqueta} · TRD / Leadtion</div>
          </div>
          <div style={{ textAlign: "right", color: "#888", fontSize: 11 }}>Generado<br />{fechaGen}</div>
        </div>

        {sec.has("resumen") && (
          <>
            <div className="inf-hero-lbl">Facturado en el período</div>
            <div className="inf-hero">{usd(d.resumen.facturado)}</div>
            <div className="inf-kpis">
              <div className="inf-kpi" style={{ background: "#f3f8f4" }}><div className="k" style={{ color: "#2b7a4b" }}>Cobrado</div><div className="v">{usd(d.resumen.cobrado)}</div></div>
              <div className="inf-kpi" style={{ background: "#fbf3ea" }}><div className="k" style={{ color: "#99591e" }}>Por cobrar</div><div className="v">{usd(d.resumen.porCobrar)}</div></div>
              <div className="inf-kpi" style={{ background: "#f4f4f4" }}><div className="k" style={{ color: "#666" }}>Egresos</div><div className="v">{usd(d.resumen.egresos)}</div></div>
              <div className="inf-kpi" style={{ border: "0.5px solid #e2e2e2" }}><div className="k" style={{ color: "#666" }}>Utilidad</div><div className="v" style={{ color: d.resumen.utilidad >= 0 ? "#2b7a4b" : "#b23" }}>{usd(d.resumen.utilidad)}</div></div>
              <div className="inf-kpi" style={{ border: "0.5px solid #e2e2e2" }}><div className="k" style={{ color: "#666" }}>Margen</div><div className="v">{d.resumen.margen}%</div></div>
            </div>
          </>
        )}

        {sec.has("graf") && (
          <div className="inf-sec">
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
            <h3>Ingresos por unidad</h3>
            <table className="inf-tbl">
              <thead><tr><th>Unidad</th><th style={{ textAlign: "right" }}>Recurrente</th><th style={{ textAlign: "right" }}>Del momento</th><th style={{ textAlign: "right" }}>Total</th></tr></thead>
              <tbody>
                <tr><td>Leadtion <span style={{ color: "#999" }}>(membresía + servicios + GHL)</span></td><td style={{ textAlign: "right" }}>{usd2(d.unidades.leadtion.recurrente)}</td><td style={{ textAlign: "right" }}>{usd2(d.unidades.leadtion.momento)}</td><td style={{ textAlign: "right", fontWeight: 500 }}>{usd2(d.unidades.leadtion.total)}</td></tr>
                <tr><td>Agencia <span style={{ color: "#999" }}>(servicios)</span></td><td style={{ textAlign: "right" }}>{usd2(d.unidades.agencia.recurrente)}</td><td style={{ textAlign: "right" }}>{usd2(d.unidades.agencia.momento)}</td><td style={{ textAlign: "right", fontWeight: 500 }}>{usd2(d.unidades.agencia.total)}</td></tr>
                {d.unidades.sinClasificar > 0 && <tr><td style={{ color: "#999" }}>Sin clasificar <span style={{ color: "#bbb" }}>(factura sin cliente)</span></td><td /><td /><td style={{ textAlign: "right" }}>{usd2(d.unidades.sinClasificar)}</td></tr>}
              </tbody>
            </table>
            <div style={{ marginTop: 14 }}><BarraCat filas={d.porFuente} color="#257de0" /></div>
          </div>
        )}

        {sec.has("momento") && (
          <div className="inf-sec">
            <h3>Servicios del momento (puntuales)</h3>
            <table className="inf-tbl">
              <tbody>
                <tr><td>Leadtion — puntuales</td><td style={{ textAlign: "right", fontWeight: 500 }}>{usd2(d.unidades.leadtion.momento)}</td></tr>
                <tr><td>Agencia — puntuales</td><td style={{ textAlign: "right", fontWeight: 500 }}>{usd2(d.unidades.agencia.momento)}</td></tr>
                <tr><td style={{ fontWeight: 500 }}>Total puntuales</td><td style={{ textAlign: "right", fontWeight: 600 }}>{usd2(d.unidades.leadtion.momento + d.unidades.agencia.momento)}</td></tr>
              </tbody>
            </table>
          </div>
        )}

        {sec.has("serv") && d.serviciosTop.length > 0 && (
          <div className="inf-sec">
            <h3>Servicios más vendidos</h3>
            <table className="inf-tbl">
              <thead><tr><th>Servicio</th><th style={{ textAlign: "right" }}>Veces</th><th style={{ textAlign: "right" }}>Ingreso</th></tr></thead>
              <tbody>
                {d.serviciosTop.map((s) => (<tr key={s.nombre}><td>{s.nombre}</td><td style={{ textAlign: "right" }}>{s.veces}</td><td style={{ textAlign: "right" }}>{usd(s.ingreso)}</td></tr>))}
              </tbody>
            </table>
          </div>
        )}

        {sec.has("clientes") && (
          <div className="inf-sec">
            <h3>Clientes</h3>
            <div className="inf-kpis">
              <div className="inf-kpi" style={{ background: "#f4f4f4" }}><div className="k" style={{ color: "#666" }}>Nuevos</div><div className="v">{d.clientes.nuevos}</div></div>
              <div className="inf-kpi" style={{ background: "#f4f4f4" }}><div className="k" style={{ color: "#666" }}>Cancelados</div><div className="v">{d.clientes.cancelados}</div></div>
              <div className="inf-kpi" style={{ background: "#f4f4f4" }}><div className="k" style={{ color: "#666" }}>Activos hoy</div><div className="v">{d.clientes.activos}</div></div>
            </div>
            {d.clientes.topLTV.length > 0 && (
              <table className="inf-tbl" style={{ marginTop: 10 }}>
                <thead><tr><th>Cliente que más ha dejado (histórico)</th><th style={{ textAlign: "right" }}>Total facturado</th></tr></thead>
                <tbody>
                  {d.clientes.topLTV.map((c) => (<tr key={c.nombre}><td>{c.nombre}</td><td style={{ textAlign: "right" }}>{usd(c.total)}</td></tr>))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {sec.has("egresos") && d.egresosCat.length > 0 && (
          <div className="inf-sec">
            <h3>Egresos por categoría</h3>
            <BarraCat filas={d.egresosCat} color="#f47230" />
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginTop: 10, paddingTop: 6, borderTop: "0.5px solid #e2e2e2" }}>
              <span style={{ fontWeight: 500 }}>Total egresos (afectan utilidad)</span><span style={{ fontWeight: 600 }}>{usd(d.resumen.egresos)}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginTop: 4, color: "#666" }}>
              <span>+ Inversiones y gastos de caja (incl. diezmo {usd(d.resumen.diezmo)})</span><span>{usd(d.resumen.inversiones)}</span>
            </div>
          </div>
        )}

        {sec.has("rentab") && (
          <div className="inf-sec">
            <h3>Cuánto deja cada unidad</h3>
            <table className="inf-tbl">
              <thead><tr><th>Unidad</th><th style={{ textAlign: "right" }}>Ingreso</th><th style={{ textAlign: "right" }}>% del total</th></tr></thead>
              <tbody>
                <tr><td>Leadtion</td><td style={{ textAlign: "right" }}>{usd(d.unidades.leadtion.total)}</td><td style={{ textAlign: "right" }}>{d.resumen.facturado > 0 ? Math.round((d.unidades.leadtion.total / d.resumen.facturado) * 100) : 0}%</td></tr>
                <tr><td>Agencia</td><td style={{ textAlign: "right" }}>{usd(d.unidades.agencia.total)}</td><td style={{ textAlign: "right" }}>{d.resumen.facturado > 0 ? Math.round((d.unidades.agencia.total / d.resumen.facturado) * 100) : 0}%</td></tr>
              </tbody>
            </table>
            <p style={{ fontSize: 11, color: "#888", marginTop: 6 }}>Nota: es el ingreso por unidad. El margen por unidad (restando costos atribuibles) se agrega en una segunda fase.</p>
          </div>
        )}

        <div className="inf-foot"><span>TRD / Leadtion · Confidencial</span><span>Generado el {fechaGen}</span></div>
      </div>
    </div>
  );
}
