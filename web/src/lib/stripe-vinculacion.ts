import "server-only";
import { consulta } from "@/lib/db";
import { listarSuscripciones, mejorCliente, datosCustomer, stripeConfigurado } from "@/lib/stripe";

/**
 * AUTO-VINCULACIÓN Stripe ↔ plataforma (solo lectura de Stripe; nunca cobra).
 *
 * Enlaza, para TODOS los clientes del lado USD (los que aparecen en Facturación USA:
 * con factura LLC, o marcados es_leadtion — incluye agencia y recurrentes con licencia
 * incluida como María Polanía, Verónica, Alejandro Méndez), su `stripe_customer_id` y
 * su correo, tomándolos de Stripe. CONSERVADOR: solo enlaza con alta certeza —
 *   1) correo exacto; 2) nombre normalizado (sin acentos ni sufijos "LLC/PA/Real
 *   Estate…", b→v) exacto o con ≥2 palabras en común — y SIEMPRE que el match sea
 *   ÚNICO. Si hay duda, NO enlaza: queda para el desplegable manual de la pantalla de
 *   conciliación (no inventa ni arrastra datos que no son).
 * Nunca pisa un enlace ni un correo existente (coalesce). Pensado para correr solo en
 * el cron diario — no es server action, no lleva soloAdmin.
 */
export interface ResultadoVinculacion {
  vinculados: number;
  correosRellenados: number;
  nombresVinculados: string[];
}

export async function vincularClientesStripeAuto(): Promise<ResultadoVinculacion> {
  const vacio: ResultadoVinculacion = { vinculados: 0, correosRellenados: 0, nombresVinculados: [] };
  if (!stripeConfigurado()) return vacio;

  // Población USD: aparecen en Facturación USA (factura LLC no anulada) o son Leadtion.
  const clientes = (await consulta(
    `select c.id, c.nombre, lower(coalesce(c.email,'')) email, coalesce(c.stripe_customer_id,'') scid
       from public.clientes c
      where coalesce(c.estado_actual,'activo') <> 'cancelado'
        and (
          coalesce(c.es_leadtion, false)
          or exists (
            select 1 from public.factura_mensual f
             where f.cliente_id = c.id and f.entidad = 'LLC' and f.estado <> 'anulado'
          )
        )`,
  )) as { id: number; nombre: string; email: string; scid: string }[];

  // Directorio de customers de Stripe (uno por customer; prioriza el que trae nombre/correo).
  const subs = await listarSuscripciones();
  const porCustomer = new Map<string, { customerId: string; email: string | null; nombre: string | null }>();
  for (const s of subs) {
    if (!s.customerId) continue;
    const cur = porCustomer.get(s.customerId);
    if (!cur) porCustomer.set(s.customerId, { customerId: s.customerId, email: s.email, nombre: s.nombre });
    else { if (!cur.email && s.email) cur.email = s.email; if (!cur.nombre && s.nombre) cur.nombre = s.nombre; }
  }
  const customers = [...porCustomer.values()];

  // Candidatos libres (sin enlazar) y customers ya usados por alguien.
  const pendientes = clientes.filter((c) => !c.scid);
  const porEmail = new Map<string, { id: number; nombre: string }>();
  for (const p of pendientes) if (p.email) porEmail.set(p.email, { id: p.id, nombre: p.nombre });
  const libres = new Map<number, { id: number; nombre: string }>();
  for (const p of pendientes) libres.set(p.id, { id: p.id, nombre: p.nombre });
  const usados = new Set<string>();
  for (const c of clientes) if (c.scid) usados.add(c.scid);

  let vinculados = 0;
  const nombresVinculados: string[] = [];
  for (const cust of customers) {
    if (usados.has(cust.customerId)) continue;
    let hit: { id: number; nombre: string } | null = null;
    const em = (cust.email ?? "").trim().toLowerCase();
    if (em && porEmail.has(em)) hit = porEmail.get(em)!;
    if (!hit) hit = mejorCliente(cust.nombre, [...libres.values()]); // exacto normalizado o ≥2 palabras, único
    if (!hit) continue; // sin match confiado → queda para el desplegable manual
    await consulta(
      `update public.clientes
          set stripe_customer_id = coalesce(stripe_customer_id, $2),
              email = coalesce(email, $3)
        where id = $1`,
      [hit.id, cust.customerId, em || null],
    );
    vinculados++;
    nombresVinculados.push(hit.nombre);
    libres.delete(hit.id);
    if (em) porEmail.delete(em);
    usados.add(cust.customerId);
  }

  // Relleno de correo para clientes YA enlazados que no tienen correo en la plataforma
  // (p. ej. el caso "correo no verificado"): se toma del customer de Stripe.
  let correosRellenados = 0;
  const linkSinCorreo = clientes.filter((c) => c.scid && !c.email);
  for (const c of linkSinCorreo) {
    let email = porCustomer.get(c.scid)?.email ?? null;
    if (!email) { try { email = (await datosCustomer(c.scid)).email; } catch { email = null; } }
    if (email) {
      await consulta(`update public.clientes set email = coalesce(email, $2) where id = $1`, [c.id, email.toLowerCase()]);
      correosRellenados++;
    }
  }

  return { vinculados, correosRellenados, nombresVinculados };
}
