import "server-only";

/**
 * Consultas de SOLO LECTURA para el bot de Telegram. Cada función reutiliza la
 * lógica que ya existe en la plataforma (P&L, facturación, membresías, gastos)
 * y devuelve un texto listo para enviar + el enlace a la pantalla equivalente.
 *
 * NADA aquí modifica datos. Las acciones de escritura (crear cliente, facturar)
 * son otra fase y requerirán confirmación por botón.
 */

import { BASE_URL } from "@/lib/email";
import { mesHoyISO } from "@/lib/fecha";
import { estadisticasClientes } from "@/lib/clientes";
import { resumenDelMes } from "@/lib/egresos";
import { vistaFacturacion } from "@/lib/facturacion";
import { calcularPnL } from "@/lib/pnl";
import { listarGastos, historialCobrosGasto } from "@/lib/gastos-fijos";
import { renovacionesPendientes } from "@/lib/dominios";

export interface Respuesta {
  texto: string;
  enlace?: string;
}

const usd = (n: number) => `US$ ${(Math.round(n * 100) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const cop = (n: number) => `$ ${Math.round(n).toLocaleString("es-CO")}`;
const link = (path: string) => `${BASE_URL}${path}`;

/** Normaliza 'YYYY-MM' (o vacío → mes actual). */
function mesODefault(mes?: string): string {
  if (mes && /^\d{4}-\d{2}$/.test(mes)) return mes;
  return mesHoyISO();
}

/** Clientes: conteos globales (activos, pausados, cancelados, con marketing). */
export async function consultaClientes(): Promise<Respuesta> {
  const e = await estadisticasClientes();
  const texto =
    `<b>Clientes Leadtion</b>\n` +
    `• Activos: <b>${e.activos}</b>\n` +
    `• Pausados: ${e.pausados}\n` +
    `• Cancelados: ${e.cancelados}\n` +
    `• Con marketing (agencia): ${e.conMarketing}\n` +
    `• Total histórico: ${e.total}`;
  return { texto, enlace: link("/trd/clientes") };
}

/** Resumen del mes (cuadro madre): ingresos, egresos y utilidad. */
export async function consultaResumenMes(mes?: string): Promise<Respuesta> {
  const m = mesODefault(mes);
  const r = await resumenDelMes(m);
  const texto =
    `<b>Resumen de ${m}</b>\n` +
    `• Ingresos: <b>${usd(r.ingresos.total)}</b>\n` +
    `   └ Leadtion (licencias+soporte): ${usd(r.ingresos.leadtion)}\n` +
    `   └ Colombia (antes de IVA): ${cop(r.ingresos.colombiaCop.antes)}\n` +
    `• Egresos (afectan utilidad): <b>${usd(r.egresos.totalAfectan)}</b>\n` +
    `• Utilidad neta: <b>${usd(r.utilidadNeta)}</b>  (margen ${r.margen.toFixed(1)}%)\n` +
    `   └ Diezmo (10%): ${usd(r.diezmo)}`;
  return { texto, enlace: link("/trd/clientes/facturacion") };
}

/** Facturación del mes: ingreso proyectado + cuántas facturas faltan por cobrar. */
export async function consultaFacturacion(mes?: string): Promise<Respuesta> {
  const m = mesODefault(mes);
  const v = await vistaFacturacion(m);
  const texto =
    `<b>Facturación de ${m}</b>\n` +
    `• Ingreso agencia (neto): <b>${usd(v.totales.agenciaNetoUsd)}</b>\n` +
    `• Servicios Leadtion: ${usd(v.totales.leadtionServiciosUsd)}\n` +
    `• Membresías: ${usd(v.membresias.totalUsd)} (${v.membresias.cuentas} cuentas)\n` +
    `• Total ingresos: <b>${usd(v.totales.ingresosUsd)}</b>\n` +
    `• Facturas por cobrar (sin pagar): <b>${v.totales.pendientes}</b>`;
  return { texto, enlace: link("/trd/clientes/facturacion") };
}

/** Egresos del mes: total + los más grandes. */
export async function consultaEgresos(mes?: string): Promise<Respuesta> {
  const m = mesODefault(mes);
  const r = await resumenDelMes(m);
  const top = [...r.egresos.afectanUtilidad]
    .sort((a, b) => b.valorUsd - a.valorUsd)
    .slice(0, 6)
    .map((x) => `   └ ${x.concepto}: ${usd(x.valorUsd)}`)
    .join("\n");
  const texto =
    `<b>Egresos de ${m}</b>\n` +
    `• Total (afectan utilidad): <b>${usd(r.egresos.totalAfectan)}</b>\n` +
    `• Sale de caja: ${usd(r.egresos.totalCaja)}\n` +
    (top ? `<b>Mayores:</b>\n${top}` : "");
  return { texto, enlace: link("/trd/clientes/egresos") };
}

/** Ingreso Leadtion detallado (licencias, servicios, API) + cuentas activas. */
export async function consultaLeadtion(): Promise<Respuesta> {
  const p = await calcularPnL();
  const texto =
    `<b>Leadtion · ${p.mes}</b>\n` +
    `• Cuentas activas: <b>${p.cuentasActivas}</b>\n` +
    `• Licencias: ${usd(p.ingresos.licencias)}\n` +
    `• Servicios: ${usd(p.ingresos.servicios.total)}\n` +
    `• API vendida: ${usd(p.ingresos.apiVendida)} (${p.ingresos.apiVendidaCuentas} cuentas, ganancia ${usd(p.ingresos.apiVendidaGanancia)})\n` +
    `• Ingreso Leadtion total: <b>${usd(p.ingresos.total)}</b>\n` +
    `• Costo CS/APIs/GHL/afiliados: ${usd(p.costos.total)}\n` +
    `• Neto Leadtion: <b>${usd(p.neto)}</b>`;
  return { texto, enlace: link("/") };
}

/** Costo de una herramienta/suscripción por nombre (búsqueda tolerante). Si se da un
 *  mes (YYYY-MM), devuelve el costo congelado de ESE mes (historial de egresos). */
export async function consultaHerramienta(nombre: string, mes?: string): Promise<Respuesta> {
  const q = (nombre || "").trim().toLowerCase();
  if (!q) return { texto: "¿De cuál herramienta quieres el costo? Dame el nombre.", enlace: link("/trd/gastos-fijos") };
  const gastos = await listarGastos();
  const palabras = q.split(/\s+/).filter((w) => w.length >= 3);
  const hits = gastos.filter((g) => {
    const n = g.nombre.toLowerCase();
    return n.includes(q) || palabras.some((w) => n.includes(w));
  });
  if (hits.length === 0) {
    return {
      texto: `No encontré una herramienta/gasto que coincida con «${esc(nombre)}». Revisa el nombre exacto en Gastos fijos.`,
      enlace: link("/trd/gastos-fijos"),
    };
  }

  // Mes específico → costo congelado de ese mes (snapshot en egreso_mensual).
  if (mes && /^\d{4}-\d{2}$/.test(mes)) {
    const partes: string[] = [];
    for (const g of hits.slice(0, 4)) {
      const hist = await historialCobrosGasto(g.id, g.nombre, g.categoria);
      const fila = hist.find((h) => h.mes === mes);
      if (fila) partes.push(`• <b>${esc(g.nombre)}</b> en ${mes}: ${usd(fila.usd)}${fila.cop != null ? ` (${cop(fila.cop)})` : ""}`);
      else partes.push(`• <b>${esc(g.nombre)}</b>: sin registro en ${mes} (puede que no estuviera activo ese mes).`);
    }
    return { texto: `<b>Costo por mes</b>\n${partes.join("\n")}`, enlace: link("/trd/gastos-fijos") };
  }

  // Sin mes → costo configurado actual.
  const lineas = hits
    .slice(0, 8)
    .map((g) => {
      const monto = g.moneda === "USD" ? usd(g.valor) : cop(g.valor);
      const porP = g.porPersona ? " / persona" : "";
      const inact = g.activo ? "" : " (inactivo)";
      return `• <b>${esc(g.nombre)}</b>: ${monto}${porP} (${g.recurrencia})${inact}`;
    })
    .join("\n");
  return {
    texto: `<b>Herramientas que coinciden</b>\n${lineas}\n\n<i>Tip: puedes pedir un mes puntual, ej. «costo de Gather en 2026-10».</i>`,
    enlace: link("/trd/gastos-fijos"),
  };
}

/** Dominios/hosting que renuevan pronto (≤30 días) o ya vencieron. */
export async function consultaRenovaciones(): Promise<Respuesta> {
  const pend = await renovacionesPendientes(30);
  if (pend.length === 0) {
    return { texto: "No hay dominios ni hosting por renovar en los próximos 30 días. ✅", enlace: link("/trd/dominios") };
  }
  const lineas = pend
    .slice(0, 12)
    .map((d) => {
      const quien = d.cobrable === true ? "cobrar al cliente" : d.cobrable === false ? "lo asume TRD" : "por revisar";
      return `• <b>${esc(d.dominio)}</b> — ${d.fecha} (${quien})`;
    })
    .join("\n");
  return { texto: `<b>Renovaciones próximas (${pend.length})</b>\n${lineas}`, enlace: link("/trd/dominios") };
}

// esc local (evita import circular con telegram.ts)
function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
