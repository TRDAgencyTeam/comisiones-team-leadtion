-- Migración 0073 — Agencia como PERÍODO (corte-consciente).
--
-- Antes "agencia" era un flag booleano (es_agencia) que el P&L aplicaba a TODOS los
-- meses: al quitarlo, la licencia incluida ($0) desaparecía hacia atrás y los meses
-- cerrados pasaban a $69 (reescribía ingresos pasados). Ahora la agencia tiene un
-- período: agencia_desde (primer mes de agencia; ya existía) y agencia_hasta (primer
-- mes SIN agencia; null = sigue). Quitar agencia fija agencia_hasta = mes de corte y
-- los meses previos quedan como agencia ($0); desde el corte la clienta sigue con
-- licencia normal o un plan de soporte.

alter table public.clientes add column if not exists agencia_hasta date;

-- Las agencias actuales siguen abiertas (sin fin). agencia_desde ya existe; si alguna
-- agencia activa no lo tiene, se asume su activación como inicio (lo resuelve el P&L).
