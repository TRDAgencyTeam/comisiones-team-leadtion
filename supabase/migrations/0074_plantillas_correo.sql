-- Textos editables de los correos de cobro (recordatorios 1/2/3 y revisión), por marca.
-- clave = <tipo>_<marca>, ej. cobro1_trd. Si no hay fila, la app usa el texto por defecto.
create table if not exists public.plantilla_correo (
  clave          text primary key,
  asunto         text,
  encabezado     text,
  mensaje        text,
  boton          text,
  pie            text,
  firma          text,
  actualizado_en timestamptz not null default now(),
  actualizado_por text
);
alter table public.plantilla_correo enable row level security
