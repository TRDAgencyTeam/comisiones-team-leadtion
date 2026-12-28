/**
 * Comparación de montos Stripe ↔ Facturación (módulo puro, sin BD ni red).
 * Un cliente puede tener varios cobros en el mismo mes (p. ej. plan de marketing $797 +
 * soporte $87): cada pago solo puede cerrar la factura cuyo monto le corresponde.
 */

/** ¿El pago corresponde a la factura? Tolerancia por comisiones/redondeo: 3 % (mínimo $2). */
export function montoCoincide(pago: number, facturado: number): boolean {
  return pago > 0 && facturado > 0 && Math.abs(pago - facturado) <= Math.max(2, facturado * 0.03);
}

/** Índice del monto que corresponde a lo facturado (el más cercano), o -1 si ninguno. */
export function indiceMontoCercano(montos: number[], facturado: number): number {
  let mejor = -1;
  montos.forEach((m, i) => {
    if (!montoCoincide(m, facturado)) return;
    if (mejor < 0 || Math.abs(m - facturado) < Math.abs(montos[mejor]! - facturado)) mejor = i;
  });
  return mejor;
}

/**
 * Busca en los cobros del mes el que paga la factura y lo RETIRA de la lista (un mismo
 * cobro no puede cerrar dos facturas). Si ninguno coincide solo, prueba con la suma de
 * los que quedan (cliente que pagó en partes). Devuelve el monto pagado o null.
 */
export function tomarPago(cobros: number[], facturado: number): number | null {
  const i = indiceMontoCercano(cobros, facturado);
  if (i >= 0) return cobros.splice(i, 1)[0]!;
  const suma = Math.round(cobros.reduce((t, m) => t + m, 0) * 100) / 100;
  if (cobros.length > 1 && montoCoincide(suma, facturado)) {
    cobros.length = 0;
    return suma;
  }
  return null;
}
