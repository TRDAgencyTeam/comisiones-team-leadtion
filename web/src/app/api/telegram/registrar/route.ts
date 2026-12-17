import { botToken, webhookSecret } from "@/lib/telegram";
import { BASE_URL } from "@/lib/email";

/**
 * Registro (de un solo uso) del webhook del bot en Telegram. Se abre UNA VEZ
 * después de desplegar y poner las envs: apunta Telegram a nuestro endpoint y le
 * fija el secreto. Protegido por el propio secreto (?secret=TELEGRAM_WEBHOOK_SECRET),
 * así que es público pero no abierto.
 *
 * Uso:  /api/telegram/registrar?secret=EL_SECRETO
 */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  const secret = webhookSecret();
  const token = botToken();
  const param = new URL(req.url).searchParams.get("secret");

  if (!token) return Response.json({ ok: false, error: "Falta el token del bot (telegram_key)." }, { status: 400 });
  if (!secret) return Response.json({ ok: false, error: "Falta TELEGRAM_WEBHOOK_SECRET." }, { status: 400 });
  if (param !== secret) return Response.json({ ok: false, error: "Secreto inválido." }, { status: 401 });

  const url = `${BASE_URL}/api/telegram/webhook`;
  const r = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url,
      secret_token: secret,
      allowed_updates: ["message", "callback_query"],
      drop_pending_updates: true,
    }),
  });
  const data = await r.json().catch(() => ({}));
  return Response.json({ ok: r.ok, webhook: url, telegram: data });
}
