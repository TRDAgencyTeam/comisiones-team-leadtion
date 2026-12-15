import "server-only";
import { consulta } from "@/lib/db";
import { hoyISO } from "@/lib/fecha";

/**
 * Emite automáticamente las facturas PROGRAMADAS cuya fecha programada (fecha_factura)
 * ya llegó: pasan a "facturado", conservando esa fecha como fecha de factura. No toca
 * pago ni egresos (el egreso de tercerización ya quedó creado al programarla, idéntico
 * para programado/facturado). Idempotente: solo afecta filas que cumplen la condición.
 *
 * Se llama desde el cron diario (8am COL) y al abrir Facturación, para que el cambio se
 * vea al instante sin esperar al cron. Devuelve cuántas se emitieron.
 */
export async function emitirProgramadasVencidas(): Promise<number> {
  const hoy = hoyISO();
  const rows = await consulta(
    `update public.factura_mensual
        set estado = 'facturado', actualizado_en = now()
      where estado = 'programado' and fecha_factura is not null and fecha_factura <= $1::date
      returning id`,
    [hoy],
  );
  return rows.length;
}
