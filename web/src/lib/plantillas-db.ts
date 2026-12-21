import "server-only";
import { consulta } from "@/lib/db";
import { DEFAULTS, clavePlantilla, type MarcaCobro, type TextosPlantilla, type TipoPlantilla } from "@/lib/plantillas-correo";

/**
 * Textos editados de las plantillas de cobro (tabla public.plantilla_correo). Lo que no
 * esté guardado (o quede vacío) cae al texto por defecto de lib/plantillas-correo.
 */

export interface PlantillaGuardada { textos: TextosPlantilla; personalizada: boolean; actualizadoEn: string | null }

const CAMPOS_DB = ["asunto", "encabezado", "mensaje", "boton", "pie", "firma"] as const;

function mezclar(clave: string, fila: Record<string, unknown> | undefined): PlantillaGuardada {
  const def = DEFAULTS[clave]!;
  if (!fila) return { textos: { ...def }, personalizada: false, actualizadoEn: null };
  const textos = { ...def };
  for (const c of CAMPOS_DB) {
    const v = String(fila[c] ?? "").trim();
    if (v) textos[c] = v;
  }
  const f = fila.actualizado_en;
  return { textos, personalizada: true, actualizadoEn: f ? new Date(String(f)).toISOString() : null };
}

/** Todas las plantillas (clave → textos efectivos). */
export async function cargarPlantillas(): Promise<Record<string, PlantillaGuardada>> {
  let filas: Record<string, unknown>[] = [];
  try {
    filas = (await consulta(`select * from public.plantilla_correo`)) as Record<string, unknown>[];
  } catch {
    // tabla aún no creada: se usan los textos por defecto
  }
  const porClave = new Map(filas.map((f) => [String(f.clave), f]));
  return Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, mezclar(k, porClave.get(k))]));
}

/** Textos efectivos de una plantilla concreta. */
export async function textosPlantilla(tipo: TipoPlantilla, marca: MarcaCobro): Promise<TextosPlantilla> {
  const clave = clavePlantilla(tipo, marca);
  try {
    const r = await consulta(`select * from public.plantilla_correo where clave = $1`, [clave]);
    return mezclar(clave, r[0] as Record<string, unknown> | undefined).textos;
  } catch {
    return { ...DEFAULTS[clave]! };
  }
}
