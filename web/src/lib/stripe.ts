import "server-only";
import Stripe from "stripe";
import { consulta } from "@/lib/db";

/**
 * Integración con Stripe — SOLO lectura/recepción (nunca cobra tarjetas ni guarda
 * datos de tarjeta). Config por variables de entorno (NUNCA en el código):
 *   STRIPE_SECRET_KEY      → clave secreta (sk_live_... / sk_test_...), server-only.
 *   STRIPE_WEBHOOK_SECRET  → secreto para verificar la firma del webhook (whsec_...).
 *
 * Si falta la clave, `getStripe()` lanza un error claro; `stripeConfigurado()` deja
 * que el resto de la app siga funcionando sin reventar.
 */

declare global {
  // eslint-disable-next-line no-var
  var _stripe: Stripe | undefined;
}

export function stripeConfigurado(): boolean {
  return !!process.env.STRIPE_SECRET_KEY;
}

export function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new Error(
      "Stripe no configurado: falta STRIPE_SECRET_KEY en las variables de entorno.",
    );
  }
  if (!global._stripe) {
    global._stripe = new Stripe(key, { maxNetworkRetries: 2 });
  }
  return global._stripe;
}

export interface ClienteEnlazado {
  clienteId: number | null;
  clienteNombre: string | null;
}

/**
 * Resuelve el cliente del maestro (`clientes`) a partir de los datos de Stripe y, si lo
 * encuentra, guarda el enlace `stripe_customer_id` para futuros eventos. Prioridad:
 *   1) por `stripe_customer_id` ya guardado;
 *   2) por correo (insensible a mayúsculas);
 *   3) por nombre (insensible a acentos/mayúsculas, mismo translate que usa analizarCierre).
 * Al emparejar, completa el `stripe_customer_id` y el `email` si estaban vacíos.
 */
export async function emparejarCliente(datos: {
  customerId?: string | null;
  email?: string | null;
  nombre?: string | null;
}): Promise<ClienteEnlazado> {
  const customerId = (datos.customerId ?? "").trim() || null;
  const email = (datos.email ?? "").trim().toLowerCase() || null;
  const nombre = (datos.nombre ?? "").trim() || null;

  const tomar = (rows: Record<string, unknown>[]): ClienteEnlazado | null =>
    rows.length ? { clienteId: Number(rows[0]!.id), clienteNombre: String(rows[0]!.nombre) } : null;

  // 1) por customer id ya enlazado
  if (customerId) {
    const r = await consulta(`select id, nombre from public.clientes where stripe_customer_id = $1 limit 1`, [customerId]);
    const hit = tomar(r);
    if (hit) return hit;
  }

  // 2) por correo
  let encontrado: ClienteEnlazado | null = null;
  if (email) {
    const r = await consulta(`select id, nombre from public.clientes where lower(email) = $1 order by id limit 1`, [email]);
    encontrado = tomar(r);
  }

  // 3) por nombre (sin acentos)
  if (!encontrado && nombre) {
    const r = await consulta(
      `select id, nombre from public.clientes
        where translate(lower(trim(nombre)), 'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunAEIOUUN')
            = translate(lower(trim($1)),     'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunAEIOUUN')
        order by id limit 1`,
      [nombre],
    );
    encontrado = tomar(r);
  }

  // Guarda el enlace descubierto para la próxima vez (no pisa datos existentes).
  if (encontrado && (customerId || email)) {
    await consulta(
      `update public.clientes
          set stripe_customer_id = coalesce(stripe_customer_id, $2),
              email = coalesce(email, $3)
        where id = $1`,
      [encontrado.clienteId, customerId, email],
    );
  }

  return encontrado ?? { clienteId: null, clienteNombre: nombre };
}

/** Correo + nombre + teléfono del customer de Stripe (fuente de contacto para avisos). */
export async function datosCustomer(customerId: string): Promise<{ email: string | null; nombre: string | null; telefono: string | null }> {
  try {
    const c = await getStripe().customers.retrieve(customerId);
    if (c && !("deleted" in c && c.deleted)) {
      const cust = c as Stripe.Customer;
      return { email: cust.email ?? null, nombre: cust.name ?? null, telefono: cust.phone ?? null };
    }
  } catch {
    // ignora: si no se puede leer, se empareja con lo que venga en el invoice
  }
  return { email: null, nombre: null, telefono: null };
}
