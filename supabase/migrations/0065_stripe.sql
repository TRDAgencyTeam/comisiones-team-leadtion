-- Migración 0065 — Integración con Stripe (solo recibir y conciliar)
--
-- La plataforma NO cobra tarjetas ni guarda datos de tarjeta: Stripe nos avisa de
-- pagos y fallos por webhook, y el cliente actualiza su método con un enlace alojado
-- por Stripe (hosted_invoice_url / Customer Portal). Aquí solo guardamos el enlace
-- cliente↔customer, el estado de las facturas de Stripe, el log de eventos (para
-- idempotencia/auditoría) y el estado de los cobros fallidos (dunning).

-- Contacto del cliente (hoy la tabla NO lo tenía). El correo se usa para enlazar el
-- pago de Stripe con el cliente y para escribirle; el WhatsApp para el escalado vía GHL.
alter table public.clientes add column if not exists email text;
alter table public.clientes add column if not exists whatsapp text;
alter table public.clientes add column if not exists stripe_customer_id text;

create unique index if not exists idx_clientes_stripe_customer
  on public.clientes (stripe_customer_id) where stripe_customer_id is not null;
create index if not exists idx_clientes_email
  on public.clientes (lower(email)) where email is not null;

comment on column public.clientes.email is 'Correo del cliente (enlace con Stripe + avisos de cobro).';
comment on column public.clientes.whatsapp is 'WhatsApp del cliente (escalado de cobro vía GHL).';
comment on column public.clientes.stripe_customer_id is 'ID del customer en Stripe (cus_...).';

-- Enlace de cada factura interna con su invoice/suscripción de Stripe.
alter table public.factura_mensual add column if not exists stripe_invoice_id text;
alter table public.factura_mensual add column if not exists stripe_subscription_id text;
alter table public.factura_mensual add column if not exists stripe_status text;

create index if not exists idx_factura_stripe_invoice
  on public.factura_mensual (stripe_invoice_id) where stripe_invoice_id is not null;
create index if not exists idx_factura_stripe_sub
  on public.factura_mensual (stripe_subscription_id) where stripe_subscription_id is not null;

-- Log de eventos de Stripe: idempotencia (no procesar el mismo event.id dos veces) y
-- auditoría. El webhook inserta la fila al recibir y marca procesado_en al terminar.
create table if not exists public.stripe_evento (
  id           text primary key,          -- event.id de Stripe (evt_...)
  tipo         text not null,             -- ej. invoice.payment_failed
  payload      jsonb,
  recibido_en  timestamptz not null default now(),
  procesado_en timestamptz
);

-- Estado de un cobro fallido (dunning). Una fila por invoice de Stripe que falló; se
-- va incrementando con cada reintento fallido y se cierra cuando se recupera o cancela.
create table if not exists public.pago_fallido (
  id                  bigserial primary key,
  cliente_id          bigint references public.clientes(id) on delete set null,
  cliente_nombre      text,
  stripe_invoice_id   text unique,
  stripe_subscription_id text,
  concepto            text,                -- descripción del cobro (suscripción/servicio)
  monto               numeric,
  moneda              text default 'usd',
  intentos            int not null default 1,
  primer_fallo        timestamptz not null default now(),
  ultimo_fallo        timestamptz not null default now(),
  ultimo_envio_email  timestamptz,
  ultimo_envio_wa     timestamptz,
  recordatorios       int not null default 0,  -- cuántos avisos se han enviado
  estado              text not null default 'activo',  -- activo | recuperado | cancelado
  hosted_url          text,                -- enlace seguro de Stripe para actualizar/pagar
  creado_en           timestamptz not null default now(),
  actualizado_en      timestamptz not null default now()
);

create index if not exists idx_pago_fallido_estado on public.pago_fallido (estado);
create index if not exists idx_pago_fallido_cliente on public.pago_fallido (cliente_id);

-- Cadencia de recordatorios de cobro (editable por Mauro desde la plataforma). Una sola
-- fila de config (id = true). Reintento cada N días, tope de recordatorios y a partir de
-- qué intento se añade el WhatsApp vía GHL.
create table if not exists public.config_dunning (
  id                 boolean primary key default true,
  reintento_cada_dias int not null default 3,
  max_recordatorios   int not null default 5,
  whatsapp_desde_intento int not null default 2,
  activo              boolean not null default true,
  constraint config_dunning_singleton check (id)
);
insert into public.config_dunning (id) values (true) on conflict (id) do nothing;
