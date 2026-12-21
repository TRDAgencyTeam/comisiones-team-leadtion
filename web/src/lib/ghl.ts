import "server-only";

/**
 * Integración de solo lectura con Go High Level (HighLevel) API v2.
 * El token vive en Vercel como GHL_API_TOKEN (nunca en el repo ni en el navegador).
 * Base y versión según docs oficiales (services.leadconnectorhq.com, header Version).
 */
const BASE = "https://services.leadconnectorhq.com";
const VERSION = "2021-07-28";

export function ghlConfigurado(): boolean {
  return Boolean(process.env.GHL_API_TOKEN);
}

export async function ghlFetch(
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; ok: boolean; body: unknown }> {
  const token = process.env.GHL_API_TOKEN;
  if (!token) return { status: 0, ok: false, body: { error: "GHL_API_TOKEN no configurado" } };
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        Version: VERSION,
        Accept: "application/json",
        ...(init.headers || {}),
      },
      cache: "no-store",
    });
  } catch (e) {
    return { status: 0, ok: false, body: { error: String(e) } };
  }
  let body: unknown = null;
  const text = await res.text();
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, ok: res.ok, body };
}

export interface LocationGhl {
  id: string;
  name: string;
}

export interface DiagnosticoGhl {
  configurado: boolean;
  companyId: string | null;
  intentos: { nombre: string; path: string; status: number; ok: boolean; resumen: string }[];
  locations?: LocationGhl[];
  detalle?: { id: string; nombre: string; status: number; ok: boolean; claves: string[]; pistasWhatsapp: string };
}

/**
 * Prueba la conexión y descubre la forma real de la API con el token cargado.
 * Intenta listar subcuentas (locations); reporta el status de cada intento para
 * que sepamos qué funciona con este plan/scopes antes de construir sobre ello.
 */
export async function diagnosticoGhl(): Promise<DiagnosticoGhl> {
  const configurado = ghlConfigurado();
  const companyId = process.env.GHL_COMPANY_ID || null;
  const intentos: DiagnosticoGhl["intentos"] = [];
  if (!configurado) return { configurado, companyId, intentos };

  const pruebas: { nombre: string; path: string }[] = [];
  if (companyId)
    pruebas.push({
      nombre: "locations/search (con companyId)",
      path: `/locations/search?companyId=${encodeURIComponent(companyId)}&limit=100`,
    });
  pruebas.push({ nombre: "locations/search (sin companyId)", path: `/locations/search?limit=100` });

  let locations: LocationGhl[] | undefined;
  for (const p of pruebas) {
    const r = await ghlFetch(p.path);
    let resumen = "";
    const b = r.body as Record<string, unknown> | null;
    if (r.ok && b && Array.isArray(b.locations)) {
      const locs = b.locations as Record<string, unknown>[];
      resumen = `${locs.length} subcuentas`;
      locations = locs.map((l) => ({
        id: String(l.id ?? l._id ?? ""),
        name: String(l.name ?? ""),
      }));
    } else {
      resumen = typeof r.body === "string" ? r.body.slice(0, 400) : JSON.stringify(r.body).slice(0, 400);
    }
    intentos.push({ nombre: p.nombre, path: p.path, status: r.status, ok: r.ok, resumen });
    if (locations) break;
  }

  // Sondeo: detalle de una subcuenta, para ver si expone estado de WhatsApp/integraciones.
  let detalle: DiagnosticoGhl["detalle"];
  if (locations && locations.length > 0) {
    const l0 = locations[0];
    const r = await ghlFetch(`/locations/${encodeURIComponent(l0.id)}`);
    const b = r.body as Record<string, unknown> | null;
    const loc = (b && typeof b === "object" && (b.location as Record<string, unknown>)) || (b as Record<string, unknown>) || {};
    const claves = loc && typeof loc === "object" ? Object.keys(loc) : [];
    const crudo = JSON.stringify(r.body ?? {});
    const pistas = crudo.match(/[a-zA-Z_]*(whatsapp|wa_|phone|lc_|conversationProvider|integration)[a-zA-Z_]*/gi);
    const pistasWhatsapp = pistas ? Array.from(new Set(pistas)).slice(0, 25).join(", ") : "(ninguna pista de whatsapp/phone/integration en el objeto)";
    detalle = { id: l0.id, nombre: l0.name, status: r.status, ok: r.ok, claves, pistasWhatsapp };
  }

  return { configurado, companyId, intentos, locations, detalle };
}
