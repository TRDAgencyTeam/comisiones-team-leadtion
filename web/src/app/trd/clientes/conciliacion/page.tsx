import Link from "next/link";
import { soloAdmin } from "@/lib/sesion";
import { vistaConciliacionLeadtion, type FilaLeadtion, type TipoLeadtion, type SubSinVincular } from "@/lib/conciliacion";
import { previsualizarVinculacionStripe } from "@/lib/stripe-vinculacion";
import { InfoTip } from "@/components/InfoTip";
import { vincularManual, vincularClienteExistente, ignorarSub, aplicarVinculacionAhora, marcarNoStripe } from "./acciones";

export const metadata = { title: "Conciliación Stripe" };
export const dynamic = "force-dynamic";

const usd = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);

const ESTADO_STRIPE: Record<string, string> = {
  active: "Activa", past_due: "En mora", unpaid: "Sin pagar", trialing: "Prueba",
  paused: "Pausada", canceled: "Cancelada", incomplete: "Incompleta", scheduled: "Programada",
  sin_sub: "sin suscripción",
};
const TIPO_LT: Record<TipoLeadtion, { label: string; clase: string }> = {
  ok: { label: "OK", clase: "ok" },
  sin_vincular: { label: "Sin vincular", clase: "warn" },
  sin_sub_activa: { label: "⚠ Sin suscripción activa", clase: "bad" },
  monto: { label: "Monto distinto", clase: "warn" },
  servicio: { label: "Servicio/cuota activo", clase: "info" },
  programada: { label: "Programada (aún no inicia)", clase: "info" },
};

function FilaLt({ f, candidatos }: { f: FilaLeadtion; candidatos: SubSinVincular[] }) {
  const t = TIPO_LT[f.tipo];
  const claseFila = f.tipo === "sin_sub_activa" ? "conc-bad" : (f.tipo === "sin_vincular" || f.tipo === "monto") ? "conc-warn" : "";
  return (
    <tr className={claseFila}>
      <td className="nom">{f.nombre}<small>{f.email ?? "sin correo"}</small></td>
      <td className="r">{f.cobroEsperado > 0 ? usd(f.cobroEsperado) : "—"}</td>
      <td>
        {f.subMonto != null
          ? <><span className={`conc-est est-${f.subEstado}`}>{ESTADO_STRIPE[f.subEstado ?? ""] ?? f.subEstado}</span> <b>{usd(f.subMonto)}</b></>
          : f.servicioMonto != null
            ? <span className="cf-muted-num">— (cuota)</span>
            : f.stripeCustomerId ? <span className="cf-muted-num">sin membresía</span> : <span className="cf-muted-num">—</span>}
        {f.subDesc && <small className="conc-det">{f.subDesc}</small>}
        {f.servicioMonto != null && <small className="conc-det">+ cuota/servicio {usd(f.servicioMonto)}{f.servicioDesc ? ` · ${f.servicioDesc}` : ""}</small>}
      </td>
      <td>
        <span className={`conc-badge ${t.clase}`}>{t.label}</span>
        {f.tipo === "sin_vincular" && (
          <form action={vincularManual} className="conc-link">
            <input type="hidden" name="clienteId" value={f.clienteId} />
            <select name="customerId" defaultValue="" className="conc-sel">
              <option value="" disabled>Elegir cuenta de Stripe…</option>
              {candidatos.map((c) => (
                <option key={c.customerId} value={c.customerId}>{c.nombre} · {usd(c.monto)}{c.estado !== "active" ? ` · ${ESTADO_STRIPE[c.estado] ?? c.estado}` : ""}</option>
              ))}
            </select>
            <button type="submit" className="cf-btn cf-btn-ghost">Vincular</button>
          </form>
        )}
      </td>
    </tr>
  );
}

