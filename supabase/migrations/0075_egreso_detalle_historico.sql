-- Detalle de los egresos que el cuadro de Excel trae como un solo valor por mes
-- (Gastos Fijos y Gastos Variables, ene–ago 2026). SOLO lo lee el informe financiero:
-- no suma ni reemplaza a egreso_mensual, que sigue siendo el total oficial. Lo que el
-- detalle no explica se muestra en el informe como diferencia.
-- Los datos se cargan directo en la base (no van en el repositorio: hay salarios).
create table if not exists public.egreso_detalle_historico (
  id           bigserial primary key,
  mes          date not null,
  reemplaza    text not null check (reemplaza in ('fijo','variable')),
  subcategoria text not null,
  concepto     text not null,
  area         text,
  valor_usd    numeric not null,
  valor_cop    numeric,
  aproximado   boolean not null default false,
  fuente       text,
  unique (mes, reemplaza, subcategoria, concepto)
);
alter table public.egreso_detalle_historico enable row level security;
