-- Detalle/concepto del pago (para el historial importado desde Stripe: "Reactivación",
-- "Membresía", etc.). Opcional; los pagos calculados no lo usan.
alter table public.pagos_mensuales add column if not exists detalle text;
