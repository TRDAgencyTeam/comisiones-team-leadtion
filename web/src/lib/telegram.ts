import "server-only";

/**
 * Helpers del bot de Telegram (asistente de consulta de TRD / Leadtion).
 *
 * Seguridad:
 *  - El token del bot vive SOLO en la env `telegram_key` (nunca en el repo).
 *  - El webhook es público, pero se valida con un secreto (header
 *    `X-Telegram-Bot-Api-Secret-Token` = `TELEGRAM_WEBHOOK_SECRET`) y con una
 *    lista blanca de chat_id (`TELEGRAM_CHAT_ID`, CSV). Cualquier otro chat se
 *    ignora. Ver `app/api/telegram/webhook/route.ts`.
 */

const API = "https://api.telegram.org";

export function botToken(): string | null {
  return process.env.telegram_key || process.env.TELEGRAM_BOT_TOKEN || null;
}

export function webhookSecret(): string | null {
  return process.env.TELEGRAM_WEBHOOK_SECRET || null;
}

/** chat_id permitidos (lista blanca). Vacío = aún sin configurar (bootstrap). */
export function chatIdsPermitidos(): string[] {
  return (process.env.TELEGRAM_CHAT_ID || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function chatPermitido(chatId: number | string): boolean {
  const permitidos = chatIdsPermitidos();
  if (permitidos.length === 0) return false; // sin lista blanca: nadie pasa (bootstrap aparte)
  return permitidos.includes(String(chatId));
}

/** Escapa texto para parse_mode HTML de Telegram. */
export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export interface BotonInline {
  texto: string;
  url?: string;
  data?: string; // callback_data
}

interface EnviarOpts {
  botones?: BotonInline[][]; // filas de botones
  sinPreview?: boolean;
}

/** Envía un mensaje al chat (parse_mode HTML). */
export async function enviarTelegram(
  chatId: number | string,
  texto: string,
  opts: EnviarOpts = {},
): Promise<void> {
  const token = botToken();
  if (!token) return;
  const body: Record<string, unknown> = {
    chat_id: chatId,
    text: texto,
    parse_mode: "HTML",
    disable_web_page_preview: opts.sinPreview ?? true,
  };
  if (opts.botones && opts.botones.length) {
    body.reply_markup = {
      inline_keyboard: opts.botones.map((fila) =>
        fila.map((b) => (b.url ? { text: b.texto, url: b.url } : { text: b.texto, callback_data: b.data })),
      ),
    };
  }
  try {
    await fetch(`${API}/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    // red caída: no romper el webhook
  }
}

/** Indica a Telegram "escribiendo…" mientras el bot piensa. */
export async function accionEscribiendo(chatId: number | string): Promise<void> {
  const token = botToken();
  if (!token) return;
  try {
    await fetch(`${API}/bot${token}/sendChatAction`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, action: "typing" }),
    });
  } catch {
    /* ignore */
  }
}

/** Responde un callback_query (quita el "reloj" del botón). */
export async function responderCallback(callbackId: string, texto?: string): Promise<void> {
  const token = botToken();
  if (!token) return;
  try {
    await fetch(`${API}/bot${token}/answerCallbackQuery`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ callback_query_id: callbackId, text: texto }),
    });
  } catch {
    /* ignore */
  }
}
