import "server-only";

/**
 * Cerebro del bot de Telegram: Claude Haiku (barato y rápido) con herramientas
 * de SOLO LECTURA. Se llama por HTTP directo a la API de Anthropic (igual que la
 * plataforma usa Resend por REST, sin SDK). La clave vive en `ANTHROPIC_API_KEY`.
 *
 * El modelo elige qué consulta hacer, la ejecutamos contra la plataforma real y
 * le devolvemos los datos; él redacta la respuesta en español. NADA modifica datos.
 */

import { hoyISO, mesHoyISO } from "@/lib/fecha";
import {
  consultaClientes,
  consultaResumenMes,
  consultaFacturacion,
  consultaEgresos,
  consultaLeadtion,
  consultaHerramienta,
  consultaRenovaciones,
  type Respuesta,
} from "@/lib/bot-consultas";

const MODEL = "claude-haiku-5-5";
const ENDPOINT = "https://api.anthropic.com/v1/messages";

function sistema(): string {
  return `Eres el asistente de TRD Agency / Leadtion por Telegram, para Mauro (el dueño). Eres de SOLO LECTURA.
Hoy es ${hoyISO()} (mes actual: ${mesHoyISO()}).

Cómo actúas:
- Responde SIEMPRE en español, directo y breve, con las cifras EXACTAS que devuelven las herramientas. Nunca inventes números.
- Sé proactivo y entiende lenguaje natural: "este mes", "octubre", "el mes pasado", "cuánto cuesta Gather". Convierte los meses a formato YYYY-MM tú mismo (ej. "octubre 2026" → 2026-10) y si no dicen mes, usa el actual. NO le pidas al usuario que reformule ni que te dé el formato.
- Si una pregunta necesita datos, LLAMA a la herramienta correspondiente sin dudar; puedes llamar varias si hace falta para responder completo. Para el costo de una herramienta en un mes pasado, pasa "mes" a costo_herramienta.
- No eres capaz de crear, facturar ni modificar nada. Si te lo piden, dilo en una línea y sugiere hacerlo en la plataforma.

Formato de salida (IMPORTANTE): usa SOLO HTML de Telegram para resaltar: <b>negrita</b>, <i>cursiva</i>. NO uses Markdown: nada de asteriscos (**), ni almohadillas (#), ni guiones bajos para negrita. Para listas usa "• " al inicio de la línea.`;
}

// Definición de herramientas (solo lectura).
const TOOLS = [
  { name: "estado_clientes", description: "Conteo de clientes Leadtion: activos, pausados, cancelados, con marketing, total.", input_schema: { type: "object", properties: {} } },
  { name: "resumen_mes", description: "Resumen del mes (cuadro madre): ingresos totales, egresos y utilidad neta. Úsalo para '¿cómo va la utilidad / el mes?'.", input_schema: { type: "object", properties: { mes: { type: "string", description: "Mes YYYY-MM, opcional (por defecto el actual)" } } } },
  { name: "facturacion_mes", description: "Facturación del mes: ingreso de agencia, servicios, membresías y cuántas facturas faltan por cobrar.", input_schema: { type: "object", properties: { mes: { type: "string", description: "Mes YYYY-MM, opcional" } } } },
  { name: "egresos_mes", description: "Egresos del mes: total que afecta utilidad, lo que sale de caja y los mayores gastos.", input_schema: { type: "object", properties: { mes: { type: "string", description: "Mes YYYY-MM, opcional" } } } },
  { name: "leadtion", description: "Ingreso Leadtion detallado del mes actual: cuentas activas, licencias, servicios, API vendida y neto.", input_schema: { type: "object", properties: {} } },
  { name: "costo_herramienta", description: "Costo de una herramienta o suscripción por nombre (ej. 'ClickUp', 'WhatsApp API', 'Gather'). Si quieres el costo de un mes pasado, pasa 'mes'.", input_schema: { type: "object", properties: { nombre: { type: "string", description: "Nombre o parte del nombre de la herramienta" }, mes: { type: "string", description: "Mes YYYY-MM, opcional: costo congelado de ese mes" } }, required: ["nombre"] } },
  { name: "renovaciones", description: "Dominios y hosting que renuevan en los próximos 30 días o ya vencieron.", input_schema: { type: "object", properties: {} } },
];

