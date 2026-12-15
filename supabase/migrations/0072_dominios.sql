-- Migración 0072 — Dominios y hosting.
--
-- Registro de dominios/hosting de la agencia por proveedor (SiteGround, Hostinger,
-- Lovable) y cuenta (en qué correo está cada uno). Sirve para los recordatorios de
-- renovación en la campanita: la plataforma avisa cuando algo renueva en el mes o ya
-- venció, y Mauro decide si lo cobra al cliente o lo asume TRD (agencia). NO factura
-- solo. La app también crea esta tabla sola (create if not exists) por si la migración
-- no se aplica a mano.

create table if not exists public.dominio_hosting (
  id              bigserial primary key,
  dominio         text not null,
  proveedor       text not null,                 -- siteground | hostinger | lovable
  cuenta          text,                          -- correo de la cuenta
  tipo            text not null default 'dominio', -- dominio | hosting
  plan            text,
  fecha_renovacion date,
  autorenovacion  boolean not null default false,
  cobrable        boolean,                        -- true = se cobra al cliente; false = lo paga TRD; null = por revisar
  cliente_id      bigint,
  cliente_nombre  text,
  estado          text not null default 'activo', -- activo | caducado | pausado
  nota            text,
  creado_en       timestamptz not null default now()
);

create index if not exists idx_dominio_hosting_renovacion on public.dominio_hosting(fecha_renovacion);
create unique index if not exists uq_dominio_hosting on public.dominio_hosting(lower(dominio), proveedor, coalesce(cuenta,''));
