import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Refresca la sesión de Supabase en cada petición y protege las rutas: si no hay
 * usuario y la ruta no es pública (login / assets), redirige a /login.
 *
 * Si faltan las variables de entorno de Supabase, deja pasar la petición sin
 * proteger (útil para no romper el build/preview antes de configurar las claves).
 */
export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });







  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return supabaseResponse;

  const supabase = createServerClient(url, anon, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        supabaseResponse = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          supabaseResponse.cookies.set(name, value, options);
        }
      },
    },
  });

  // IMPORTANTE: no ejecutar código entre createServerClient y getUser().
  let user = null;
  try {
    const { data } = await supabase.auth.getUser();
    user = data.user;
  } catch {
    // Supabase inalcanzable o mal configurado: tratar como sin sesión (fail-closed).
    user = null;
  }

  const esRutaPublica =
    request.nextUrl.pathname.startsWith("/login") ||
    request.nextUrl.pathname.startsWith("/auth") ||
    // Los crons (Vercel) no tienen sesión de usuario: se autentican con CRON_SECRET
    // dentro de la propia ruta, no con el login. Sin esto el middleware los mandaba
    // a /login y nunca corrían.
    request.nextUrl.pathname.startsWith("/api/cron") ||
    // El webhook de Stripe es PÚBLICO (Stripe no tiene sesión), pero NO queda abierto:
    // la propia ruta valida la firma con STRIPE_WEBHOOK_SECRET sobre el cuerpo crudo.
    request.nextUrl.pathname.startsWith("/api/stripe/webhook") ||
    // El webhook del bot de Telegram es PÚBLICO (Telegram no tiene sesión), pero NO
    // queda abierto: la ruta valida el secreto (X-Telegram-Bot-Api-Secret-Token) y
    // una lista blanca de chat_id.
    request.nextUrl.pathname.startsWith("/api/telegram/webhook") ||
    // Registro de un solo uso del webhook del bot: gateado por ?secret=.
    request.nextUrl.pathname.startsWith("/api/telegram/registrar") ||
    // El portal de firma del cliente es PÚBLICO: el cliente abre su contrato por un
    // token único (sin cuenta) para firmarlo.
    request.nextUrl.pathname.startsWith("/firmar");

  if (!user && !esRutaPublica) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    return NextResponse.redirect(loginUrl);
  }

  return supabaseResponse;
}
