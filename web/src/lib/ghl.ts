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
  version: string = VERSION,
): Promise<{ status: number; ok: boolean; body: unknown }> {
  const token = process.env.GHL_API_TOKEN;
  if (!token) return { status: 0, ok: false, body: { error: "GHL_API_TOKEN no configurado" } };
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        Version: version,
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

export interface SondaWallet {
  nombre: string;
  metodo: string;
  path: string;
  status: number;
  ok: boolean;
  resumen: string;
  claves: string[];
}

export interface DiagnosticoGhl {
  configurado: boolean;
  companyId: string | null;
  intentos: { nombre: string; path: string; status: number; ok: boolean; resumen: string }[];
  locations?: LocationGhl[];
  detalle?: { id: string; nombre: string; status: number; ok: boolean; claves: string[]; pistasWhatsapp: string };
  wallet?: SondaWallet[];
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

  // Sonda WALLET v3 (scope wallet.readonly): aquí vive el ledger real de cobros de GHL.
  // Si el token no tiene el scope, GHL responde 401/403 diciéndolo: eso confirma que el
  // endpoint existe y qué scope activar. Usa Version: v3 (distinta a la de locations).
  const wallet: SondaWallet[] = [];
  const resumenDe = (b: unknown): { resumen: string; claves: string[] } => {
    if (b && typeof b === "object") {
      const obj = b as Record<string, unknown>;
      const claves = Object.keys(obj);
      // Si trae transactions, cuenta y muestra claves del primer item.
      if (Array.isArray(obj.transactions)) {
        const arr = obj.transactions as Record<string, unknown>[];
        const itemKeys = arr[0] ? Object.keys(arr[0]) : [];
        return { resumen: `${arr.length} transacciones · claves item: ${itemKeys.join(", ") || "(vacío)"}`, claves };
      }
      return { resumen: JSON.stringify(obj).slice(0, 500), claves };
    }
    return { resumen: typeof b === "string" ? b.slice(0, 500) : String(b), claves: [] };
  };

  // 1) Saldo de la wallet de agencia (GET, sin locationId = wallet de agencia).
  {
    const r = await ghlFetch(`/wallet/balance`, {}, "v3");
    const { resumen, claves } = resumenDe(r.body);
    wallet.push({ nombre: "Saldo wallet agencia", metodo: "GET", path: "/wallet/balance", status: r.status, ok: r.ok, resumen, claves });
  }

  // 2) Ledger de transacciones de los últimos 60 días (POST, agencia completa).
  {
    const hasta = new Date();
    const desde = new Date(hasta.getTime() - 60 * 24 * 60 * 60 * 1000);
    const r = await ghlFetch(
      `/wallet/transactions`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          skip: 0,
          limit: 20,
          filters: { settlementTime: { from: desde.toISOString(), to: hasta.toISOString() } },
          timezone: "America/Bogota",
        }),
      },
      "v3",
    );
    const { resumen, claves } = resumenDe(r.body);
    wallet.push({ nombre: "Ledger transacciones (60d)", metodo: "POST", path: "/wallet/transactions", status: r.status, ok: r.ok, resumen, claves });
  }

  return { configurado, companyId, intentos, locations, detalle, wallet };
}
