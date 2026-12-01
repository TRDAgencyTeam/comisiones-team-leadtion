import { soloAdmin } from "@/lib/sesion";
import { vistaCobrosFallidos, type CobroFallido } from "@/lib/cobros-fallidos";
import { InfoTip } from "@/components/InfoTip";
import { reenviarCobro, cerrarCobro, reactivarCobro, guardarConfigDunning, enviarEjemplosCobro, enviarAvisoRevision, enviarRevisionFila } from "./acciones";

export const metadata = { title: "Cobros fallidos" };
export const dynamic = "force-dynamic";

const money = (n: number, moneda: string) =>
  new Intl.NumberFormat("es-CO", { style: "currency", currency: (moneda || "usd").toUpperCase(), maximumFractionDigits: 2 }).format(n);

const fFecha = (iso: string | null) => {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("es-CO", { day: "numeric", month: "short", year: "numeric" });
};
const fRel = (iso: string | null) => {
  if (!iso) return "—";
  const dias = Math.round((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (dias <= 0) return "hoy";
  if (dias === 1) return "ayer";
  return `hace ${dias} d`;
};

function MarcaBadge({ marca }: { marca: string | null }) {
  const trd = marca === "trd";
  return <span className={`cfb-marca ${trd ? "trd" : "leadtion"}`}>{trd ? "TRD Agency" : "Leadtion"}</span>;
}

function FilaActiva({ c }: { c: CobroFallido }) {
  const urgente = c.intentos >= 3;
  return (
    <tr className={urgente ? "cfb-urgente" : ""}>
      <td className="nom">
        {c.clienteNombre}
        <small>{c.email ?? "sin correo"}{c.whatsapp ? ` · ${c.whatsapp}` : ""}</small>
      </td>
      <td><MarcaBadge marca={c.marca} /></td>
      <td className="srv">{c.concepto ?? "—"}</td>
      <td className="r">{money(c.monto, c.moneda)}</td>
      <td className="cfb-motivo">{c.motivoTexto ?? "—"}</td>
      <td className="r"><span className={`cfb-intentos${urgente ? " alto" : ""}`}>{c.intentos}</span></td>
      <td>
        <div className="cfb-avisos">
          <span title="Correos enviados">✉ {c.recordatorios}</span>
          <small>{fRel(c.ultimoEnvioEmail)}</small>
          {c.ultimoEnvioWa && <span className="wa" title="WhatsApp enviado">WA ✓</span>}
        </div>
      </td>
      <td>
        <span className="acc cfb-acc">
          {c.hostedUrl && <a href={c.hostedUrl} target="_blank" rel="noopener noreferrer" className="cf-btn cf-btn-ghost">Enlace de pago ↗</a>}
          <form action={reenviarCobro}><input type="hidden" name="id" value={c.id} /><button type="submit" className="cf-btn cf-btn-ghost">Reenviar aviso</button></form>
          <form action={enviarRevisionFila}><input type="hidden" name="id" value={c.id} /><button type="submit" className="cf-btn cf-btn-ghost">Aviso de revisión</button></form>
          <form action={cerrarCobro}><input type="hidden" name="id" value={c.id} /><input type="hidden" name="estado" value="recuperado" /><button type="submit" className="cf-btn cf-btn-ghost ok">Ya pagó</button></form>
          <form action={cerrarCobro}><input type="hidden" name="id" value={c.id} /><input type="hidden" name="estado" value="cancelado" /><button type="submit" className="cf-btn cf-btn-ghost danger">Detener</button></form>
        </span>
      </td>
    </tr>
  );
}

export default async function CobrosFallidosPage() {
  await soloAdmin();
  const { activos, resueltos, config, stripeConfigurado } = await vistaCobrosFallidos();
  const totalActivo = activos.reduce((s, c) => s + c.monto, 0);
  const enRiesgo = activos.filter((c) => c.intentos >= 3).length;

  return (
    <main className="cf cfb">
      <div className="cf-top">
        <div>
          <div className="cf-eyebrow">Módulo madre · Stripe</div>
          <h1 className="cf-title">Cobros fallidos
            <InfoTip titulo="Cobros fallidos">Cuando Stripe no logra cobrar una suscripción (tarjeta sin fondos, vencida…), el cliente recibe un correo amable con un enlace seguro de Stripe para actualizar su tarjeta. Al 3er intento también se le escribe por WhatsApp. Las recargas de GHL se ignoran. Nosotros nunca guardamos datos de tarjeta.</InfoTip>
          </h1>
        </div>
        <form action={enviarEjemplosCobro}>
          <button type="submit" className="cf-btn cf-btn-ghost">Enviar ejemplos a Contabilidad</button>
        </form>
      </div>

      {!stripeConfigurado && <p className="alerta">Falta configurar <b>STRIPE_SECRET_KEY</b> en Vercel: hasta entonces no entran eventos de Stripe.</p>}

      <div className="cf-iva-strip cfb-strip">
        <div><span>Cobros en seguimiento</span><b>{activos.length}</b></div>
        <div><span>Monto por recuperar</span><b>{money(totalActivo, "usd")}</b></div>
        <div className={enRiesgo ? "hl" : ""}><span>En riesgo (3+ intentos)</span><b>{enRiesgo}</b></div>
      </div>

      <div className="cf-sec-head"><h2>En seguimiento <span className="count">{activos.length}</span></h2></div>
      <div className="cf-table-wrap">
        <table className="cf-table">
          <thead>
            <tr><th>Cliente</th><th>Marca</th><th>Concepto</th><th className="r">Monto</th><th>Motivo del rechazo</th><th className="r">Intentos</th><th>Avisos</th><th></th></tr>
          </thead>
          <tbody>
            {activos.map((c) => <FilaActiva key={c.id} c={c} />)}
            {activos.length === 0 && <tr><td colSpan={8} className="cf-empty" style={{ padding: 24 }}>Ningún cobro fallido pendiente. 🎉</td></tr>}
          </tbody>
        </table>
      </div>

      {resueltos.length > 0 && (
        <>
          <div className="cf-sec-head"><h2>Resueltos (recientes) <span className="count">{resueltos.length}</span></h2></div>
          <div className="cf-table-wrap">
            <table className="cf-table">
              <thead><tr><th>Cliente</th><th>Marca</th><th>Concepto</th><th className="r">Monto</th><th>Estado</th><th>Último fallo</th><th></th></tr></thead>
              <tbody>
                {resueltos.map((c) => (
                  <tr key={c.id}>
                    <td className="nom">{c.clienteNombre}</td>
                    <td><MarcaBadge marca={c.marca} /></td>
                    <td className="srv">{c.concepto ?? "—"}</td>
                    <td className="r">{money(c.monto, c.moneda)}</td>
                    <td><span className={`cfb-estado ${c.estado}`}>{c.estado === "recuperado" ? "Pagado" : "Detenido"}</span></td>
                    <td>{fFecha(c.ultimoFallo)}</td>
                    <td><form action={reactivarCobro}><input type="hidden" name="id" value={c.id} /><button type="submit" className="cf-btn cf-btn-ghost">Reactivar</button></form></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <details className="cfb-config">
        <summary>Enviar aviso de revisión a un cliente <InfoTip titulo="Aviso de revisión">Correo especial (distinto al recordatorio normal) para clientes cuyos pagos vienen fallando desde hace meses. Le informa que se detectaron errores desde el mes que indiques y le pide regularizar. Se envía con copia a Contabilidad y queda en seguimiento aquí.</InfoTip></summary>
        <form action={enviarAvisoRevision} className="cfb-config-form">
          <div className="cfb-field"><label>Nombre del cliente</label><input type="text" name="nombre" placeholder="Jaqueline Firvida" /></div>
          <div className="cfb-field"><label>Correo</label><input type="email" name="email" placeholder="correo@cliente.com" required /></div>
          <div className="cfb-field"><label>Marca</label>
            <select name="marca" defaultValue="leadtion"><option value="leadtion">Leadtion</option><option value="trd">TRD Agency</option></select>
          </div>
          <div className="cfb-field"><label>Servicio / concepto</label><input type="text" name="concepto" placeholder="Leadtion Soporte Estándar + Licencia" /></div>
          <div className="cfb-field"><label>Monto pendiente / a regularizar (USD)</label><input type="number" name="monto" step="0.01" placeholder="174" /></div>
          <div className="cfb-field"><label>Pagos con error desde</label><input type="text" name="desdeMes" placeholder="octubre" /></div>
          <div className="cfb-field ancho"><label>Enlace de pago de Stripe (opcional)</label><input type="text" name="hostedUrl" placeholder="https://invoice.stripe.com/… (si lo tienes; si no, el correo pide contactar)" /></div>
          <input type="hidden" name="clienteId" value="" />
          <div className="cfb-config-foot"><button type="submit" className="cf-btn">Enviar aviso de revisión</button></div>
        </form>
      </details>

      <details className="cfb-config">
        <summary>Ajustes de avisos y reglas <InfoTip titulo="Cadencia">La cadencia real la marca Stripe: reintenta el cobro solo (~cada 2 días) y cada reintento manda un aviso. Aquí defines cuántos correos como máximo, en qué intento empieza el WhatsApp y cómo se distinguen las recargas de los cobros reales.</InfoTip></summary>
        <form action={guardarConfigDunning} className="cfb-config-form">
          <label className="cfb-switch">
            <input type="checkbox" name="activo" value="1" defaultChecked={config.activo} />
            <span>Avisos automáticos activos</span>
          </label>
          <div className="cfb-field">
            <label>Máximo de correos</label>
            <input type="number" name="maxRecordatorios" min={1} max={10} defaultValue={config.maxRecordatorios} />
          </div>
          <div className="cfb-field">
            <label>WhatsApp desde el intento N°</label>
            <input type="number" name="whatsappDesdeIntento" min={1} max={10} defaultValue={config.whatsappDesdeIntento} />
          </div>
          <div className="cfb-field">
            <label>Recarga si el monto ≤ (USD)</label>
            <input type="number" name="recargaMontoMax" min={0} step="0.01" defaultValue={config.recargaMontoMax} />
          </div>
          <div className="cfb-field ancho">
            <label>Montos de membresía Leadtion (coma)</label>
            <input type="text" name="leadtionMontos" defaultValue={config.leadtionMontos} />
          </div>
          <div className="cfb-field ancho">
            <label>Patrón de recargas (regex, avanzado)</label>
            <input type="text" name="recargaPatron" defaultValue={config.recargaPatron} />
          </div>
          <div className="cfb-config-foot">
            <button type="submit" className="cf-btn">Guardar ajustes</button>
          </div>
        </form>
      </details>
    </main>
  );
}
