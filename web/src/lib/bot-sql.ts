import "server-only";
import { consulta, transaccion } from "@/lib/db";

/**
 * Acceso de SOLO LECTURA a la base de datos para el bot de Telegram. Deja que el
 * cerebro (Claude) responda CUALQUIER pregunta sobre los datos componiendo un
 * SELECT, como si entrara a la plataforma a buscar — no una lista fija de consultas.
 *
 * Candados de seguridad (defensa en profundidad):
 *  1. Solo se permite SELECT / WITH; se rechazan DDL/DML y funciones peligrosas.
 *  2. Una sola instrucción (sin `;` interno) → no hay inyección de segundo statement.
 *  3. Se ejecuta en una transacción READ ONLY: Postgres rechaza cualquier escritura
 *     a nivel de motor aunque algo se cuele por el filtro de texto.
 *  4. statement_timeout corto: nada de consultas eternas.
 *  5. LIMIT forzado: no vuelca tablas enteras al modelo.
 *
 * El input viene de Mauro (chat en lista blanca); aun así, lo peor que podría pasar
 * es LEER datos que él ya puede ver en la plataforma.
 */

const PROHIBIDO = /\b(insert|update|delete|drop|alter|truncate|create|grant|revoke|comment|copy|merge|call|do|vacuum|reindex|lock|pg_read_file|pg_ls_dir|pg_sleep|lo_import|lo_export|dblink|set_config|pg_terminate|pg_cancel)\b/i;

export interface ResultadoSQL { texto: string; filas: number; error?: boolean }

/** Ejecuta un SELECT de solo lectura y devuelve las filas como JSON compacto. */
export async function consultarSQL(sqlRaw: string): Promise<ResultadoSQL> {
  const sql = (sqlRaw || "").trim().replace(/;\s*$/, "");
  if (!sql) return { texto: "Consulta vacía.", filas: 0, error: true };
  if (!/^(select|with)\b/i.test(sql)) {
    return { texto: "Solo puedo ejecutar consultas de lectura (SELECT / WITH).", filas: 0, error: true };
  }
  if (sql.includes(";")) {
    return { texto: "Consulta inválida: debe ser UNA sola instrucción (sin ';').", filas: 0, error: true };
  }
  if (PROHIBIDO.test(sql)) {
    return { texto: "Operación no permitida: el asistente es de SOLO LECTURA.", filas: 0, error: true };
  }
  const conLimite = /\blimit\s+\d+\b/i.test(sql) ? sql : `${sql} limit 50`;

  try {
    const filas = await transaccion(async (q) => {
      await q("set transaction read only");
      await q("set local statement_timeout = '6s'");
      return q(conLimite);
    });
    if (!filas.length) return { texto: "La consulta no devolvió resultados.", filas: 0 };
    // JSON compacto, recortado para no inflar el contexto del modelo.
    let json = JSON.stringify(filas);
    if (json.length > 4000) json = json.slice(0, 4000) + " …(recortado)";
    return { texto: json, filas: filas.length };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { texto: `Error en la consulta: ${msg.slice(0, 180)}`, filas: 0, error: true };
  }
}

/** Resumen del esquema (tabla → columnas) del schema public, cacheado por proceso. */
let _esquema: string | null = null;
export async function esquemaResumen(): Promise<string> {
  if (_esquema) return _esquema;
  const rows = await consulta(
    `select table_name, column_name
       from information_schema.columns
      where table_schema = 'public'
      order by table_name, ordinal_position`,
  );
  const map = new Map<string, string[]>();
  for (const r of rows) {
    const t = String((r as Record<string, unknown>).table_name);
    const c = String((r as Record<string, unknown>).column_name);
    if (!map.has(t)) map.set(t, []);
    map.get(t)!.push(c);
  }
  _esquema = [...map].map(([t, cols]) => `${t}(${cols.join(", ")})`).join("\n");
  return _esquema;
}
