-- Migración 0068 — Activa Row Level Security (RLS) en todas las tablas de 'public'.
--
-- Por qué: Supabase expone una API REST con la anon key (pública). Sin RLS, cualquiera
-- con esa llave podría leer/escribir estas tablas saltándose el login. (Security Advisor
-- de Supabase: 40 errores "RLS Disabled in Public".)
--
-- Por qué NO afecta la plataforma: la app se conecta por `pg` como el rol `postgres`,
-- que tiene BYPASSRLS → ignora el RLS. La anon key solo se usa para Supabase Auth,
-- nunca para leer tablas. Al activar RLS SIN políticas, se bloquea a la API pública
-- (roles anon/authenticated de PostgREST) pero la app sigue funcionando igual.

do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t.tablename);
  end loop;
end $$;
