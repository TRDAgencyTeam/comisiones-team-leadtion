import Link from "next/link";
import { soloAdmin } from "@/lib/sesion";
import { vistaConciliacionLeadtion, vistaConciliacion, type FilaLeadtion, type TipoLeadtion } from "@/lib/conciliacion";
import { InfoTip } from "@/components/InfoTip";
import { vincularStripeAuto, vincularManual } from "./acciones";

export const metadata = { title: "Conciliación Stripe" };
export const dynamic = "force-dynamic";

const usd = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);

const ESTADO_STRIPE: Record<string, string> = {
  active: "Activa", past_due: "En mora", unpaid: "Sin pagar", trialing: "Prueba",
  paused: "Pausada", canceled: "Cancelada", incomplete: "Incompleta",
};
const TIPO_LT: Record<TipoLeadtion, { label: string; clase: string }> = {
  ok: { label: "OK", clase: "ok" },
  sin_vincular: { label: "Sin vincular", clase: "warn" },
  sin_sub_activa: { label: "⚠ Sin suscripción activa", clase: "bad" },
  monto: { label: "Monto distinto", clase: "warn" },
};

function FilaLt({ f }: { f: FilaLeadtion }) {
  const t = TIPO_LT[f.tipo];
  return (
    <tr className={f.tipo === "sin_sub_activa" ? "conc-bad" : f.tipo !== "ok" ? "conc-warn" : ""}>
      <td className="nom">{f.nombre}<small>{f.email ?? "sin correo"}</small></td>
      <td className="r">{f.cobroEsperado > 0 ? usd(f.cobroEsperado) : "—"}</td>
      <td>
        {f.subMonto != null
          ? <><span className={`conc-est est-${f.subEstado}`}>{ESTADO_STRIPE[f.subEstado ?? ""] ?? f.subEstado}</span> <b>{usd(f.subMonto)}</b></>
          : f.stripeCustomerId ? <span className="cf-muted-num">sin suscripción</span> : <span className="cf-muted-num">—</span>}
        {f.subDesc && <small className="conc-det">{f.subDesc}</small>}
      </td>
      <td>
        <span className={`conc-badge ${t.clase}`}>{t.label}</span>
        {f.tipo === "sin_vincular" && (
          <form action={vincularManual} className="conc-link">
            <input type="hidden" name="clienteId" value={f.clienteId} />
            <input type="text" name="customerId" placeholder="cus_…" />
            <button type="submit" className="cf-btn cf-btn-ghost">Vincular</button>
          </form>
        )}
      </td>
    </tr>
  );
}

export default async function ConciliacionPage() {
  await soloAdmin();
  const [lt, v] = await Promise.all([vistaConciliacionLeadtion(), vistaConciliacion()]);

  // Suscripciones de Stripe que NO emparejaron con ningún cliente (para vincular a mano).
  const subsSinCliente = v.filas.filter((f) => f.tipo === "sin_cliente");

  return (
    <main className="cf cfb">
      <div className="cf-top">
        <div>
          <div className="cf-eyebrow">Módulo madre · Stripe · Leadtion</div>
          <h1 className="cf-title">Conciliación Stripe
            <InfoTip titulo="Conciliación Leadtion">Lista de tus clientes activos de Leadtion (Leadtion) y su vínculo con Stripe. Sirve para que cuadren los clientes y los valores (69/119/157…). Avisa cuando un cliente Leadtion no tiene suscripción activa en Stripe (ni membresía ni licencia) — por ejemplo, alguien que pagó un servicio en cuotas que ya terminó y debería pasar a membresía.</InfoTip>
          </h1>
        </div>
        <form action={vincularStripeAuto}>
          <button type="submit" className="cf-btn">Vincular con Stripe automáticamente</button>
        </form>
      </div>

      {!lt.configurado && <p className="alerta">Falta configurar <b>STRIPE_SECRET_KEY</b> en Vercel: sin eso no se puede leer Stripe.</p>}

      {lt.configurado && (
        <>
          <div className="cf-iva-strip cfb-strip" style={{ gridTemplateColumns: "repeat(4, 1fr)" }}>
            <div><span>Clientes Leadtion activos</span><b>{lt.resumen.total}</b></div>
            <div><span>Vinculados a Stripe</span><b>{lt.resumen.vinculados}</b></div>
            <div className={lt.resumen.sinSubActiva ? "hl" : ""}><span>⚠ Sin suscripción activa</span><b>{lt.resumen.sinSubActiva}</b></div>
            <div><span>Total mensual en Stripe</span><b>{usd(lt.resumen.montoStripe)}</b></div>
          </div>

          <div className="cf-sec-head"><h2>Clientes Leadtion <span className="count">{lt.filas.length}</span></h2></div>
          <div className="cf-table-wrap">
            <table className="cf-table">
              <thead>
                <tr><th>Cliente Leadtion</th><th className="r">Cobro esperado/mes</th><th>Suscripción en Stripe</th><th>Diagnóstico</th></tr>
              </thead>
              <tbody>
                {lt.filas.map((f) => <FilaLt key={f.clienteId} f={f} />)}
                {lt.filas.length === 0 && <tr><td colSpan={4} className="cf-empty" style={{ padding: 24 }}>No hay clientes Leadtion activos.</td></tr>}
              </tbody>
            </table>
          </div>

          {subsSinCliente.length > 0 && (
            <>
              <div className="cf-sec-head"><h2>Suscripciones en Stripe sin cliente <span className="count">{subsSinCliente.length}</span>
                <InfoTip titulo="Sin cliente">Suscripciones que cobra Stripe pero que no se pudieron emparejar con ningún cliente de la plataforma (ni por correo ni por nombre). Revisa si son clientes nuevos por crear, o productos de una sola vez.</InfoTip>
              </h2></div>
              <div className="cf-table-wrap">
                <table className="cf-table" style={{ minWidth: 0 }}>
                  <thead><tr><th>Nombre en Stripe</th><th>Correo</th><th>Concepto</th><th className="r">Stripe/mes</th><th>Estado</th></tr></thead>
                  <tbody>
                    {subsSinCliente.map((s) => (
                      <tr key={s.subId}>
                        <td className="nom">{s.clienteNombre}</td>
                        <td>{s.email ?? "—"}</td>
                        <td className="srv">{s.descripcion ?? "—"}</td>
                        <td className="r">{usd(s.montoStripe)}</td>
                        <td><span className={`conc-est est-${s.estadoStripe}`}>{ESTADO_STRIPE[s.estadoStripe] ?? s.estadoStripe}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <p className="cf-nota">
            <b>"⚠ Sin suscripción activa"</b> = cliente Leadtion que no tiene ninguna suscripción activa en Stripe (ni membresía ni licencia). Por ejemplo, alguien que pagó un servicio en cuotas (Agente IA) que ya terminó y debería pasar a membresía/soporte — entra y asígnale el plan. Los montos están en USD (lado USA/LLC); Colombia va por Bancolombia. Primero dale a <b>"Vincular con Stripe automáticamente"</b> para emparejar por correo/nombre.
          </p>
        </>
      )}
    </main>
  );
}
