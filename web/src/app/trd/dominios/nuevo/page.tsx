import Link from "next/link";
import { soloAdmin } from "@/lib/sesion";
import { FormDominio } from "../FormDominio";

export const metadata = { title: "Nuevo dominio" };
export const dynamic = "force-dynamic";

export default async function NuevoDominioPage() {
  await soloAdmin();
  return (
    <main className="cf cfb">
      <div className="cf-top">
        <div>
          <div className="cf-eyebrow">Módulo madre · TRD · Dominios</div>
          <h1 className="cf-title">Nuevo dominio / hosting</h1>
        </div>
        <Link href="/trd/dominios" className="cf-btn cf-btn-ghost">← Volver</Link>
      </div>
      <FormDominio />
    </main>
  );
}
