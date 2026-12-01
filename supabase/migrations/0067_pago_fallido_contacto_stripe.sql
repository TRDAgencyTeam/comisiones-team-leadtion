-- Migración 0067 — Contacto del cobro fallido tomado DIRECTO de Stripe.
--
-- Regla de negocio (Mauro): los recordatorios se envían con los datos que están en
-- Stripe (correo, nombre, teléfono), NO con los de la plataforma madre. En Stripe
-- siempre están el correo y el teléfono del cliente que paga. Guardamos ese contacto
-- en el propio cobro fallido al momento del fallo, para no depender de clientes.email.

alter table public.pago_fallido add column if not exists email text;     -- correo en Stripe (customer_email)
alter table public.pago_fallido add column if not exists telefono text;   -- teléfono en Stripe (customer_phone) → WhatsApp
