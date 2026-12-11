import Link from "next/link";
import { dashboardAfiliados } from "@/lib/afiliados";
import { deshacerPagoAfiliado } from "../acciones";
import type { FilaComision } from "@/lib/afiliados-engine";

export const dynamic = "force-dynamic";

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const MESES = ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"];
const mesLargo = (mesISO: string) => { const [y, m] = mesISO.split("-").map(Number); return `${MESES[(m ?? 1) - 1]} ${y}`; };

/** Devuelve n meses desde un desfase respecto al mes actual (offset 0 = actual). */
function tresMeses(now: Date, offsetInicial: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < 3; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() + offsetInicial + i, 1);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

export default async function ComisionesAfiliadosPage({ searchParams }: { searchParams: Promise<{ b?: string; periodo?: string }> }) {
  const sp = await searchParams;
  // b = desfase de bloques de 3 meses respecto al actual (0 = en curso, -1 = trimestre
  // anterior, -2 = el de antes, +1 = siguiente…). Compatibilidad: ?periodo=anterior => b=-1.
  let b = Number.parseInt(sp.b ?? "", 10);
  if (!Number.isFinite(b)) b = sp.periodo === "anterior" ? -1 : 0;
  b = Math.max(-16, Math.min(8, b)); // tope de seguridad (±años)

  let filas: FilaComision[] | null = null;
  let error: string | null = null;
  try {
    ({ filas } = await dashboardAfiliados());
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  const now = new Date();
  const mesAhora = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  // Bloque de 3 meses desde el desfase. El bloque en curso va ascendente (mes actual
  // primero); los pasados, descendente (el más nuevo arriba).
  const base3 = tresMeses(now, 3 * b);
  const meses = b < 0 ? [...base3].reverse() : base3;
  const rango = `${mesLargo(base3[0]!)} – ${mesLargo(base3[2]!)}`;
  const etiqueta = b === 0 ? "Trimestre en curso" : b === -1 ? "Trimestre anterior" : rango;

  return (
    <main className="wrap">
      <header className="page">
        <h1>Comisiones de afiliados</h1>
        <p>Las comisiones se pagan por mes. Usa las flechas para revisar cualquier trimestre.</p>
      </header>

      <div className="per-toggle">
        <Link href="/afiliados/comisiones?b=0" className={b === 0 ? "on" : ""}>Trimestre en curso</Link>
        <Link href="/afiliados/comisiones?b=-1" className={b === -1 ? "on" : ""}>Trimestre anterior</Link>
      </div>

      <div className="per-nav" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, margin: "10px 0" }}>
        <Link href={`/afiliados/comisiones?b=${b - 1}`} className="btn-pagar" style={{ textDecoration: "none" }}>◀ Más antiguo</Link>
        <span className="who" style={{ fontWeight: 600 }}>{etiqueta}{b !== 0 && b !== -1 ? "" : ` · ${rango}`}</span>
        <Link href={`/afiliados/comisiones?b=${b + 1}`} className="btn-pagar" style={{ textDecoration: "none", visibility: b >= 8 ? "hidden" : "visible" }}>Más reciente ▶</Link>
      </div>

      {error && <div className="card"><strong>No se pudo cargar.</strong><p className="empty">{error}</p></div>}

      {filas && meses.map((mes) => {
        const delMes = filas!.filter((f) => f.mes === mes)
          .sort((a, b) => Number(a.pagado) - Number(b.pagado) || a.afiliadoNombre.localeCompare(b.afiliadoNombre));
        const pend = delMes.filter((f) => !f.pagado).reduce((s, f) => s + f.monto, 0);
        const pag = delMes.filter((f) => f.pagado).reduce((s, f) => s + f.monto, 0);
        return (
          <section className="card" key={mes}>
            <div className="card-head">
              <span className="who">
                {mesLargo(mes)} {mes === mesAhora && <span className="badge-mes">mes actual</span>}
              </span>
              <div className="totales">
                <span className="t-pendiente">Pendiente <b>{usd(Math.round(pend * 100) / 100)}</b></span>
                <span className="t-pagado">Pagado <b>{usd(Math.round(pag * 100) / 100)}</b></span>
              </div>
            </div>
            {delMes.length === 0 ? (
              <p className="empty">Sin comisiones este mes.</p>
            ) : (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr><th>Cliente</th><th>Afiliado</th><th>Concepto</th><th className="num">Monto</th><th>Estado</th><th></th></tr>
                  </thead>
                  <tbody>
                    {delMes.map((f) => (
                      <tr key={f.clienteRef + f.mesIdx}>
                        <td>{f.clienteNombre}</td>
                        <td>
                          {f.afiliadoNombre}{" "}
                          <span className={f.tipo === "agencia" ? "tag-agencia" : "tag-partner"}>
                            {f.tipo === "agencia" ? "Agencia" : "Partner"}
                          </span>
                        </td>
                        <td className="td-concepto">{f.concepto}</td>
                        <td className="num">{usd(f.monto)}</td>
                        <td>{f.pagado ? <span className="estado-pagado">✓ Pagado</span> : <span className="estado-pendiente">Pendiente</span>}</td>
                        <td className="num">
                          {f.pagado ? (
                            <form action={deshacerPagoAfiliado}>
                              <input type="hidden" name="clienteRef" value={f.clienteRef} />
                              <input type="hidden" name="mesNum" value={f.mesIdx} />
                              <button type="submit" className="btn-deshacer">deshacer</button>
                            </form>
                          ) : (
                            <Link href={`/afiliados/comisiones/pagar?c=${f.clienteRef}&m=${f.mesIdx}`} className="btn-pagar">
                              Pagar
                            </Link>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        );
      })}
    </main>
  );
}
