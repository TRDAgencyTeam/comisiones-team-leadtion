import Link from "next/link";
import { soloAdmin } from "@/lib/sesion";
import { cargarPlantillas } from "@/lib/plantillas-db";
import { BASE_URL, REPLY_TO } from "@/lib/email";
import { EditorPlantillas } from "@/components/EditorPlantillas";
import { InfoTip } from "@/components/InfoTip";

export const metadata = { title: "Plantillas de correo" };
export const dynamic = "force-dynamic";

export default async function PlantillasCorreoPage() {
  await soloAdmin();
  const guardadas = await cargarPlantillas();
  return (
    <main className="cf pc">
      <div className="cf-top">
        <div>
          <Link href="/trd/clientes/cobros" className="pc-volver">← Cobros fallidos</Link>
          <h1 className="cf-title">Plantillas de correo
            <InfoTip titulo="Plantillas de correo">Aquí editas el texto de cada correo de cobro, por marca. Lo que guardes es lo que se envía desde ese momento. Solo se cambia el texto: el diseño, el logo y el botón de pago son fijos.</InfoTip>
          </h1>
        </div>
      </div>
      <EditorPlantillas guardadas={guardadas} baseUrl={BASE_URL} correoContacto={REPLY_TO} />
    </main>
  );
}
