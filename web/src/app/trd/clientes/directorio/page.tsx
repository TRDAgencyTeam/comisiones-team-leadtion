import Link from "next/link";
import { soloAdmin } from "@/lib/sesion";
import { listarDirectorio, resumenDirectorio, type ClienteDir } from "@/lib/directorio";
import { InfoTip } from "@/components/InfoTip";

export const metadata = { title: "Clientes" };
export const dynamic = "force-dynamic";

const ini = (s: string) => s.split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
const colores = ["#6366f1", "#0ea5e9", "#14b8a6", "#f59e0b", "#ec4899", "#8b5cf6", "#10b981", "#ef4444"];
const color = (s: string) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return colores[h % colores.length]; };

const FILTROS: [string, string][] = [["todos", "Todos"], ["leadtion", "Leadtion"], ["agencia", "Agencia"], ["alerta", "Con alertas"]];

function TipoBadge({ t }: { t: ClienteDir["tipo"] }) {
  if (t === "agencia") return <span className="conc-badge info">Agencia</span>;
  if (t === "leadtion") return <span className="conc-badge" style={{ background: "#eef2ff", color: "#4f46e5" }}>Leadtion</span>;
  return <span className="conc-badge">—</span>;
}
function CobroBadge({ c }: { c: ClienteDir }) {
  if (c.cobro === "cancelado") return <span className="conc-badge">Cancelado</span>;
  if (c.cobro === "pausado") return <span className="conc-badge">Pausado</span>;
  if (c.cobro === "fallido") return <span className="conc-badge bad">⚠ Pago fallido</span>;
  return <span className="conc-badge ok">Al día</span>;
}
function StripeBadge({ c }: { c: ClienteDir }) {
  if (c.tieneStripe) return <span className="conc-badge ok">✓ Sincronizado</span>;
  if (c.noStripe) return <span className="conc-badge">No paga por Stripe</span>;
  if (c.usd && c.estado === "activo") return <span className="conc-badge warn">⚠ Sin vincular</span>;
  return <span className="conc-badge">—</span>;
}

export default async function DirectorioPage({ searchParams }: { searchParams: Promise<{ q?: string; f?: string }> }) {
  await soloAdmin();
  const sp = await searchParams;
  const q = (sp.q ?? "").trim();
  const f = sp.f ?? "todos";
  const todos = await listarDirectorio(q);
  const resumen = resumenDirectorio(todos);
  const lista = todos.filter((c) =>
    f === "leadtion" ? c.tipo === "leadtion" : f === "agencia" ? c.tipo === "agencia" : f === "alerta" ? c.alerta : true,
  );
  const href = (nf: string) => `/trd/clientes/directorio?f=${nf}${q ? `&q=${encodeURIComponent(q)}` : ""}`;

  return (
    <main className="cf cfb">
      <div className="cf-top">
        <div>
          <div className="cf-eyebrow">Módulo madre · Clientes</div>
          <h1 className="cf-title">Clientes
            <InfoTip titulo="Directorio de clientes">Todos los clientes en un solo lugar. Entra a cualquiera para ver su ficha completa: tipo (Leadtion/agencia), servicios, historial de pagos, vínculo con Stripe, cobros fallidos y correos, y afiliado.</InfoTip>
          </h1>
        </div>
        <form method="get" action="/trd/clientes/directorio" className="dir-search">
          {f !== "todos" && <input type="hidden" name="f" value={f} />}
          <input name="q" defaultValue={q} placeholder="Buscar cliente o correo…" className="conc-sel" style={{ minWidth: 240 }} />
          <button type="submit" className="cf-btn cf-btn-ghost">Buscar</button>
        </form>
      </div>

      <div className="cf-iva-strip cfb-strip" style={{ gridTemplateColumns: "repeat(4, 1fr)" }}>
        <div><span>Total clientes</span><b>{resumen.total}</b></div>
        <div><span>Leadtion</span><b>{resumen.leadtion}</b></div>
        <div><span>Agencia</span><b>{resumen.agencia}</b></div>
        <div className={resumen.alertas ? "hl" : ""}><span>Con alertas</span><b>{resumen.alertas}</b></div>
      </div>

      <div className="dir-seg">
        {FILTROS.map(([k, lbl]) => (
          <Link key={k} href={href(k)} className={f === k ? "on" : ""}>{lbl}{k === "todos" ? ` · ${resumen.total}` : k === "alerta" && resumen.alertas ? ` · ${resumen.alertas}` : ""}</Link>
        ))}
      </div>

      <div className="cf-table-wrap">
        <table className="cf-table">
          <thead>
            <tr><th>Cliente</th><th>Tipo</th><th>Servicios</th><th>Stripe</th><th>Cobro</th><th className="r">Último pago</th></tr>
          </thead>
          <tbody>
            {lista.map((c) => (
              <tr key={c.id} className="dir-row">
                <td>
                  <Link href={`/trd/clientes/directorio/${c.id}`} className="dir-cli">
                    <span className="dir-av" style={{ background: color(c.nombre) }}>{ini(c.nombre)}</span>
                    <span><span className="dir-nm">{c.nombre}</span><small>{c.email || "sin correo"}</small></span>
                  </Link>
                </td>
                <td><TipoBadge t={c.tipo} /></td>
                <td className="srv">{c.servicios ? c.servicios.replace(/\s*\(.*?\)/g, "").slice(0, 60) : <span className="cf-muted-num">—</span>}</td>
                <td><StripeBadge c={c} /></td>
                <td><CobroBadge c={c} /></td>
                <td className="r cf-muted-num">{c.ultimoPago ?? "—"}</td>
              </tr>
            ))}
            {lista.length === 0 && <tr><td colSpan={6} className="cf-empty" style={{ padding: 28, textAlign: "center" }}>Sin clientes para este filtro{q ? ` ("${q}")` : ""}.</td></tr>}
          </tbody>
        </table>
      </div>
    </main>
  );
}