async function ejecutarHerramienta(name: string, input: Record<string, unknown>): Promise<Respuesta> {
  switch (name) {
    case "estado_clientes": return consultaClientes();
    case "resumen_mes": return consultaResumenMes(input.mes as string | undefined);
    case "facturacion_mes": return consultaFacturacion(input.mes as string | undefined);
    case "egresos_mes": return consultaEgresos(input.mes as string | undefined);
    case "leadtion": return consultaLeadtion();
    case "costo_herramienta": return consultaHerramienta((input.nombre as string) || "", input.mes as string | undefined);
    case "renovaciones": return consultaRenovaciones();
    default: return { texto: `Herramienta desconocida: ${name}` };
  }
}

interface BloqueContenido { type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown>; [k: string]: unknown }
interface RespuestaIA { texto: string; enlaces: { label: string; url: string }[] }

/**
 * Prepara el texto del modelo para parse_mode=HTML de Telegram: primero escapa
 * &<> (para que un "< 10%" no rompa el parseo), luego convierte el Markdown que
 * el modelo igual suele soltar (**negrita**, ## títulos) a HTML de Telegram.
 */
function formatearParaTelegram(s: string): string {
  let t = s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  t = t.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>"); // **negrita**
  t = t.replace(/__(.+?)__/g, "<b>$1</b>"); // __negrita__
  t = t.replace(/^#{1,6}\s*(.+)$/gm, "<b>$1</b>"); // # título
  t = t.replace(/^\s*[-*]\s+/gm, "• "); // viñetas - / * → •
  return t.trim();
}

/** Procesa un mensaje del usuario con el cerebro IA y devuelve la respuesta + enlaces. */
export async function responderConIA(mensaje: string): Promise<RespuestaIA> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return { texto: "⚠️ Falta configurar ANTHROPIC_API_KEY en el servidor. Avisa al equipo.", enlaces: [] };
  }

  const messages: { role: string; content: unknown }[] = [{ role: "user", content: mensaje }];
  const enlaces = new Map<string, string>(); // enlace → label (dedup)

  try {
    for (let i = 0; i < 4; i++) {
      const resp = await fetch(ENDPOINT, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({ model: MODEL, max_tokens: 1024, system: sistema(), tools: TOOLS, messages }),
      });

      if (!resp.ok) {
        const detalle = await resp.text().catch(() => "");
        return { texto: `⚠️ El asistente no pudo responder (API ${resp.status}). ${detalle.slice(0, 120)}`, enlaces: [] };
      }

      const data = (await resp.json()) as { content: BloqueContenido[]; stop_reason: string };
      const bloques = data.content || [];

      if (data.stop_reason === "tool_use") {
        // Ejecuta cada herramienta pedida y devuelve los resultados.
        messages.push({ role: "assistant", content: bloques });
        const resultados: unknown[] = [];
        for (const b of bloques) {
          if (b.type === "tool_use" && b.id && b.name) {
            const r = await ejecutarHerramienta(b.name, b.input || {});
            if (r.enlace) enlaces.set(r.enlace, "Abrir en la plataforma");
            resultados.push({ type: "tool_result", tool_use_id: b.id, content: r.texto });
          }
        }
        messages.push({ role: "user", content: resultados });
        continue; // otra vuelta para que redacte con los datos
      }

      // Respuesta final: junta los bloques de texto y lo pasa a HTML de Telegram.
      const crudo = bloques.filter((b) => b.type === "text").map((b) => b.text || "").join("\n").trim();
      const texto = crudo ? formatearParaTelegram(crudo) : "No tengo una respuesta para eso.";
      return { texto, enlaces: [...enlaces].map(([url, label]) => ({ label, url })) };
    }
    return { texto: "La consulta tomó demasiados pasos. Intenta preguntarlo más directo.", enlaces: [...enlaces].map(([url, label]) => ({ label, url })) };
  } catch {
    return { texto: "⚠️ Hubo un problema de red consultando el asistente. Intenta de nuevo.", enlaces: [] };
  }
}
