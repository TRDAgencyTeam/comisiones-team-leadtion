import Link from "next/link";
import { soloAdmin } from "@/lib/sesion";
import { listarDominios, renovacionesPendientes, PROVEEDOR_LABEL, type DominioRow, type Proveedor } from "@/lib/dominios";
import { InfoTip } from "@/components/InfoTip";
import { importarDatosIniciales, eliminarDominio } from "./acciones";
import { AccionesRenovacion } from "./AccionesRenovacion";

export const metadata = { title: "Dominios y hosting" };
export const dynamic = "force-dynamic";

const fechaLarga = (iso: string) => new Date(iso + "T00:00:00").toLocaleDateString("es-CO", { day: "2-digit", month: "short", year: "numeric" });

function Cobrable({ v }: { v: boolean | null }) {
  if (v === true) return <span className="conc-badge ok">Se cobra</span>;
  if (v === false) return <span className="conc-badge">Agencia (lo paga TRD)</span>;
  return <span className="conc-badge warn">Por revisar</span>;
}

function FilaDominio({ d }: { d: DominioRow }) {
  return (
    <tr className={d.estado === "caducado" ? "conc-warn" : ""}>
      <td className="nom">{d.dominio}<small>{d.cuenta ?? "—"}</small></td>
      <td>{d.tipo === "hosting" ? "Hosting" : "Dominio"}{d.plan ? <small className="cf-muted-num"> · {d.plan}</small> : null}</td>
      <td>{d.fechaRenovacion ? fechaLarga(d.fechaRenovacion) : <span className="cf-muted-num">—</span>}{d.autorenovacion ? <small className="cf-muted-num"> · auto</small> : null}</td>
      <td>{d.estado === "activo" ? "Activo" : d.estado === "caducado" ? <b style={{ color: "var(--bad,#dc2626)" }}>Caducado</b> : "Pausado"}</td>
      <td><Cobrable v={d.cobrable} /></td>
      <td><AccionesRenovacion id={d.id} estado={d.renovacionEstado} /></td>
      <td className="srv">{d.clienteNombre ?? "—"}</td>
      <td className="srv">{d.nota ?? "—"}</td>
      <td className="r" style={{ whiteSpace: "nowrap" }}>
        <form action={eliminarDominio} style={{ display: "inline" }}>
          <input type="hidden" name="id" value={d.id} />
          <button type="submit" className="cf-btn cf-btn-ghost" style={{ fontSize: 11, padding: "2px 8px" }}>Borrar</button>
        </form>
      </td>
    </tr>
  );
}

