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
  return { configurado, companyId, intentos, locations };
}
