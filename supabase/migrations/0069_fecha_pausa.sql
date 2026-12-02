-- Migración 0069 — Fecha de pausa (corte-consciente, igual que la cancelación).
--
-- Antes, un cliente PAUSADO se excluía por completo del P&L (no cobraba ningún mes,
-- borrando incluso meses válidos anteriores) y su ficha seguía mostrando cobros para
-- siempre. Ahora la pausa tiene fecha: se cobra hasta el corte de esa fecha y de ahí
-- en adelante queda en $0, exactamente como la cancelación.

alter table public.clientes add column if not exists fecha_pausa date;

-- Backfill: los que ya están pausados toman como fecha de pausa el día en que se
-- cambió su estado (si no, al incluirlos en el P&L cobrarían indefinidamente).
update public.clientes
   set fecha_pausa = coalesce(fecha_pausa, estado_actualizado_en::date, current_date)
 where estado_actual = 'pausado' and fecha_pausa is null;
