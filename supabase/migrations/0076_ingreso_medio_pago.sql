-- Otros ingresos: medio de pago y valor bruto.
-- valor_usd sigue siendo el NETO (lo que entra): bruto_usd - comisión de pasarela.
alter table public.ingreso_mensual add column if not exists medio text;
alter table public.ingreso_mensual add column if not exists bruto_usd numeric(14,2);
