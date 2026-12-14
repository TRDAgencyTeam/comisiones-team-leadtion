import Link from "next/link";
import { soloAdmin } from "@/lib/sesion";
import { consulta } from "@/lib/db";
import { diagnosticoStripeCliente, type FuenteDiag, type CargoDiag } from "@/lib/stripe";

export const metadata = { title: "Diagnóstico Stripe" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const usd = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);

function TablaCargos({ cargos }: { cargos: CargoDiag[] }) {
  if (cargos.length === 0) return <p style={{ color: "var(--muted)", fontSize: 13, margin: "4px 0" }}>Sin cargos.</p>;
  return (
    <div className="cf-table-wrap">
      <table className="cf-table" style={{ fontSize: 12 }}>
        <thead><tr>
          <th>Charge id</th><th className="r">Monto</th><th>Fecha</th><th>Estado</th>
          <th>billing_email</th><th>receipt_email</th><th>customer</th><th>Descripción</th>
        </tr></thead>
        <tbody>
          {cargos.map((c) => (
            <tr key={c.id} className={c.monto >= 400 && c.monto <= 600 ? "conc-warn" : ""}>
              <td style={{ fontFamily: "monospace" }}>{c.id}</td>
              <td className="r"><b>{usd(c.monto)}</b></td>
              <td>{c.creado}</td>
              <td>{c.estado}{c.reembolsado ? " · reemb" : ""}{c.pagado ? "" : " · no pagado"}</td>
              <td>{c.billingEmail ?? "—"}</td>
              <td>{c.receiptEmail ?? "—"}</td>
              <td style={{ fontFamily: "monospace" }}>{c.customer ?? "— (invitado)"}</td>
              <td>{c.desc ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Fuente({ titulo, f }: { titulo: string; f: FuenteDiag }) {
  return (
    <section style={{ marginTop: 18 }}>
      <h2 style={{ fontSize: 15, marginBottom: 6 }}>
        {titulo} — {f.error ? <span style={{ color: "var(--bad,#dc2626)" }}>ERROR</span> : <span style={{ color: "var(--ok,#16a34a)" }}>ok</span>} · {f.n} cargo(s)
      </h2>
      {f.error && <p style={{ color: "var(--bad,#dc2626)", fontSize: 13, background: "rgba(220,38,38,.08)", padding: "6px 10px", borderRadius: 6 }}>{f.error}</p>}
      {!f.error && <TablaCargos cargos={f.cargos} />}
    </section>
  );
}

export default async function DiagnosticoPage({ searchParams }: { searchParams: Promise<{ cid?: string }> }) {
  await soloAdmin();
  const { cid } = await searchParams;
  const clienteId = Number(cid);

  let nombre = ""; let scid = ""; let email: string | null = null;
  if (Number.isFinite(clienteId) && clienteId > 0) {
    const r = await consulta(`select nombre, coalesce(stripe_customer_id,'') scid, email from public.clientes where id=$1`, [clienteId]);
    if (r.length) { nombre = String(r[0]!.nombre); scid = String(r[0]!.scid); email = r[0]!.email ? String(r[0]!.email) : null; }
  }

  const diag = scid ? await diagnosticoStripeCliente(scid, email) : null;

  return (
    <main className="cf cfb">
      <div className="cf-top">
        <div>
          <div className="cf-eyebrow">Módulo madre · Stripe · Diagnóstico</div>
          <h1 className="cf-title">Diagnóstico Stripe {nombre ? `· ${nombre}` : ""}</h1>
        </div>
        <Link href="/trd/clientes/conciliacion/consolidado" className="cf-btn cf-btn-ghost">← Consolidado</Link>
      </div>

      {!cid && <p className="alerta">Pasa el cliente por la URL: <code>?cid=NUMERO</code> (el id del cliente). Ej: <code>/trd/clientes/conciliacion/diagnostico?cid=1</code></p>}
      {cid && !scid && <p className="alerta">Ese cliente no tiene <b>stripe_customer_id</b> vinculado.</p>}

      {diag && (
        <>
          <div className="cf-iva-strip" style={{ gridTemplateColumns: "repeat(3, 1fr)" }}>
            <div><span>Customer</span><b style={{ fontFamily: "monospace", fontSize: 13 }}>{diag.customerId}</b></div>
            <div><span>Correo plataforma</span><b style={{ fontSize: 13 }}>{diag.emailPlataforma ?? "—"}</b></div>
            <div><span>Correo en Stripe</span><b style={{ fontSize: 13 }}>{diag.emailStripe ?? "—"}</b></div>
          </div>
          <p className="cf-nota" style={{ marginTop: 8 }}>
            Correos usados para buscar pagos "invitado": <b>{diag.correosUsados.join(", ") || "ninguno"}</b>.
            Las filas resaltadas son cargos entre $400 y $600 (para ubicar el $497). Si el $497 aparece en alguna fuente,
            mira su <b>customer</b> y sus correos; si NO aparece en ninguna, el pago usó otro correo o Stripe no lo indexa por estos campos.
          </p>

          <Fuente titulo="1) Cargos del customer" f={diag.porCustomer} />
          <Fuente titulo={`2) Otros customers con el mismo correo (${diag.otrosCustomers.nCustomers})`} f={diag.otrosCustomers} />
          <Fuente titulo="3a) Search billing_details.email" f={diag.searchBilling} />
          <Fuente titulo="3b) Search receipt_email" f={diag.searchReceipt} />
        </>
      )}
    </main>
  );
}
