import Link from "next/link";
import { soloAdmin } from "@/lib/sesion";
import { vistaConciliacion, type FilaConc, type TipoConc } from "@/lib/conciliacion";
import { InfoTip } from "@/components/InfoTip";

export const metadata = { title: "Conciliación Stripe" };
export const dynamic = "force-dynamic";

const usd = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);

const ESTADO_STRIPE: Record<string, string> = {
  active: "Activa", past_due: "En mora", unpaid: "Sin pagar", trialing: "Prueba",
  paused: "Pausada", canceled: "Cancelada", incomplete: "Incompleta",
};

const TIPO_INFO: Record<TipoConc, { label: string; clase: string }> = {
  ok: { label: "OK", clase: "ok" },
  sin_cliente: { label: "Sin vincular", clase: "warn" },
  sin_factura: { label: "Sin factura", clase: "warn" },
  monto: { label: "Monto distinto", clase: "warn" },
  mora: { label: "En mora", clase: "bad" },
};

function Fila({ f }: { f: FilaConc }) {
  const t = TIPO_INFO[f.tipo];
  return (
    <tr className={f.tipo !== "ok" ? `conc-${t.clase}` : ""}>
      <td className="nom">
        {f.clienteId ? <Link href={`/trd/clientes/cobros`} className="link-ver">{f.clienteNombre}</Link> : f.clienteNombre}
        <small>{f.email ?? "sin correo"}</small>
      </td>
      <td className="srv">{f.descripcion ?? "—"}</td>
      <td><span className={`conc-est est-${f.estadoStripe}`}>{ESTADO_STRIPE[f.estadoStripe] ?? f.estadoStripe}</span></td>
      <td className="r">{usd(f.montoStripe)}</td>
      <td className="r">{f.montoInterno != null ? usd(f.montoInterno) : "—"}</td>
      <td><span className={`conc-badge ${t.clase}`}>{t.label}</span><small className="conc-det">{f.detalle}</small></td>
    </tr>
  );
}

export default async function ConciliacionPage() {
  await soloAdmin();
  const v = await vistaConciliacion();

  return (
    <main className="cf cfb">
      <div className="cf-top">
        <div>
          <div className="cf-eyebrow">Módulo madre · Stripe</div>
          <h1 className="cf-title">Conciliación Stripe
            <InfoTip titulo="Conciliación">Compara las suscripciones que cobra Stripe con las facturas recurrentes de la plataforma (lado USA/LLC), y marca diferencias: cliente sin vincular, sin factura este mes, monto distinto, o en mora. Solo lectura — no cobra ni cambia nada.</InfoTip>
          </h1>
        </div>
      </div>

      {!v.configurado && <p className="alerta">Falta configurar <b>STRIPE_SECRET_KEY</b> en Vercel: sin eso no se puede leer Stripe.</p>}
      {v.nota && <p className="cf-hint">{v.nota}</p>}

      {v.configurado && (
        <>
          <div className="cf-iva-strip cfb-strip" style={{ gridTemplateColumns: "repeat(4, 1fr)" }}>
            <div><span>Suscripciones en Stripe</span><b>{v.resumen.total}</b></div>
            <div><span>Cuadran</span><b>{v.resumen.ok}</b></div>
            <div className={v.resumen.alertas ? "hl" : ""}><span>Con diferencias</span><b>{v.resumen.alertas}</b></div>
            <div><span>Total mensual Stripe</span><b>{usd(v.resumen.montoStripeMensual)}</b></div>
          </div>

          <div className="cf-sec-head"><h2>Suscripciones de Stripe <span className="count">{v.filas.length}</span></h2></div>
          <div className="cf-table-wrap">
            <table className="cf-table">
              <thead>
                <tr><th>Cliente</th><th>Concepto (Stripe)</th><th>Estado</th><th className="r">Stripe/mes</th><th className="r">Plataforma</th><th>Diagnóstico</th></tr>
              </thead>
              <tbody>
                {v.filas.map((f) => <Fila key={f.subId} f={f} />)}
                {v.filas.length === 0 && <tr><td colSpan={6} className="cf-empty" style={{ padding: 24 }}>No hay suscripciones activas en Stripe.</td></tr>}
              </tbody>
            </table>
          </div>

          {v.soloInterno.length > 0 && (
            <>
              <div className="cf-sec-head"><h2>Facturas de la plataforma sin suscripción en Stripe <span className="count">{v.soloInterno.length}</span>
                <InfoTip titulo="Solo en la plataforma">Clientes recurrentes (USA) que se facturan este mes en la plataforma pero que no tienen una suscripción activa en Stripe. Pueden pagar por otro medio, o faltar de vincular / estar canceladas en Stripe.</InfoTip>
              </h2></div>
              <div className="cf-table-wrap">
                <table className="cf-table" style={{ minWidth: 0 }}>
                  <thead><tr><th>Cliente</th><th className="r">Plataforma/mes</th><th>Estado factura</th><th>Nota</th></tr></thead>
                  <tbody>
                    {v.soloInterno.map((s) => (
                      <tr key={s.clienteId}>
                        <td className="nom">{s.clienteNombre}</td>
                        <td className="r">{usd(s.montoInterno)}</td>
                        <td><span className="cf-tag">{s.estadoFactura}</span></td>
                        <td><span className={`conc-badge ${s.vinculado ? "warn" : ""}`}>{s.vinculado ? "¿cancelada en Stripe?" : "sin vincular a Stripe"}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <p className="cf-nota">
            <b>Conciliación de solo lectura.</b> Compara el lado <b>USA/LLC</b> (Stripe, USD) con las facturas recurrentes de la plataforma. Colombia va por Bancolombia y no entra aquí. Para vincular un cliente con su cuenta de Stripe o enviar un cobro, usa <Link href="/trd/clientes/cobros">Cobros fallidos</Link>.
          </p>
        </>
      )}
    </main>
  );
}
