import {
  enviarTelegram,
  accionEscribiendo,
  responderCallback,
  webhookSecret,
  chatIdsPermitidos,
  chatPermitido,
} from "@/lib/telegram";
import { responderConIA } from "@/lib/bot-cerebro";
import {
  consultaClientes,
  consultaResumenMes,
  consultaFacturacion,
  consultaEgresos,
  consultaLeadtion,
  consultaRenovaciones,
  type Respuesta,
} from "@/lib/bot-consultas";

/**
 * Webhook del bot de Telegram (asistente de consulta TRD / Leadtion).
 *
 * PÚBLICO pero NO abierto:
 *  1. Valida el header `X-Telegram-Bot-Api-Secret-Token` = TELEGRAM_WEBHOOK_SECRET.
 *  2. Solo atiende chat_id en la lista blanca TELEGRAM_CHAT_ID (CSV).
 *  3. Si la lista blanca está vacía (primer arranque), responde con el chat_id
 *     para que se agregue; no entrega ningún dato.
 *
 * Híbrido: los botones (callback_data `q:*`) corren consultas directas (gratis,
 * sin IA); el texto libre va al cerebro Haiku. Todo es SOLO LECTURA.
 */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MENU: Record<string, () => Promise<Respuesta>> = {
  clientes: consultaClientes,
  resumen: () => consultaResumenMes(),
  facturacion: () => consultaFacturacion(),
  egresos: () => consultaEgresos(),
  leadtion: consultaLeadtion,
  renovaciones: consultaRenovaciones,
};

async function enviarRespuesta(chatId: number, r: Respuesta) {
  await enviarTelegram(chatId, r.texto, {
    botones: r.enlace ? [[{ texto: "🔗 Abrir en la plataforma", url: r.enlace }]] : undefined,
  });
}

async function bienvenida(chatId: number) {
  await enviarTelegram(
    chatId,
    "👋 <b>Asistente TRD / Leadtion</b>\nPregúntame en lenguaje normal (ej. <i>«¿cuánto llevamos facturado este mes?»</i>) o usa un atajo:",
    {
      botones: [
        [{ texto: "👥 Clientes", data: "q:clientes" }, { texto: "📊 Resumen mes", data: "q:resumen" }],
        [{ texto: "🧾 Facturación", data: "q:facturacion" }, { texto: "💸 Egresos", data: "q:egresos" }],
        [{ texto: "⚡ Leadtion", data: "q:leadtion" }, { texto: "🌐 Renovaciones", data: "q:renovaciones" }],
      ],
    },
  );
}

export async function POST(req: Request) {
  // 1. Verifica el secreto del webhook.
  const secret = webhookSecret();
  if (secret && req.headers.get("x-telegram-bot-api-secret-token") !== secret) {
    return new Response("no autorizado", { status: 401 });
  }

  let update: Record<string, unknown>;
  try {
    update = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ ok: true });
  }

  // 2. Botón pulsado (callback_query).
  const cq = update.callback_query as { id: string; data?: string; message?: { chat?: { id: number } } } | undefined;
  if (cq) {
    await responderCallback(cq.id);
    const chatId = cq.message?.chat?.id;
    if (chatId && chatPermitido(chatId)) {
      const clave = (cq.data || "").replace(/^q:/, "");
      const fn = MENU[clave];
      if (fn) await enviarRespuesta(chatId, await fn());
    }
    return Response.json({ ok: true });
  }

  // 3. Mensaje de texto.
  const msg = update.message as { chat?: { id: number }; text?: string } | undefined;
  const chatId = msg?.chat?.id;
  if (!chatId) return Response.json({ ok: true });
  const texto = (msg?.text || "").trim();

  // Bootstrap: aún sin lista blanca → devuelve el chat_id.
  if (chatIdsPermitidos().length === 0) {
    await enviarTelegram(
      chatId,
      `Tu chat_id es <code>${chatId}</code>.\nAgrégalo a la variable <b>TELEGRAM_CHAT_ID</b> en Vercel (Production + Preview) y vuelve a desplegar para activar el asistente.`,
    );
    return Response.json({ ok: true });
  }

  // Fuera de la lista blanca: ignorar en silencio.
  if (!chatPermitido(chatId)) return Response.json({ ok: true });

  if (!texto) return Response.json({ ok: true });
  if (texto === "/start" || texto === "/ayuda" || texto === "/help") {
    await bienvenida(chatId);
    return Response.json({ ok: true });
  }

  // Texto libre → cerebro IA (Haiku).
  await accionEscribiendo(chatId);
  const r = await responderConIA(texto);
  await enviarTelegram(chatId, r.texto, {
    botones: r.enlaces.length ? r.enlaces.map((e) => [{ texto: "🔗 " + e.label, url: e.url }]) : undefined,
  });
  return Response.json({ ok: true });
}
