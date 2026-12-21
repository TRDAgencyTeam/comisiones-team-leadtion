import Link from "next/link";
import { notFound } from "next/navigation";
import { soloAdmin } from "@/lib/sesion";
import { fichaDirectorio } from "@/lib/directorio";
import { mesLargo } from "@/lib/clientes";
import { marcarNoStripe, reactivarStripe } from "../../conciliacion/acciones";

export const metadata = { title: "Ficha de cliente" };
export const dynamic = "force-dynamic";

const usd = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);
const ini = (s: string) => s.split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
const colores = ["#6366f1", "#0ea5e9", "#14b8a6", "#f59e0b", "#ec4899", "#8b5cf6", "#10b981", "#ef4444"];
const color = (s: string) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return colores[h % colores.length]; };

const EST_FACT: Record<string, { l: string; c: string }> = {
  pagado: { l: "Pagado", c: "ok" }, facturado: { l: "Facturado", c: "info" },
  por_facturar: { l: "Por facturar", c: "warn" }, programado: { l: "Programado", c: "info" },
  por_confirmar: { l: "Por confirmar", c: "warn" }, anulado: { l: "Anulado", c: "" },
};

export default async function FichaDirPage({ params }: { params: Promise<{ id: string }> }) {
  await soloAdmin();
  const { id } = await params;
  const c = await fichaDirectorio(Number(id));
  if (!c) notFound();

  const tipoLbl = c.tipo === "agencia" ? "Agencia" : c.tipo === "leadtion" ? "Leadtion" : "—";

  return (
    <main className="cf cfb">
      <Link href="/trd/clientes/directorio" className="dir-back">← Clientes</Link>

      {/* Cabecera */}
      <div className="dir-fhead">
        <span className="dir-av lg" style={{ background: color(c.nombre) }}>{ini(c.nombre)}</span>
        <div className="dir-fhead-info">
          <h1>{c.nombre}</h1>
          <div className="dir-sub">
            <span>✉ {c.email || "sin correo"}</span>
            <span>☎ {c.whatsapp || "—"}</span>
            {c.fechaActivacion && <span>⬤ Entró {c.fechaActivacion}</span>}
          </div>
          <div className="dir-chips">
            <span className="conc-badge" style={{ background: "#eef2ff", color: "#4f46e5" }}>{tipoLbl}</span>
            {c.estado === "activo" ? <span className="conc-badge ok">Activo</span>
              : c.estado === "pausado" ? <span className="conc-badge warn">Pausado</span>
              : <span className="conc-badge">Cancelado</span>}
            {c.stripe.vinculado ? <span className="conc-badge ok">Stripe ✓</span>
              : c.stripe.noAplica ? <span className="conc-badge">No paga por Stripe</span>
              : <span className="conc-badge warn">Stripe sin vincular</span>}
          </div>
        </div>
        <div className="dir-fhead-act">
          <Link href={`/trd/clientes/facturacion`} className="cf-btn cf-btn-ghost">Ir a Facturación</Link>
        </div>
      </div>

      {/* KPIs */}
      <div className="cf-kpis" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12, marginBottom: 16 }}>
        <div className="cf-kpi"><div className="lbl">Facturas</div><div className="big">{c.nFacturas}</div><div className="sub">históricas</div></div>
        <div className="cf-kpi"><div className="lbl">Total pagado</div><div className="big">{usd(c.totalFacturado)}</div><div className="sub">histórico</div></div>
        <div className="cf-kpi"><div className="lbl">Último pago</div><div className="big" style={{ fontSize: "1rem" }}>{c.ultimoPago ?? "—"}</div><div className="sub">{c.stripe.vinculado ? "vía Stripe" : "otro medio"}</div></div>
        <div className="cf-kpi"><div className="lbl">Suscripción Stripe</div><div className="big" style={{ fontSize: "1rem" }}>{c.stripe.suscripcion ?? "—"}</div><div className="sub">{c.stripe.vinculado ? "vinculado" : "sin vincular"}</div></div>
      </div>

      <div className="dir-grid">
        {/* Columna izquierda */}
        <div>
          <div className="cf-sec-head"><h2>Plan y servicios</h2></div>
          <div className="cf-card">
            <dl className="dir-dl">
              <div><dt>Plan</dt><dd>{c.plan || "—"}</dd></div>
              <div><dt>Licencia</dt><dd>{c.valorLicencia != null ? `${usd(c.valorLicencia)}/mes` : "—"}</dd></div>
              {c.soporteValor != null && <div><dt>Soporte</dt><dd>{usd(c.soporteValor)}/mes</dd></div>}
              <div><dt>CRM en marketing</dt><dd>{c.incluyeCrm ? "Sí" : "No"}</dd></div>
              {c.serviciosAdicionales && <div><dt>Adicionales</dt><dd>{c.serviciosAdicionales}</dd></div>}
              {c.estado !== "activo" && c.motivoEstado && <div><dt>Motivo estado</dt><dd>{c.motivoEstado}</dd></div>}
            </dl>
          </div>

          <div className="cf-sec-head"><h2>Historial de pagos <span className="count">{c.nFacturas}</span></h2></div>
          <div className="cf-table-wrap">
            <table className="cf-table" style={{ minWidth: 0 }}>
              <thead><tr><th>Mes</th><th>Servicios</th><th className="r">Monto</th><th>Estado</th><th className="r">Medio</th></tr></thead>
              <tbody>
                {c.facturas.map((f, i) => {
                  const e = EST_FACT[f.estado] ?? { l: f.estado, c: "" };
                  return (
                    <tr key={i}>
                      <td>{mesLargo(f.mes)}</td>
                      <td className="srv">{f.servicios ? f.servicios.replace(/\s*\(.*?\)/g, "") : "—"}</td>
                      <td className="r">{usd(f.facturado)}</td>
                      <td><span className={`conc-badge ${e.c}`}>{e.l}</span></td>
                      <td className="r cf-muted-num">{f.medio ?? (f.fechaPago ? "—" : "")}</td>
                    </tr>
                  );
                })}
                {c.facturas.length === 0 && <tr><td colSpan={5} className="cf-empty" style={{ padding: 16 }}>Sin facturas registradas.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        {/* Columna derecha */}
        <div>
          <div className="cf-sec-head"><h2>Stripe</h2></div>
          <div className="cf-card">
            {c.stripe.vinculado ? (
              <>
                <div className="dir-stripe-ok">✓ Vinculado y sincronizado</div>
                <dl className="dir-dl">
                  <div><dt>Cuenta (customer)</dt><dd className="mono" style={{ fontSize: 12.5 }}>{c.stripe.customerId}</dd></div>
                  <div><dt>Correo en Stripe</dt><dd>{c.stripe.error ? <span className="cf-muted-num">no se pudo leer</span> : (c.stripe.emailStripe || <span className="cf-muted-num">—</span>)}
                    {c.stripe.coincideEmail === false && <small style={{ display: "block", color: "#b45309" }}>⚠ distinto al de la plataforma ({c.stripe.emailPlataforma})</small>}
                    {c.stripe.coincideEmail === true && <small style={{ display: "block", color: "#15803d" }}>coincide con la plataforma</small>}
                  </dd></div>
                  {c.stripe.telefonoStripe && <div><dt>Teléfono en Stripe</dt><dd>{c.stripe.telefonoStripe}</dd></div>}
                  <div><dt>Suscripción</dt><dd>{c.stripe.suscripcion ?? "—"}</dd></div>
                </dl>
              </>
            ) : c.stripe.noAplica ? (
              <>
                <div className="dir-stripe-ok" style={{ background: "color-mix(in srgb, var(--muted) 12%, transparent)", color: "var(--muted)" }}>Marcado: no paga por Stripe</div>
                <p className="cf-hint" style={{ margin: "8px 0 0" }}>Este cliente paga por otro medio (Zelle, transferencia…), así que no se busca en Stripe ni cuenta como alerta.</p>
                <form action={reactivarStripe} style={{ marginTop: 8 }}>
                  <input type="hidden" name="clienteId" value={c.id} />
                  <button type="submit" className="cf-btn cf-btn-ghost">Volver a considerar para Stripe</button>
                </form>
              </>
            ) : (
              <>
                <div className="dir-stripe-warn">⚠ Sin vincular a Stripe</div>
                <p className="cf-hint" style={{ margin: "8px 0 0" }}>
                  Si tiene cuenta en Stripe, enlázalo en <Link href="/trd/clientes/conciliacion" className="link-ver">Conciliación →</Link> (ahí eliges la cuenta). Si paga por otro medio, márcalo abajo para que deje de salir como alerta.
                </p>
                <form action={marcarNoStripe} style={{ marginTop: 8 }}>
                  <input type="hidden" name="clienteId" value={c.id} />
                  <button type="submit" className="cf-btn cf-btn-ghost">No paga por Stripe</button>
                </form>
              </>
            )}
          </div>

          <div className="cf-sec-head"><h2>Cobros y correos</h2></div>
          <div className="cf-card">
            {c.cobros.length === 0 ? (
              <p className="cf-hint" style={{ margin: 0 }}><span className="conc-badge ok">Al día</span> Sin pagos fallidos ni correos de cobro.</p>
            ) : (
              c.cobros.map((co, i) => (
                <div key={i} className="dir-cobro">
                  <div className="dir-cobro-top">
                    <span className={`conc-badge ${co.estado === "recuperado" ? "ok" : co.estado === "activo" ? "bad" : ""}`}>
                      {co.estado === "recuperado" ? "Recuperado" : co.estado === "activo" ? "En seguimiento" : co.estado}
                    </span>
                    <b>{usd(co.monto)}</b>
                    {co.marca && <span className="cf-muted-num">· {co.marca === "trd" ? "TRD" : "Leadtion"}</span>}
                  </div>
                  {co.concepto && <div className="srv" style={{ margin: "4px 0" }}>{co.concepto.replace(/\s*\(.*?\)/g, "")}</div>}
                  <dl className="dir-dl tight">
                    <div><dt>Intentos de cobro</dt><dd>{co.intentos}</dd></div>
                    <div><dt>Correos enviados</dt><dd>{co.recordatorios}{co.ultimoEnvioEmail ? ` · último ${co.ultimoEnvioEmail}` : ""}</dd></div>
                    {co.ultimoEnvioWa && <div><dt>WhatsApp</dt><dd>enviado · {co.ultimoEnvioWa}</dd></div>}
                    {co.ultimoFallo && <div><dt>Último fallo</dt><dd>{co.ultimoFallo}</dd></div>}
                  </dl>
                </div>
              ))
            )}
            <p className="cf-hint" style={{ marginBottom: 0 }}><Link href="/trd/clientes/cobros" className="link-ver">Ver panel de Cobros fallidos →</Link></p>
          </div>

          <div className="cf-sec-head"><h2>Afiliado</h2></div>
          <div className="cf-card">
            {c.afiliado ? (
              <>
                <p className="cf-hint" style={{ marginTop: 0 }}>
                  Referido por <b>{c.afiliado.nombre}</b> · Devengado {usd(c.afiliado.totalDevengado)} · Pagado {usd(c.afiliado.totalPagado)} ({c.afiliado.pagadas}/3)
                  {" · "}<Link href={`/afiliados/clientes/${c.afiliado.ref}`} className="link-ver">ver en Afiliados →</Link>
                </p>
                <div className="cf-table-wrap">
                  <table className="cf-table" style={{ minWidth: 0 }}>
                    <thead><tr><th>Mes</th><th>Concepto</th><th className="r">Monto</th><th>Estado</th></tr></thead>
                    <tbody>
                      {c.afiliado.filas.map((f, i) => (
                        <tr key={i}>
                          <td>{mesLargo(f.mes)}</td>
                          <td className="srv">{f.concepto}</td>
                          <td className="r">{usd(f.monto)}</td>
                          <td>{f.pagado ? <span className="conc-badge ok">✓ Pagado{f.fechaPago ? ` · ${f.fechaPago}` : ""}</span> : <span className="conc-badge warn">Pendiente</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <p className="cf-hint" style={{ margin: 0 }}>Cliente directo — sin afiliado.</p>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
