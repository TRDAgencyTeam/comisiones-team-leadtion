-- Migración 0066 — Clasificación de cobros fallidos (dunning) + motivo del rechazo.
--
-- Identificación basada en datos reales de Stripe:
--  - Las recargas de GHL salen con descripción "Auto-Recharge for Subscriptions" (y las
--    de WhatsApp API). Esas NO generan correo.
--  - Los cobros reales a avisar son "Subscription update" y "Payment for Invoice".
--  - El motivo del rechazo (fondos insuficientes, tarjeta vencida…) se lee del PaymentIntent.

-- Datos de clasificación y motivo en cada cobro fallido.
alter table public.pago_fallido add column if not exists categoria text;      -- leadtion | agencia | recarga | otro
alter table public.pago_fallido add column if not exists marca text;          -- leadtion | trd
alter table public.pago_fallido add column if not exists descripcion text;    -- descripción del cobro en Stripe
alter table public.pago_fallido add column if not exists motivo_codigo text;  -- decline_code/code de Stripe
alter table public.pago_fallido add column if not exists motivo_texto text;   -- texto amigable en español

-- Config de dunning: cadencia a 3 avisos, WhatsApp en el 3º, y reglas de clasificación.
alter table public.config_dunning add column if not exists recarga_monto_max numeric not null default 15;
alter table public.config_dunning add column if not exists recarga_patron text not null default
  'auto.?recharge|recharge|recarga|whats.?app|top.?up|saldo|add new card|3ds|verificaci';
alter table public.config_dunning add column if not exists leadtion_montos text not null default '34,69,87,119,157';

update public.config_dunning
   set max_recordatorios = 3,
       whatsapp_desde_intento = 3
 where id = true;
