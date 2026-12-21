import { soloAdmin } from "@/lib/sesion";
import { vistaCobrosFallidos, type CobroFallido } from "@/lib/cobros-fallidos";
import { InfoTip } from "@/components/InfoTip";
import { consulta } from "@/lib/db";
import { HORAS_GRACIA } from "@/lib/dunning";
import { plantillaCobroFallido } from "@/lib/email";
import Link from "next/link";
import { ModalBoton } from "@/components/ModalBoton";
import { IconoAjustes, IconoCorreo } from "@/components/Iconos";
import { cargarPlantillas, type PlantillaGuardada } from "@/lib/plantillas-db";
import { clavePlantilla } from "@/lib/plantillas-correo";
import { reenviarCobro, cerrarCobro, reactivarCobro, guardarConfigDunning, enviarAvisoRevision, enviarRevisionFila, asignarClienteCobro } from "./acciones";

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

function MarcaBadge({ marca, clienteId }: { marca: string | null; clienteId?: number | null }) {
  if (clienteId === null || (marca !== "trd" && marca !== "leadtion")) {
    return <span className="cfb-marca revisar">Sin cliente · revisar</span>;
  }
  const trd = marca === "trd";
  return <span className={`cfb-marca ${trd ? "trd" : "leadtion"}`}>{trd ? "TRD Agency" : "Leadtion"}</span>;
}

type ClienteOpt = { id: number; nombre: string };

function FilaActiva({ c, clientes, plantillas }: { c: CobroFallido; clientes: ClienteOpt[]; plantillas: Record<string, PlantillaGuardada> }) {
  const urgente = c.intentos >= 3;
  const ligado = c.clienteId != null && (c.marca === "trd" || c.marca === "leadtion");
  const horas = c.primerFallo ? (Date.now() - new Date(c.primerFallo).getTime()) / 3_600_000 : 999;
  const enEspera = c.recordatorios === 0 && horas < HORAS_GRACIA;
  const nivel = Math.min(c.recordatorios + 1, 3) as 1 | 2 | 3;
  const previa = ligado
    ? plantillaCobroFallido({
        nombre: c.clienteNombre, marca: c.marca === "trd" ? "trd" : "leadtion", nivel,
        concepto: c.concepto ?? "", monto: c.monto, moneda: c.moneda,
        hostedUrl: c.hostedUrl, motivoTexto: c.motivoTexto,
        textos: plantillas[clavePlantilla(`cobro${nivel}`, c.marca === "trd" ? "trd" : "leadtion")]?.textos,
      })
    : null;
  return (
    <tr className={urgente ? "cfb-urgente" : ""}>
      <td className="nom">
        {c.clienteNombre}
        <small>{c.email ?? "sin correo"}{c.whatsapp ? ` · ${c.whatsapp}` : ""}</small>
        {!ligado && (
          <form action={asignarClienteCobro} className="cfb-asignar">
            <input type="hidden" name="id" value={c.id} />
            <select name="clienteId" defaultValue="" required>
              <option value="" disabled>Asignar cliente…</option>
              {clientes.map((k) => <option key={k.id} value={k.id}>{k.nombre}</option>)}
            </select>
            <button type="submit" className="cf-btn cf-btn-ghost">Asignar</button>
          </form>
        )}
      </td>
      <td><MarcaBadge marca={c.marca} clienteId={c.clienteId} /></td>
      <td className="srv">
        {c.concepto ?? "—"}
        {previa && (
          <details className="cfb-preview">
            <summary>Ver correo ({nivel === 1 ? "1er" : nivel === 2 ? "2º" : "último"} aviso)</summary>
            <div style={{ fontSize: "0.8rem", margin: "4px 0" }}><b>Asunto:</b> {previa.subject}</div>
            <iframe srcDoc={previa.html} title={`Vista previa ${c.clienteNombre}`} sandbox="" />
          </details>
        )}
      </td>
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
          {ligado && !enEspera && (
            <form action={reenviarCobro}><input type="hidden" name="id" value={c.id} /><button type="submit" className="cf-btn cf-btn-primary">Aprobar y enviar</button></form>
          )}
          {ligado && enEspera && <span className="cfb-espera">Esperando {HORAS_GRACIA} h (Stripe reintenta)</span>}
          {ligado && <form action={enviarRevisionFila}><input type="hidden" name="id" value={c.id} /><button type="submit" className="cf-btn cf-btn-ghost">Aviso de revisión</button></form>}
          <form action={cerrarCobro}><input type="hidden" name="id" value={c.id} /><input type="hidden" name="estado" value="recuperado" /><button type="submit" className="cf-btn cf-btn-ghost ok">Ya pagó</button></form>
          <form action={cerrarCobro}><input type="hidden" name="id" value={c.id} /><input type="hidden" name="estado" value="cancelado" /><button type="submit" className="cf-btn cf-btn-ghost danger">Detener</button></form>
        </span>
      </td>
    </tr>
  );
}