export default async function ConciliacionPage() {
  await soloAdmin();
  const lt = await vistaConciliacionLeadtion();
  const subsSinCliente = lt.subsSinVincular;
  const vinc = await previsualizarVinculacionStripe();

  return (
    <main className="cf cfb">
      <div className="cf-top">
        <div>
          <div className="cf-eyebrow">Módulo madre · Stripe · Leadtion</div>
          <h1 className="cf-title">Conciliación Stripe
            <InfoTip titulo="Conciliación Leadtion">Lista de tus clientes activos de Leadtion (Leadtion) y su vínculo con Stripe. Sirve para que cuadren los clientes y los valores (69/119/157…). Avisa cuando un cliente Leadtion no tiene suscripción activa en Stripe (ni membresía ni licencia) — por ejemplo, alguien que pagó un servicio en cuotas que ya terminó y debería pasar a membresía.</InfoTip>
          </h1>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Link href="/trd/clientes/conciliacion/consolidado" className="cf-btn cf-btn-ghost">Consolidado real (todos)</Link>
          <Link href="/trd/clientes/conciliacion/historial" className="cf-btn cf-btn-ghost">Historial real (Stripe)</Link>
        </div>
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

          {vinc.stripeOk && (
            <>
              <div className="cf-sec-head"><h2>Vincular clientes con Stripe <span className="count">{vinc.totalUsd}</span>
                <InfoTip titulo="¿Qué hago aquí?">Cada cliente de EE. UU. debe quedar enlazado con su cuenta de Stripe (así sus pagos se marcan solos y cuadra la conciliación). La plataforma enlaza sola, cada día, los que puede identificar con certeza (correo igual o nombre único). Lo ÚNICO que haces aquí es resolver los <b>dudosos</b>: si tienen cuenta en Stripe, la eliges del desplegable; si no la tienen (aún no han pagado por Stripe o pagan por otro medio), los dejas así.</InfoTip>
              </h2></div>
              <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginTop: 0 }}>
                <p className="cf-nota" style={{ margin: 0, flex: 1, minWidth: 260 }}>
                  De <b>{vinc.totalUsd}</b> clientes de EE. UU., <b>{vinc.yaVinculados.length}</b> ya están enlazados a Stripe
                  {vinc.propuestas.length > 0 && <> y <b>{vinc.propuestas.length}</b> se pueden enlazar solos</>}.
                  {vinc.sinMatch.length > 0
                    ? <> Tu única tarea: revisar los <b>{vinc.sinMatch.length} dudosos</b> de abajo.</>
                    : <> No queda nada por hacer a mano.</>}
                </p>
                {vinc.propuestas.length > 0 && (
                  <form action={aplicarVinculacionAhora}>
                    <button type="submit" className="cf-btn">Enlazar {vinc.propuestas.length} ahora</button>
                  </form>
                )}
              </div>

              {vinc.sinMatch.length > 0 && (
                <div className="cf-table-wrap">
                  <table className="cf-table" style={{ minWidth: 0 }}>
                    <thead><tr><th>Cliente (plataforma)</th><th>Correo</th><th>Cuenta de Stripe</th><th></th></tr></thead>
                    <tbody>
                      {vinc.sinMatch.map((c) => (
                        <tr key={c.clienteId} className="conc-warn">
                          <td className="nom">{c.nombre}</td>
                          <td className="srv">{c.email || <span className="cf-muted-num">sin correo</span>}</td>
                          <td>
                            <form action={vincularManual} className="conc-link">
                              <input type="hidden" name="clienteId" value={c.clienteId} />
                              <select name="customerId" defaultValue="" className="conc-sel">
                                <option value="" disabled>Elegir cuenta de Stripe…</option>
                                {vinc.candidatos.map((k) => (
                                  <option key={k.customerId} value={k.customerId}>
                                    {k.nombre}{k.monto > 0 ? ` · ${usd(k.monto)}/mes` : ""}{k.estado !== "active" ? ` · ${ESTADO_STRIPE[k.estado] ?? k.estado}` : ""}
                                  </option>
                                ))}
                              </select>
                              <button type="submit" className="cf-btn cf-btn-ghost">Vincular</button>
                            </form>
                          </td>
                          <td>
                            <form action={marcarNoStripe}>
                              <input type="hidden" name="clienteId" value={c.clienteId} />
                              <button type="submit" className="cf-btn cf-btn-ghost" title="Este cliente no paga por Stripe (p. ej. Zelle): deja de aparecer aquí">No paga por Stripe</button>
                            </form>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {vinc.propuestas.length > 0 && (
                <details className="cf-nota" style={{ marginTop: 8 }}>
                  <summary><b>{vinc.propuestas.length} se enlazan solos</b> (automático en la corrida de las 6am, o con el botón «Enlazar ahora»)</summary>
                  <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>
                    {vinc.propuestas.map((p) => (
                      <li key={p.clienteId}>{p.nombre} → <b>{p.nombreStripe || p.emailPropuesto || "Stripe"}</b> <span className="cf-muted-num">({p.razon === "correo" ? "correo igual" : "nombre único"})</span></li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}

          <div className="cf-sec-head"><h2>Clientes Leadtion <span className="count">{lt.filas.length}</span></h2></div>
          <div className="cf-table-wrap">
            <table className="cf-table">
              <thead>
                <tr><th>Cliente Leadtion</th><th className="r">Cobro esperado/mes</th><th>Suscripción en Stripe</th><th>Diagnóstico</th></tr>
              </thead>
              <tbody>
                {lt.filas.map((f) => <FilaLt key={f.clienteId} f={f} candidatos={lt.subsSinVincular} />)}
                {lt.filas.length === 0 && <tr><td colSpan={4} className="cf-empty" style={{ padding: 24 }}>No hay clientes Leadtion activos.</td></tr>}
              </tbody>
            </table>
          </div>

          {subsSinCliente.length > 0 && (
            <>
              <div className="cf-sec-head"><h2>Suscripciones en Stripe sin cliente Leadtion <span className="count">{subsSinCliente.length}</span>
                <InfoTip titulo="Sin cliente">Cuentas de Stripe (membresía o cuota, nunca la recarga de WhatsApp) que no están vinculadas a ningún cliente Leadtion activo. Aparecen en el desplegable de la tabla de arriba para enlazarlas con un clic. Si alguna no corresponde a un cliente Leadtion, déjala así.</InfoTip>
              </h2></div>
              <div className="cf-table-wrap">
                <table className="cf-table" style={{ minWidth: 0 }}>
                  <thead><tr><th>Nombre en Stripe</th><th>Concepto</th><th className="r">Monto/mes</th><th>Estado</th><th>Acción</th></tr></thead>
                  <tbody>
                    {subsSinCliente.map((s) => (
                      <tr key={s.customerId}>
                        <td className="nom">{s.nombre}</td>
                        <td className="srv">{s.desc ?? "—"}</td>
                        <td className="r">{usd(s.monto)}</td>
                        <td><span className={`conc-est est-${s.estado}`}>{ESTADO_STRIPE[s.estado] ?? s.estado}</span></td>
                        <td>
                          <form action={vincularClienteExistente} className="conc-link">
                            <input type="hidden" name="customerId" value={s.customerId} />
                            <select name="clienteId" defaultValue="" className="conc-sel">
                              <option value="" disabled>Vincular a cliente…</option>
                              {lt.clientesParaVincular.map((c) => (
                                <option key={c.id} value={c.id}>{c.nombre}</option>
                              ))}
                            </select>
                            <button type="submit" className="cf-btn cf-btn-ghost">Vincular</button>
                          </form>
                          <form action={ignorarSub} className="conc-link">
                            <input type="hidden" name="customerId" value={s.customerId} />
                            <input type="hidden" name="nombre" value={s.nombre} />
                            <button type="submit" className="cf-btn cf-btn-ghost">Ignorar (no es cliente)</button>
                          </form>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <div className="cf-sec-head"><h2>Cuentas revendidas · API WhatsApp <span className="count">{lt.revendidas.length}</span>
            <InfoTip titulo="API revendida">Clientes a los que les revendemos la API de WhatsApp (nos cuesta ~$10, se la vendemos a $12 → ganamos ~$2). Muestra el valor que dice la plataforma y, si se detecta, la recarga en Stripe. La recarga NO se suma a la membresía.</InfoTip>
          </h2></div>
          <div className="cf-table-wrap">
            <table className="cf-table" style={{ minWidth: 0 }}>
              <thead><tr><th>Cliente</th><th className="r">Revendida (plataforma)</th><th className="r">Recarga en Stripe</th><th>Vínculo</th></tr></thead>
              <tbody>
                {lt.revendidas.map((r) => (
                  <tr key={r.clienteId} className={r.valorPlataforma !== 12 ? "conc-warn" : ""}>
                    <td className="nom">{r.nombre}{r.esAgencia && <small>agencia</small>}</td>
                    <td className="r"><b>{usd(r.valorPlataforma)}</b></td>
                    <td className="r">{r.stripeRecarga != null ? usd(r.stripeRecarga) : <span className="cf-muted-num">—</span>}</td>
                    <td>{r.vinculado ? <span className="conc-badge ok">Vinculado</span> : <span className="conc-badge warn">Sin vincular</span>}</td>
                  </tr>
                ))}
                {lt.revendidas.length === 0 && <tr><td colSpan={4} className="cf-empty" style={{ padding: 16 }}>Ninguna cuenta con API revendida activa.</td></tr>}
              </tbody>
            </table>
          </div>

          <p className="cf-nota">
            La <b>vinculación es automática</b>: cada día (6 a.m.) la plataforma enlaza sola los clientes USD con su cuenta de Stripe y rellena correos, con alta certeza. Aquí solo quedan por resolver a mano los casos dudosos (usa los desplegables). <b>"⚠ Sin suscripción activa"</b> = cliente Leadtion que no tiene ninguna suscripción activa en Stripe (ni membresía ni licencia). <b>"Programada"</b> = la membresía ya existe pero empieza en una fecha futura. La <b>recarga de API</b> ($10–$12) nunca se suma a la membresía: se concilia aparte en "Cuentas revendidas". Los montos están en USD (lado USA/LLC); Colombia va por Bancolombia.
          </p>
        </>
      )}
    </main>
  );
}