export default async function DominiosPage() {
  await soloAdmin();
  const [dominios, pendientes] = await Promise.all([listarDominios(), renovacionesPendientes(30)]);

  // Agrupa por proveedor → cuenta.
  const porProveedor = new Map<Proveedor, Map<string, DominioRow[]>>();
  for (const d of dominios) {
    const cta = d.cuenta ?? "—";
    if (!porProveedor.has(d.proveedor)) porProveedor.set(d.proveedor, new Map());
    const m = porProveedor.get(d.proveedor)!;
    if (!m.has(cta)) m.set(cta, []);
    m.get(cta)!.push(d);
  }
  const ordenProv: Proveedor[] = ["siteground", "hostinger", "lovable"];

  const porCobrar = pendientes.filter((p) => p.cobrable !== false);
  const total = dominios.length;

  return (
    <main className="cf cfb">
      <div className="cf-top">
        <div>
          <div className="cf-eyebrow">Módulo madre · TRD</div>
          <h1 className="cf-title">Dominios y hosting
            <InfoTip titulo="Dominios y hosting">Registro de dominios y hosting por proveedor y cuenta (en qué correo está cada uno). La campanita avisa cuando algo está por renovar en el mes para que decidas si lo cobras al cliente o lo asume TRD. No factura solo.</InfoTip>
          </h1>
        </div>
        <Link href="/trd/dominios/nuevo" className="cf-btn">+ Agregar</Link>
      </div>

      {total === 0 ? (
        <section className="cf-card" style={{ padding: 20, textAlign: "center" }}>
          <p style={{ marginBottom: 12 }}>Aún no hay dominios registrados.</p>
          <form action={importarDatosIniciales}>
            <button type="submit" className="cf-btn">Importar datos iniciales (SiteGround · Hostinger · Lovable)</button>
          </form>
          <p className="cf-nota" style={{ marginTop: 10 }}>Carga los dominios y hosting leídos de tus cuentas. Luego revisa cada uno (a quién se cobra, cliente, fechas).</p>
        </section>
      ) : (
        <>
          <div className="cf-iva-strip cfb-strip" style={{ gridTemplateColumns: "repeat(4, 1fr)" }}>
            <div><span>Registros</span><b>{total}</b></div>
            <div className={pendientes.length ? "hl" : ""}><span>Renuevan ≤30 días / vencidos</span><b>{pendientes.length}</b></div>
            <div className={porCobrar.length ? "hl" : ""}><span>De esos, posibles de cobrar</span><b>{porCobrar.length}</b></div>
            <div><span>Caducados</span><b>{dominios.filter((d) => d.estado === "caducado").length}</b></div>
          </div>

          {pendientes.length > 0 && (
            <section className="cf-card" style={{ padding: 14, marginTop: 4 }}>
              <h2 style={{ fontSize: 15, marginBottom: 8 }}>Por renovar este mes / vencidos</h2>
              <div className="cf-table-wrap">
                <table className="cf-table" style={{ fontSize: 13 }}>
                  <thead><tr><th>Dominio</th><th>Proveedor · cuenta</th><th>Renueva</th><th>¿Cobrar?</th><th>Gestión</th></tr></thead>
                  <tbody>
                    {pendientes.map((p) => (
                      <tr key={p.id} className={p.dias < 0 ? "conc-warn" : ""}>
                        <td className="nom">{p.dominio}</td>
                        <td className="srv">{PROVEEDOR_LABEL[p.proveedor]} · {p.cuenta ?? "—"}</td>
                        <td>{fechaLarga(p.fecha)} <small className="cf-muted-num">({p.dias < 0 ? `venció hace ${Math.abs(p.dias)}d` : `en ${p.dias}d`})</small></td>
                        <td><Cobrable v={p.cobrable} /></td>
                        <td><AccionesRenovacion id={p.id} estado={p.renovacionEstado} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {ordenProv.filter((p) => porProveedor.has(p)).map((prov) => (
            <div key={prov}>
              <div className="cf-sec-head"><h2>{PROVEEDOR_LABEL[prov]} <span className="count">{[...porProveedor.get(prov)!.values()].reduce((s, a) => s + a.length, 0)}</span></h2></div>
              {[...porProveedor.get(prov)!.entries()].map(([cta, filas]) => (
                <div key={cta} style={{ marginBottom: 10 }}>
                  <p style={{ fontSize: 12, color: "var(--muted)", margin: "6px 0 2px", fontWeight: 600 }}>Cuenta: {cta} <span className="cf-muted-num">({filas.length})</span></p>
                  <div className="cf-table-wrap">
                    <table className="cf-table">
                      <thead>
                        <tr><th>Dominio</th><th>Tipo · plan</th><th>Renueva</th><th>Estado</th><th>¿Cobrar?</th><th>Renovación</th><th>Cliente</th><th>Nota</th><th></th></tr>
                      </thead>
                      <tbody>{filas.map((d) => <FilaDominio key={d.id} d={d} />)}</tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          ))}

          <p className="cf-nota">
            <b>¿Cobrar?</b> indica si el dominio/hosting se le factura al cliente o lo asume TRD (agencia). La campanita avisa cuando algo renueva en ≤30 días o ya venció; tú decides si lo agregas a Facturación. SiteGround muestra la fecha de creación del sitio (no la de renovación): complétala en cada registro con la de facturación de SiteGround.
          </p>
        </>
      )}
    </main>
  );
}
