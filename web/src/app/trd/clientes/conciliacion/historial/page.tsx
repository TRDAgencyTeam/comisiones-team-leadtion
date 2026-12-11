import Link from "next/link";
import { soloAdmin } from "@/lib/sesion";
import { consulta } from "@/lib/db";
import { stripeConfigurado, pagosRealesCliente } from "@/lib/stripe";
import { historialMensualCliente } from "@/lib/pnl";
import { importarHistorialCliente } from "./acciones";
import { InfoTip } from "@/components/InfoTip";

export const metadata = { title: "Historial real (Stripe)" };
export const dynamic = "force-dynamic";

const usd = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);
const mesLargo = (ym: string) => new Date(ym + "-01T00:00:00").toLocaleDateString("es-CO", { month: "short", year: "numeric" });

export default async function HistorialStripePage({ searchParams }: { searchParams: Promise<{ cliente?: string }> }) {
  await soloAdmin();
  const sp = await searchParams;
  const sel = Number(sp?.cliente) || null;

  const clientes = await consulta(
    `select id, nombre, coalesce(stripe_customer_id,'') scid, coalesce(email,'') email from public.clientes
      where stripe_customer_id is not null order by nombre`,
  ) as { id: number; nombre: string; scid: string; email: string }[];

  const cfg = stripeConfigurado();
  const cli = sel ? clientes.find((c) => Number(c.id) === sel) : null;

  // Para el cliente elegido: pagos reales de Stripe + historial actual (proyección/real).
  let real: { meses: { mes: string; monto: number; detalle: string }[]; total: number } | null = null;
  let proy: { mes: string; valor: number; concepto: string }[] = [];
  if (cli && cli.scid && cfg) {
    const c2 = await consulta(`select coalesce(recarga_monto_max,15)::float rm, recarga_patron from public.config_dunning limit 1`);
    const [r, p] = await Promise.all([
      pagosRealesCliente(cli.scid, c2.length ? Number(c2[0]!.rm) : 15, c2[0]?.recarga_patron ? String(c2[0]!.recarga_patron) : null, cli.email || null),
      historialMensualCliente(Number(cli.id)),
    ]);
    real = r;
    proy = p.map((x) => ({ mes: x.mes, valor: x.valor, concepto: x.concepto }));
  }

  // Une meses de ambos lados.
  const mesesSet = new Set<string>();
  real?.meses.forEach((m) => mesesSet.add(m.mes));
  proy.forEach((p) => mesesSet.add(p.mes));
  const mesesUnidos = [...mesesSet].sort();
  const realMap = new Map((real?.meses ?? []).map((m) => [m.mes, m]));
  const proyMap = new Map(proy.map((p) => [p.mes, p]));
  const totalProy = proy.reduce((s, p) => s + p.valor, 0);

  return (
    <main className="cf cfb">
      <div className="cf-top">
        <div>
          <div className="cf-eyebrow">Módulo madre · Stripe · Leadtion</div>
          <h1 className="cf-title">Historial real desde Stripe
            <InfoTip titulo="Historial real">Trae los pagos REALES de cada cliente desde Stripe (excluye auto-recargas de API y verificaciones de $1) y te deja compararlos con lo que muestra la plataforma. Al importar, esos pagos quedan como el historial real del cliente (mandan sobre la proyección).</InfoTip>
          </h1>
        </div>
        <Link href="/trd/clientes/conciliacion" className="cf-btn cf-btn-ghost">← Conciliación</Link>
      </div>

      {!cfg && <p className="alerta">Falta configurar <b>STRIPE_SECRET_KEY</b> en Vercel.</p>}

      {cfg && (
        <>
          <form method="get" className="conc-link" style={{ marginBottom: 12 }}>
            <select name="cliente" defaultValue={sel ?? ""} className="conc-sel" style={{ maxWidth: 320 }}>
              <option value="" disabled>Elige un cliente vinculado…</option>
              {clientes.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
            </select>
            <button type="submit" className="cf-btn">Ver historial de Stripe</button>
          </form>

          {cli && real && (
            <>
              <div className="cf-sec-head"><h2>{cli.nombre}
                <span className="count">Stripe: {usd(real.total)} · Plataforma: {usd(totalProy)}</span>
              </h2></div>
              <div className="cf-table-wrap">
                <table className="cf-table">
                  <thead><tr><th>Mes</th><th className="r">Pago real (Stripe)</th><th className="r">Plataforma (hoy)</th><th>Concepto en Stripe</th></tr></thead>
                  <tbody>
                    {mesesUnidos.map((m) => {
                      const r = realMap.get(m); const p = proyMap.get(m);
                      const difiere = r && p && Math.abs(r.monto - p.valor) > 1;
                      return (
                        <tr key={m} className={difiere ? "conc-warn" : ""}>
                          <td className="nom">{mesLargo(m)}</td>
                          <td className="r">{r ? <b>{usd(r.monto)}</b> : <span className="cf-muted-num">—</span>}</td>
                          <td className="r">{p ? usd(p.valor) : <span className="cf-muted-num">—</span>}</td>
                          <td className="srv">{r?.detalle || p?.concepto || "—"}</td>
                        </tr>
                      );
                    })}
                    {mesesUnidos.length === 0 && <tr><td colSpan={4} className="cf-empty" style={{ padding: 20 }}>Sin pagos reales en Stripe (solo recargas o ninguno).</td></tr>}
                  </tbody>
                </table>
              </div>
              {real.meses.length > 0 && (
                <form action={importarHistorialCliente} style={{ marginTop: 12 }}>
                  <input type="hidden" name="clienteId" value={cli.id} />
                  <button type="submit" className="cf-btn">Importar {real.meses.length} mes(es) reales al historial</button>
                </form>
              )}
              <p className="cf-nota">
                Al importar, los pagos reales de Stripe se guardan como el historial del cliente (mandan sobre la proyección). Las <b>auto-recargas de API</b> y las verificaciones de $1 se excluyen. Revisa la tabla antes de importar.
              </p>
            </>
          )}
        </>
      )}
    </main>
  );
}
