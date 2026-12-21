import "server-only";
import { consulta } from "@/lib/db";

/**
 * Avisos del sistema persistidos (a diferencia de las alertas en vivo de la campanita,
 * que se derivan en cada carga). Se usan para eventos que ocurrieron en el pasado y no
 * se pueden recomputar: p. ej. la conciliación automática de Stripe marcó un pago que
 * el webhook no alcanzó. Los avisos caducan solos (la campanita muestra los recientes),
 * así que no hace falta un botón de "descartar".
 */

let tablaLista = false;
async function asegurarTabla(): Promise<void> {
  if (tablaLista) return;
  await consulta(
    `create table if not exists public.aviso_sistema (
       id bigserial primary key,
       tipo text not null,
       titulo text not null,
       detalle text not null default '',
       href text not null default '/trd',
       nivel text not null default 'alerta',
       creado_en timestamptz not null default now()
     )`,
  );
  tablaLista = true;
}

/** Crea un aviso de conciliación de Stripe (visible en la campanita unos días). */
export async function crearAvisoConciliacion(
  titulo: string,
  detalle: string,
  href = "/trd/clientes/facturacion",
): Promise<void> {
  await asegurarTabla();
  await consulta(
    `insert into public.aviso_sistema (tipo, titulo, detalle, href, nivel)
     values ('conciliacion', $1, $2, $3, 'alerta')`,
    [titulo, detalle, href],
  );
}

export interface AvisoSistema {
  id: number;
  tipo: string;
  titulo: string;
  detalle: string;
  href: string;
  nivel: "alerta" | "urgente";
}

/** Avisos recientes (por defecto, de los últimos `dias` días). Caducan solos. */
export async function avisosRecientes(dias = 7): Promise<AvisoSistema[]> {
  await asegurarTabla();
  const r = await consulta(
    `select id, tipo, titulo, detalle, href, nivel
       from public.aviso_sistema
      where creado_en >= now() - ($1 || ' days')::interval
      order by creado_en desc
      limit 50`,
    [String(dias)],
  );
  return (r as Record<string, unknown>[]).map((x) => ({
    id: Number(x.id),
    tipo: String(x.tipo),
    titulo: String(x.titulo),
    detalle: String(x.detalle ?? ""),
    href: String(x.href ?? "/trd"),
    nivel: x.nivel === "urgente" ? "urgente" : "alerta",
  }));
}
