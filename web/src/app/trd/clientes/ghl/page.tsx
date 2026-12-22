import Link from "next/link";
import { soloAdmin } from "@/lib/sesion";
import { diagnosticoGhl } from "@/lib/ghl";

export const metadata = { title: "Diagnóstico GHL" };
export const dynamic = "force-dynamic";

export default async function Page() {
  await soloAdmin();
  const d = await diagnosticoGhl();

  return (
    <div className="cf-wrap" style={{ maxWidth: 900 }}>
      <div className="cf-sec-head">
        <h2>Diagnóstico de conexión con Go High Level</h2>
      </div>
      <p className="cf-nota" style={{ marginTop: 0 }}>
        Esta pantalla solo prueba qué devuelve la API de GHL con el token cargado en Vercel. No modifica nada.
        Con el resultado de abajo diseñamos la reconciliación real (conteo de cuentas con WhatsApp, etc.).
      </p>

      {!d.configurado ? (
        <div className="conc-warn" style={{ padding: 16, borderRadius: 8 }}>
          ⚠ No se encontró <code>GHL_API_TOKEN</code> en el entorno. Verifica que la variable esté cargada en Vercel
          (Production) y que el despliegue sea posterior a cargarla.
        </div>
      ) : (
        <>
          <p className="cf-nota">
            Token detectado ✓ · Company ID: {d.companyId ? <code>{d.companyId}</code> : <span className="cf-muted-num">no configurado (GHL_COMPANY_ID)</span>}
          </p>

          <div className="cf-table-wrap">
            <table className="cf-table" style={{ minWidth: 0 }}>
              <thead>
                <tr><th>Intento</th><th>Status</th><th>Resultado</th></tr>
              </thead>
              <tbody>
                {d.intentos.map((it, i) => (
                  <tr key={i} className={it.ok ? "" : "conc-warn"}>
                    <td className="nom">{it.nombre}</td>
                    <td>{it.status || "—"} {it.ok ? "✓" : "✗"}</td>
                    <td style={{ fontFamily: "var(--mono, monospace)", fontSize: 12, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{it.resumen}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {d.detalle && (
            <div className="cf-nota" style={{ marginTop: 16, padding: 12, border: "1px solid var(--border)", borderRadius: 8 }}>
              <b>Sondeo de detalle · {d.detalle.nombre}</b> (status {d.detalle.status} {d.detalle.ok ? "✓" : "✗"})
              <div style={{ marginTop: 6, fontSize: 12 }}><b>Campos del objeto location:</b> <span style={{ fontFamily: "var(--mono, monospace)" }}>{d.detalle.claves.join(", ") || "—"}</span></div>
              <div style={{ marginTop: 6, fontSize: 12 }}><b>Pistas WhatsApp/phone/integration:</b> <span style={{ fontFamily: "var(--mono, monospace)" }}>{d.detalle.pistasWhatsapp}</span></div>
            </div>
          )}

          {d.wallet && d.wallet.length > 0 && (
            <>
              <div className="cf-sec-head" style={{ marginTop: 20 }}>
                <h2>Sonda Wallet v3 <span className="count">scope wallet.readonly</span></h2>
              </div>
              <p className="cf-nota" style={{ marginTop: 0 }}>
                Aquí vive el <b>ledger real de cobros de GHL</b> (débitos de WhatsApp, SMS, teléfono, por subcuenta).
                Si el status es <code>401/403</code>, el endpoint existe pero al token le falta el scope <code>wallet.readonly</code>
                — se agrega en GHL al editar el Private Integration Token.
              </p>
              <div className="cf-table-wrap">
                <table className="cf-table" style={{ minWidth: 0 }}>
                  <thead>
                    <tr><th>Sonda</th><th>Status</th><th>Resultado</th></tr>
                  </thead>
                  <tbody>
                    {d.wallet.map((w, i) => (
                      <tr key={i} className={w.ok ? "" : "conc-warn"}>
                        <td className="nom">{w.nombre}<br /><span style={{ fontFamily: "var(--mono, monospace)", fontSize: 11 }}>{w.metodo} {w.path}</span></td>
                        <td>{w.status || "—"} {w.ok ? "✓" : "✗"}</td>
                        <td style={{ fontFamily: "var(--mono, monospace)", fontSize: 12, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{w.resumen}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {d.locations && d.locations.length > 0 && (
            <>
              <div className="cf-sec-head" style={{ marginTop: 20 }}>
                <h2>Subcuentas encontradas <span className="count">{d.locations.length}</span></h2>
              </div>
              <div className="cf-table-wrap">
                <table className="cf-table" style={{ minWidth: 0 }}>
                  <thead><tr><th>Nombre</th><th>ID</th></tr></thead>
                  <tbody>
                    {d.locations.map((l) => (
                      <tr key={l.id}>
                        <td className="nom">{l.name || <span className="cf-muted-num">sin nombre</span>}</td>
                        <td style={{ fontFamily: "var(--mono, monospace)", fontSize: 12 }}>{l.id}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}

      <p className="cf-nota" style={{ marginTop: 20 }}>
        <Link href="/trd/clientes/conciliacion" className="link-ver">← Volver a Conciliación</Link>
      </p>
    </div>
  );
}
