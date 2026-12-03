-- Customers de Stripe que NO son clientes Leadtion/TRD (servicios aparte, p. ej. Rafael
-- Aguilera). Se marcan para que dejen de aparecer en "sin cliente" de la conciliación.
create table if not exists public.stripe_ignorar (
  customer_id text primary key,
  nota        text,
  creado_en   timestamptz not null default now()
);
alter table public.stripe_ignorar enable row level security;