export default async function CobrosFallidosPage() {
  await soloAdmin();
  const [{ activos, resueltos, config, stripeConfigurado }, clientesR, plantillas] = await Promise.all([
    vistaCobrosFallidos(),
    consulta(`select id, nombre from public.clientes order by nombre`),
    cargarPlantillas(),
  ]);
  const clientes: ClienteOpt[] = (clientesR as Record<string, unknown>[]).map((k) => ({ id: Number(k.id), nombre: String(k.nombre) }));
  const totalActivo = activos.reduce((s, c) => s + c.monto, 0);
  const enRiesgo = activos.filter((c) => c.intentos >= 3).length;

  return (
    <main className="cf cfb">
      <div className="cf-top">
        <div>
          <div className="cf-eyebrow">Módulo madre · Stripe</div>
          <h1 className="cf-title">Cobros fallidos
            <InfoTip titulo="Cobros fallidos">Stripe avisa cuando no logra cobrar. Nada se envía solo: revisa la vista previa (marca, servicio y monto salen de Facturación) y pulsa Aprobar y enviar. El primer aviso se habilita 24 h después del fallo. Si el cobro no se liga a un cliente, asígnalo primero. Las recargas de GHL se ignoran.</InfoTip>
          </h1>
        </div>
        <div className="cfb-top-acc">
          <span className={`cfb-estado-envio ${config.activo ? "on" : "off"}`}>{config.activo ? "Envío habilitado" : "Envío pausado"}</span>
          <ModalBoton titulo="Aviso de revisión a un cliente" boton="Aviso de revisión" ancho>
            <form action={enviarAvisoRevision}>
              <div className="cf-modal-body">
                <p className="cf-hint" style={{ margin: 0 }}>Para clientes cuyos pagos vienen fallando hace meses. Sale con la plantilla “Revisión de pagos”, copia a Contabilidad, y queda en seguimiento aquí.</p>
                <div className="cf-f-row">
                  <div className="cf-f"><label>Nombre del cliente</label><input type="text" name="nombre" placeholder="Jaqueline Firvida" /></div>
                  <div className="cf-f"><label>Correo</label><input type="email" name="email" placeholder="correo@cliente.com" required /></div>
                </div>
                <div className="cf-f-row">
                  <div className="cf-f"><label>Marca</label>
                    <select name="marca" defaultValue="trd"><option value="trd">TRD Agency</option><option value="leadtion">Leadtion</option></select>
                  </div>
                  <div className="cf-f"><label>Pagos con error desde</label><input type="text" name="desdeMes" placeholder="octubre" /></div>
                </div>
                <div className="cf-f-row">
                  <div className="cf-f"><label>Servicio (como en Facturación)</label><input type="text" name="concepto" placeholder="Plan Marketing Ads + IA + CRM" /></div>
                  <div className="cf-f"><label>Monto pendiente (USD)</label><input type="number" name="monto" step="0.01" placeholder="174" /></div>
                </div>
                <div className="cf-f"><label>Enlace de pago de Stripe (opcional)</label><input type="text" name="hostedUrl" placeholder="https://invoice.stripe.com/…" /></div>
                <input type="hidden" name="clienteId" value="" />
              </div>
              <div className="cf-modal-foot"><button type="submit" className="cf-btn cf-btn-primary">Enviar aviso</button></div>
            </form>
          </ModalBoton>
          <Link href="/trd/clientes/cobros/plantillas" className="cf-btn cf-btn-ghost" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <IconoCorreo size={16} /> Plantillas de correo
          </Link>
          <ModalBoton titulo="Ajustes de avisos" boton={<IconoAjustes />} className="icon-btn" ariaLabel="Ajustes de avisos">
            <form action={guardarConfigDunning}>
              <div className="cf-modal-body">
                <label className="cf-toggle">
                  <span><b>Envío de avisos habilitado</b><small>Ningún correo sale solo: cada uno se aprueba en la tabla.</small></span>
                  <input type="checkbox" name="activo" value="1" defaultChecked={config.activo} />
                </label>
                <div className="cf-f-row">
                  <div className="cf-f"><label>Máximo de correos por cobro</label><input type="number" name="maxRecordatorios" min={1} max={10} defaultValue={config.maxRecordatorios} /></div>
                  <div className="cf-f"><label>WhatsApp desde el aviso N°</label><input type="number" name="whatsappDesdeIntento" min={1} max={10} defaultValue={config.whatsappDesdeIntento} /></div>
                </div>
              </div>
              <div className="cf-modal-foot"><button type="submit" className="cf-btn cf-btn-primary">Guardar ajustes</button></div>
            </form>
          </ModalBoton>
        </div>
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
            {activos.map((c) => <FilaActiva key={c.id} c={c} clientes={clientes} plantillas={plantillas} />)}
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
                    <td><MarcaBadge marca={c.marca} clienteId={c.clienteId} /></td>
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

    </main>
  );
}
