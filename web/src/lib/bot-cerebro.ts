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
import { consultarSQL, esquemaResumen } from "@/lib/bot-sql";

const MODEL = "claude-haiku-5-5";
const ENDPOINT = "https://api.anthropic.com/v1/messages";

async function sistema(): Promise<string> {
  const esquema = await esquemaResumen().catch(() => "");
  return `Eres el asistente personal de TRD Agency / Leadtion por Telegram, para Mauro (el dueño). Eres de SOLO LECTURA: puedes consultar todo, pero NO crear, facturar ni modificar nada.
Hoy es ${hoyISO()} (mes actual: ${mesHoyISO()}).

Tu trabajo es responder CUALQUIER pregunta sobre el negocio buscando en la base de datos, como si entraras a la plataforma. Actúa con iniciativa: entiende lenguaje natural ("¿quién está en mora?", "dame el correo de Elisa", "¿cuántos clientes de agencia tengo?", "¿qué dominios están en SiteGround?", "¿cuánto le he pagado a Oriana?"). Nunca le pidas al usuario que reformule ni que te dé formatos; deduce tú el mes (ej. "octubre 2026" → 2026-10) y usa el actual si no lo dicen.

Tienes dos vías:
1) Herramientas CURADAS (úsalas para cifras que llevan reglas de negocio): resumen_mes, facturacion_mes, egresos_mes, leadtion, costo_herramienta, estado_clientes, renovaciones. Dan los números YA calculados como la plataforma (corte-consciente, etc.). Prefiérelas para ingresos, egresos, utilidad, facturación, ingreso Leadtion y costo de herramientas.
2) consultar_datos: ejecuta un SELECT de solo lectura sobre la base para TODO lo demás (buscar clientes, correos, estados, listas, conteos, pagos a afiliados, dominios por proveedor, contratos, etc.). Escribe SQL de Postgres válido usando el esquema de abajo. Si una consulta falla, lee el error y corrígela. Siempre en minúsculas de palabras clave y con LIMIT razonable.

Reglas para consultar_datos:
- Solo SELECT/WITH, una sola instrucción. Nombres de tabla con esquema public.
- Las tablas y columnas están en español. Filtra texto sin distinguir acentos/mayúsculas con: translate(lower(col),'áéíóú','aeiou') ilike '%...%'.
- Cuando el usuario nombre a una persona/cliente, búscalo por nombre aproximado. Los colaboradores/empleados están en la tabla "colaboradores"; sus pagos/nómina suelen estar en "egreso_mensual" (por concepto/subcategoría) y, si aplica, en tablas que empiecen por "reg_".
- SÉ EFICIENTE: haz como máximo 3–4 consultas. Si no hallas el dato exacto a la primera, prueba otra tabla o columna relacionada, pero no te alargues; da tu mejor respuesta con lo que encuentres y di de dónde salió.
- Devuelve al usuario una respuesta clara en español a partir de las filas; no muestres el SQL ni el JSON crudo salvo que lo pida.

Esquema de la base (tabla(columnas)):
${esquema}

Formato de salida (IMPORTANTE): usa SOLO HTML de Telegram para resaltar: <b>negrita</b>, <i>cursiva</i>. NADA de Markdown (ni ** ni #). Para listas usa "• " al inicio de línea. Sé breve.`;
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
  { name: "consultar_datos", description: "Ejecuta un SELECT de SOLO LECTURA sobre la base de datos para responder cualquier pregunta que las herramientas curadas no cubran (buscar clientes, correos, estados, listas, conteos, pagos a afiliados, dominios por proveedor, contratos, etc.). Usa el esquema del system prompt.", input_schema: { type: "object", properties: { sql: { type: "string", description: "Consulta SELECT/WITH de Postgres, una sola instrucción, sobre tablas del esquema public." } }, required: ["sql"] } },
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
    case "consultar_datos": {
      const r = await consultarSQL((input.sql as string) || "");
      return { texto: r.texto };
    }
    default: return { texto: `Herramienta desconocida: ${name}` };
  }
}

interface BloqueContenido { type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown>; [k: string]: unknown }
interface RespuestaIA { texto: string; enlaces: { label: string; url: string }[] }

/**
 * Prepara el texto del modelo para parse_mode=HTML de Telegram:
 *  1. Convierte el Markdown que el modelo igual suele soltar (**negrita**) a <b>.
 *  2. PROTEGE las etiquetas permitidas de Telegram (<b> <i> <u> <s> <code> <pre>)
 *     con marcadores, para no escaparlas.
 *  3. Escapa el resto de &<> (así un "< 10%" no rompe el parseo).
 *  4. Restaura las etiquetas protegidas.
 * Resultado: las etiquetas reales funcionan y cualquier < > suelto queda seguro.
 */
function formatearParaTelegram(s: string): string {
  let t = s;
  t = t.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>"); // **negrita**
  t = t.replace(/__(.+?)__/g, "<b>$1</b>"); // __negrita__
  t = t.replace(/^#{1,6}\s*(.+)$/gm, "<b>$1</b>"); // # título

  // Protege etiquetas permitidas.
  const tags: string[] = [];
  t = t.replace(/<\/?(?:b|i|u|s|code|pre)>/gi, (m) => {
    tags.push(m.toLowerCase());
    return `${tags.length - 1}`;
  });
  // Escapa el resto.
  t = t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // Restaura etiquetas.
  t = t.replace(/(\d+)/g, (_, n) => tags[Number(n)] ?? "");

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
  const sys = await sistema();

  const MAX_PASOS = 9;
  const salida = (texto: string) => ({ texto, enlaces: [...enlaces].map(([url, label]) => ({ label, url })) });

  async function llamar(conHerramientas: boolean) {
    const resp = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey!, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: MODEL, max_tokens: 1024, system: sys, messages, ...(conHerramientas ? { tools: TOOLS } : {}) }),
    });
    return resp;
  }

  try {
    for (let i = 0; i < MAX_PASOS; i++) {
      const resp = await llamar(true);
      if (!resp.ok) {
        const detalle = await resp.text().catch(() => "");
        return salida(`⚠️ El asistente no pudo responder (API ${resp.status}). ${detalle.slice(0, 120)}`);
      }
      const data = (await resp.json()) as { content: BloqueContenido[]; stop_reason: string };
      const bloques = data.content || [];

      if (data.stop_reason === "tool_use") {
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
        continue;
      }

      const crudo = bloques.filter((b) => b.type === "text").map((b) => b.text || "").join("\n").trim();
      return salida(crudo ? formatearParaTelegram(crudo) : "No tengo una respuesta para eso.");
    }

    // Se agotaron los pasos: una última llamada SIN herramientas para que
    // responda en español con lo que ya recopiló (en vez de rendirse).
    messages.push({ role: "user", content: "Responde ahora en español, con lo que ya averiguaste. No uses más herramientas." });
    const resp = await llamar(false);
    if (resp.ok) {
      const data = (await resp.json()) as { content: BloqueContenido[] };
      const crudo = (data.content || []).filter((b) => b.type === "text").map((b) => b.text || "").join("\n").trim();
      if (crudo) return salida(formatearParaTelegram(crudo));
    }
    return salida("No logré armar la respuesta completa. Intenta preguntarlo más directo o dímelo de otra forma.");
  } catch {
    return salida("⚠️ Hubo un problema de red consultando el asistente. Intenta de nuevo.");
  }
}
