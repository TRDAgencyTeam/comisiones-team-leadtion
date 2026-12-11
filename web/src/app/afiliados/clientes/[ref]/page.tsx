import Link from "next/link";
import { notFound } from "next/navigation";
import { cargarResumen, historialComisionesCliente, SRV_LABELS } from "@/lib/afiliados";

export const dynamic = "force-dynamic";

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const MESES_C = ["ene","feb","mar","abr","may","jun","jul","ago","sep","oct","nov","dic"];
const mesCorto = (mesISO: string) => { const [y, m] = mesISO.split("-").map(Number); return `${MESES_C[(m ?? 1) - 1]} ${y}`; };

export default async function FichaClienteReferido({ params }: { params: Promise<{ ref: string }> }) {
  const { ref } = await params;
  const { clientes } = await cargarResumen();
  const c = clientes.find((x) => x.ref === ref);
  if (!c) notFound();

  const g = await historialComisionesCliente(ref);

  return (
    <main className="wrap">
      <p className="volver"><Link href="/afiliados/clientes">← Clientes referidos</Link></p>

      <section className="card perfil-header">
        <span className="perfil-avatar grande">{c.nombre.charAt(0)}</span>
        <div className="perfil-header-info">
          <h1>{c.nombre}</h1>
          <p>
            Traído por{" "}
            {c.afiliadoRef
              ? <Link href={`/afiliados/afiliados/${c.afiliadoRef}`} className="link-cliente"><b>{c.afiliadoNombre}</b></Link>
              : <b>{c.afiliadoNombre}</b>}{" "}
            <span className={c.afiliadoTipo === "agencia" ? "tag-agencia" : "tag-partner"}>
              {c.afiliadoTipo === "agencia" ? "Agencia" : "Partner"}
            </span>
            {c.fechaInicio ? ` · Inicio ${c.fechaInicio}` : ""}
            {c.email ? ` · ${c.email}` : ""}
          </p>
        </div>
        <div className="perfil-stats">
          <div><span className="ps-num">{c.precioLicencia ? usd(c.precioLicencia) : "—"}</span><span className="ps-lbl">Licencia</span></div>
          <div><span className="ps-num">{g ? usd(g.totalDevengado) : "—"}</span><span className="ps-lbl">Devengado</span></div>
          <div><span className="ps-num ms-ok">{g ? usd(g.totalPagado) : usd(c.totalPagado)}</span><span className="ps-lbl">Comisión pagada</span></div>
        </div>
      </section>

      {c.servicios.length > 0 && (
        <section className="card">
          <div className="card-head"><span className="who">Servicios</span></div>
          <div className="cliente-srv">
            {c.servicios.map((s, i) => (
              <span key={i} className="hito-chip" style={{ marginRight: 4 }}>{SRV_LABELS[s.tipo] ?? s.tipo}{s.precio ? ` ${usd(s.precio)}` : ""}</span>
            ))}
          </div>
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <span className="who">Comisiones que ha generado esta cliente</span>
          {g && (
            <div className="totales">
              <span className="t-pendiente">Pendiente <b>{usd(Math.round((g.totalDevengado - g.totalPagado) * 100) / 100)}</b></span>
              <span className="t-pagado">Pagado <b>{usd(g.totalPagado)}</b></span>
            </div>
          )}
        </div>
        {!g ? (
          <p className="empty">Esta cliente aún no genera comisiones (sin afiliado o sin fecha de inicio).</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr><th>Mes</th><th>Afiliado</th><th>Concepto</th><th className="num">Monto</th><th>Estado</th></tr>
              </thead>
              <tbody>
                {g.filas.map((f) => (
                  <tr key={f.mesIdx}>
                    <td>{mesCorto(f.mes)}</td>
                    <td>{f.afiliadoNombre}</td>
                    <td className="td-concepto">{f.concepto}</td>
                    <td className="num">{usd(f.monto)}</td>
                    <td>
                      {f.pagado
                        ? <span className="estado-pagado">✓ Pagado{f.fechaPago ? ` · ${f.fechaPago}` : ""}{f.montoPagado != null && Math.abs(f.montoPagado - f.monto) >= 0.01 ? ` (${usd(f.montoPagado)})` : ""}</span>
                        : <span className="estado-pendiente">Pendiente</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
