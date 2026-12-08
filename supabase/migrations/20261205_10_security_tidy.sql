-- Stage 3i security tidy (from the end-of-stage security pass)
-- 1) the pb_deposits_monthly view picked up default grants for anon; RLS on pb_deposits already hid rows, but remove them.
revoke all on public.pb_deposits_monthly from anon;
revoke insert, update, delete, truncate, references, trigger on public.pb_deposits_monthly from authenticated;
grant select on public.pb_deposits_monthly to authenticated;
-- 2) trigger-only functions do not need to be callable from the API (Postgres does not check EXECUTE when a trigger fires).
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.prorettype = 'trigger'::regtype loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;
