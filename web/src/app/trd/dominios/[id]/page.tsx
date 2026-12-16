import Link from "next/link";
import { notFound } from "next/navigation";
import { soloAdmin } from "@/lib/sesion";
import { obtenerDominio, historialRenovaciones, RENOVACION_LABEL } from "@/lib/dominios";
import { FormDominio } from "../FormDominio";

export const metadata = { title: "Editar dominio" };
export const dynamic = "force-dynamic";

const fechaLarga = (iso: string) => new Date(iso + "T00:00:00").toLocaleDateString("es-CO", { day: "2-digit", month: "short", year: "numeric" });
const money = (v: number | null, m: string) => v == null ? "—" : new Intl.NumberFormat("es-CO", { style: "currency", currency: m === "COP" ? "COP" : "USD", maximumFractionDigits: m === "COP" ? 0 : 2 }).format(v);

export default async function EditarDominioPage({ params }: { params: Promise<{ id: string }> }) {
  await soloAdmin();
  const { id } = await params;
  const dominioId = Number(id);
  const [d, hist] = await Promise.all([obtenerDominio(dominioId), historialRenovaciones(dominioId)]);
  if (!d) notFound();
  const totalRenov = hist.filter((h) => h.valor != null).reduce((s, h) => s + (h.valor ?? 0), 0);
  return (
    <main className="cf cfb">
      <div className="cf-top">
        <div>
          <div className="cf-eyebrow">Módulo madre · TRD · Dominios</div>
          <h1 className="cf-title">Editar · {d.dominio}</h1>
        </div>
        <Link href="/trd/dominios" className="cf-btn cf-btn-ghost">← Volver</Link>
      </div>
      <FormDominio d={d} />

      <section className="cf-card" style={{ padding: 16, marginTop: 16 }}>
        <h2 style={{ fontSize: 15, marginBottom: 8 }}>Historial de renovaciones</h2>
        {hist.length === 0 ? (
          <p className="cf-nota" style={{ margin: 0 }}>Aún no hay renovaciones registradas. Márcalas desde el chip de renovación (Renovó / Pagó agencia / No renovó).</p>
        ) : (
          <div className="cf-table-wrap">
            <table className="cf-table" style={{ fontSize: 13 }}>
              <thead><tr><th>Fecha</th><th>Resultado</th><th>¿Se cobró?</th><th className="r">Valor</th></tr></thead>
              <tbody>
                {hist.map((h) => (
                  <tr key={h.id}>
                    <td>{fechaLarga(h.fecha)}</td>
                    <td>{RENOVACION_LABEL[h.resultado] ?? h.resultado}</td>
                    <td>{h.cobrable === true ? "Sí (cliente)" : h.cobrable === false ? "No (TRD)" : "—"}</td>
                    <td className="r">{money(h.valor, h.moneda)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={3} style={{ fontWeight: 600 }}>Total renovado</td><td className="r" style={{ fontWeight: 600 }}>{money(totalRenov, hist[0]?.moneda ?? "USD")}</td></tr></tfoot>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
