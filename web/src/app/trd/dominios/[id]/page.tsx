import Link from "next/link";
import { notFound } from "next/navigation";
import { soloAdmin } from "@/lib/sesion";
import { obtenerDominio } from "@/lib/dominios";
import { FormDominio } from "../FormDominio";

export const metadata = { title: "Editar dominio" };
export const dynamic = "force-dynamic";

export default async function EditarDominioPage({ params }: { params: Promise<{ id: string }> }) {
  await soloAdmin();
  const { id } = await params;
  const d = await obtenerDominio(Number(id));
  if (!d) notFound();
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
    </main>
  );
}
