import Link from "next/link";
import { soloAdmin } from "@/lib/sesion";
import { vistaConsolidadoReal, type FilaConsolidado } from "@/lib/conciliacion";
import { InfoTip } from "@/components/InfoTip";
import { sincronizarCorreosStripe } from "./acciones";

export const metadata = { title: "Consolidado real (Stripe)" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const usd = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);
const mesLargo = (ym: string) => new Date(ym + "-01T00:00:00").toLocaleDateString("es-CO", { month: "short", year: "numeric" });

function FilaCons({ f }: { f: FilaConsolidado }) {
  const dif = Math.abs(f.delta) >= 1;
  const claseFila = f.error ? "conc-warn" : dif ? "conc-bad" : "";
  return (
    <>
      <tr className={claseFila}>
        <td className="nom">
          {f.nombre}
          <small>{f.email ?? "sin correo"} · <Link href={`/trd/clientes/conciliacion/diagnostico?cid=${f.clienteId}`} style={{ color: "var(--muted)", textDecoration: "underline" }}>diagnóstico</Link></small>
        </td>
        <td className="r">{usd(f.plataformaTotal)}</td>
        <td className="r">{f.error ? <span className="cf-muted-num">error</span> : usd(f.stripeTotal)}</td>
        <td className="r">
          {f.error
            ? <span className="conc-badge warn">no se pudo leer</span>
            : dif
              ? <b style={{ color: f.delta > 0 ? "var(--ok, #16a34a)" : "var(--bad, #dc2626)" }}>{f.delta > 0 ? "+" : ""}{usd(f.delta)}</b>
              : <span className="conc-badge ok">cuadra</span>}
        </td>
      </tr>
      {!f.error && f.meses.length > 0 && (
        <tr className="conc-detrow">
          <td colSpan={4} style={{ padding: "0 12px 10px 12px" }}>
            <details>
              <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--muted)" }}>Ver mes a mes ({f.meses.length})</summary>
              <table className="cf-table" style={{ minWidth: 0, marginTop: 6 }}>
                <thead><tr><th>Mes</th><th className="r">Plataforma (hoy)</th><th className="r">Stripe real</th><th>Concepto en Stripe</th></tr></thead>
                <tbody>
                  {f.meses.map((m) => {
                    const d = Math.abs(m.stripe - m.plataforma) >= 1;
                    return (
                      <tr key={m.mes} className={d ? "conc-warn" : ""}>
                        <td>{mesLargo(m.mes)}</td>
                        <td className="r">{m.plataforma > 0 ? usd(m.plataforma) : "—"}</td>
                        <td className="r">{m.stripe > 0 ? <b>{usd(m.stripe)}</b> : "—"}</td>
                        <td className="srv">{m.detalle || "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </details>
          </td>
        </tr>
      )}
    </>
  );
}

export default async function ConsolidadoPage() {
  await soloAdmin();
  const v = await vistaConsolidadoReal();

  return (
    <main className="cf cfb">
      <div className="cf-top">
        <div>
          <div className="cf-eyebrow">Módulo madre · Stripe · Leadtion</div>
          <h1 className="cf-title">Consolidado real (Stripe)
            <InfoTip titulo="Consolidado real">Compara, para TODOS los clientes vinculados a Stripe, el total que muestra HOY la plataforma contra el total REALMENTE pagado en Stripe (suscripciones + servicios, sin las recargas de API). Sirve para revisar las diferencias en un solo cuadro ANTES de aplicar la consolidación. Esta pantalla NO modifica nada.</InfoTip>
          </h1>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <form action={sincronizarCorreosStripe}>
            <button type="submit" className="cf-btn">Sincronizar correos desde Stripe</button>
          </form>
          <Link href="/trd/clientes/conciliacion/historial" className="cf-btn cf-btn-ghost">Historial por cliente</Link>
          <Link href="/trd/clientes/conciliacion" className="cf-btn cf-btn-ghost">← Conciliación</Link>
        </div>
      </div>

      {!v.configurado && <p className="alerta">Falta configurar <b>STRIPE_SECRET_KEY</b> en Vercel: sin eso no se puede leer Stripe.</p>}

      {v.configurado && (
        <>
          <div className="cf-iva-strip cfb-strip" style={{ gridTemplateColumns: "repeat(5, 1fr)" }}>
            <div><span>Clientes vinculados</span><b>{v.resumen.total}</b></div>
            <div className={v.resumen.conDiferencia ? "hl" : ""}><span>Con diferencia</span><b>{v.resumen.conDiferencia}</b></div>
            <div><span>Suma plataforma (hoy)</span><b>{usd(v.resumen.sumaPlataforma)}</b></div>
            <div><span>Suma real (Stripe)</span><b>{usd(v.resumen.sumaStripe)}</b></div>
            <div className={v.resumen.errores ? "hl" : ""}><span>Sin leer</span><b>{v.resumen.errores}</b></div>
          </div>

          <div className="cf-sec-head"><h2>Clientes <span className="count">{v.filas.length}</span> · ordenados por mayor diferencia</h2></div>
          <div className="cf-table-wrap">
            <table className="cf-table">
              <thead>
                <tr><th>Cliente</th><th className="r">Plataforma (hoy)</th><th className="r">Stripe real</th><th className="r">Diferencia</th></tr>
              </thead>
              <tbody>
                {v.filas.map((f) => <FilaCons key={f.clienteId} f={f} />)}
                {v.filas.length === 0 && <tr><td colSpan={4} className="cf-empty" style={{ padding: 24 }}>No hay clientes vinculados a Stripe.</td></tr>}
              </tbody>
            </table>
          </div>

          <p className="cf-nota">
            <b>Diferencia</b> = Stripe real − plataforma (hoy) = lo que cambiaría el ingreso si consolidamos a lo real. <b style={{ color: "var(--ok,#16a34a)" }}>Verde (+)</b> = en Stripe pagó MÁS de lo que muestra la plataforma (p. ej. el inicial de reactivación que faltaba). <b style={{ color: "var(--bad,#dc2626)" }}>Rojo (−)</b> = la plataforma muestra de más. <b>"cuadra"</b> = coinciden. <b>"no se pudo leer"</b> = Stripe no respondió para ese cliente (reintentar). Montos en USD (lado USA/LLC). Esta pantalla es de SOLO lectura: no cambia nada hasta que apliquemos la consolidación.
          </p>
        </>
      )}
    </main>
  );
}
