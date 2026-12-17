/** Cálculo de facturación (puro, cliente+servidor). Verificado con el Excel. */
import { parseMonto } from "@/lib/numero";

export const MEDIOS = [
  { value: "stripe", label: "Stripe" },
  { value: "zelle", label: "Zelle" },
  { value: "bancolombia", label: "Bancolombia" },
  { value: "nequi", label: "Nequi" },
  { value: "otro", label: "Otro" },
];

export const ESTADOS = [
  { value: "pagado", label: "Pagado" },
  { value: "facturado", label: "Facturado" },
  { value: "por_facturar", label: "Por facturar" },
  { value: "por_confirmar", label: "¿Continúa?" },
  { value: "programado", label: "Programado" },
  { value: "anulado", label: "Anulado" },
];
export const ESTADO_LABEL: Record<string, string> = Object.fromEntries(ESTADOS.map((e) => [e.value, e.label]));

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Comisión de pasarela: Stripe 2,9% + $0,30; los demás medios = 0. */
export function pasarela(facturado: number, medio: string | null): number {
  if (medio === "stripe" && facturado > 0) return r2(facturado * 0.029 + 0.3);
  return 0;
}

/** LLC (USD): neto = facturado − pasarela. */
export function calcLLC(facturado: number, medio: string | null) {
  const p = pasarela(facturado, medio);
  return { pasarela: p, neto: r2(facturado - p) };
}

/** COL (COP): IVA sobre el valor antes de IVA; neto agencia USD = antes de IVA ÷ tasa. */
export function calcCOL(facturadoCop: number, ivaPct: number, tasa: number) {
  const iva = r2(facturadoCop * (ivaPct / 100));
  return { iva, copConIva: r2(facturadoCop + iva), netoUsd: tasa > 0 ? r2(facturadoCop / tasa) : 0 };
}

export interface LineaServicio { concepto: string; monto: number | null; detalle?: string | null }

/** "$345.000" / "$520" → número; null si el trozo no es solo un monto (ej. "$897 (mes 6)"). */
function montoSuelto(s: string): number | null {
  const t = s.trim();
  if (!/^\$?\s*[\d.,]+$/.test(t)) return null;
  return parseMonto(t);
}

/**
 * Líneas de una factura SIN ítems guardados, reconstruidas del texto importado del
 * Excel: servicios "Meta Ads + Google Ads" con desglose "$345.000 + $590.000".
 * Solo se reparte si cada servicio tiene su monto y la suma cuadra con el total;
 * si no (paquetes como "Meta Ads + LEADTION Text AI" a un solo precio), cada
 * servicio va sin monto y el total es el de la factura.
 */
export function lineasDesdeTexto(servicios: string | null, precioDesglose: string | null, facturado: number): LineaServicio[] {
  const texto = (servicios ?? "").trim();
  const nombres = texto.split(" + ").map((x) => x.trim()).filter(Boolean);
  if (nombres.length <= 1) return [{ concepto: nombres[0] ?? "Servicio", monto: facturado }];
  const montos = (precioDesglose ?? "").split(" + ").map(montoSuelto);
  const cuadra = montos.length === nombres.length && montos.every((m) => m != null)
    && Math.abs(montos.reduce((s, m) => s + (m ?? 0), 0) - facturado) < 1;
  // Solo se separa en ítems si CADA parte tiene su monto y la suma cuadra (composición
  // real tipo "Meta Ads $345.000 + Google Ads $590.000"). Si no cuadra, el "+" es
  // parte del NOMBRE del servicio (ej. "Plan Marketing Ads + IA + CRM"): una sola línea.
  if (cuadra) return nombres.map((concepto, i) => ({ concepto, monto: montos[i]! }));
  return [{ concepto: texto || "Servicio", monto: facturado }];
}
