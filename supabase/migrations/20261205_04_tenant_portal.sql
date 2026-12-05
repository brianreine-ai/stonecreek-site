-- Stage 3d (Dec 5, 2026): tenant portal, invite only.
-- * Public sign-up stays closed. A tenant login can only be created for an email that staff
--   invited (pending, unexpired row in tenant_invites). The invite link is made by the
--   invite-tenant Edge Function with auth.admin.generateLink, which sends NO email; staff
--   hand the link to the tenant themselves.
-- * Tenants never read tables directly. They use the tenant_* functions below, which only
--   return their own lease/unit and their own unit's repair requests (no staff notes, no costs).

create table public.tenant_invites (
  id          uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id),
  resident_id uuid not null references public.residents(id) on delete cascade,
  lease_id    uuid not null references public.leases(id) on delete cascade,
  email       text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and char_length(email) <= 200),
  status      text not null default 'pending' check (status in ('pending','accepted','revoked','expired')),
  expires_at  timestamptz not null default now() + interval '7 days',
  user_id     uuid references auth.users(id) on delete set null,
  created_by  uuid references auth.users(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  accepted_at timestamptz
);
create index tenant_invites_email_idx on public.tenant_invites(lower(email)) where status = 'pending';
create index tenant_invites_resident_idx on public.tenant_invites(resident_id);
create index tenant_invites_lease_idx on public.tenant_invites(lease_id);
create index tenant_invites_property_idx on public.tenant_invites(property_id);
create index tenant_invites_user_idx on public.tenant_invites(user_id);
create index tenant_invites_created_by_idx on public.tenant_invites(created_by);

create table public.tenant_accounts (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  resident_id uuid not null unique references public.residents(id) on delete cascade,
  property_id uuid not null references public.properties(id),
  status      text not null default 'active' check (status in ('active','disabled')),
  invite_id   uuid references public.tenant_invites(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index tenant_accounts_property_idx on public.tenant_accounts(property_id);
create index tenant_accounts_invite_idx on public.tenant_accounts(invite_id);
create trigger tenant_accounts_updated before update on public.tenant_accounts for each row execute function public.set_updated_at();

-- sign-up guard: still blocks everything, except (a) the admin escape hatch and (b) an invited tenant email
create or replace function public.block_public_signups()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('app.allow_auth_user_create', true), '') = 'on' then return new; end if;
  if exists (select 1 from public.tenant_invites i
             where lower(i.email) = lower(new.email) and i.status = 'pending' and i.expires_at > now()
               and not exists (select 1 from public.tenant_accounts a where a.resident_id = i.resident_id)) then
    return new;
  end if;
  raise exception 'Sign-ups are closed. Staff accounts are created by the site administrator.' using errcode = 'P0001';
end $$;
revoke execute on function public.block_public_signups() from public, anon, authenticated;

-- when the invited login is created, link it to the resident and mark the invite accepted
create or replace function public.link_tenant_on_signup()
returns trigger language plpgsql security definer set search_path = '' as $$
declare inv public.tenant_invites;
begin
  select * into inv from public.tenant_invites i
   where lower(i.email) = lower(new.email) and i.status = 'pending' and i.expires_at > now()
   order by i.created_at desc limit 1;
  if inv.id is not null then
    insert into public.tenant_accounts (user_id, resident_id, property_id, invite_id)
    values (new.id, inv.resident_id, inv.property_id, inv.id) on conflict do nothing;
    update public.tenant_invites set status = 'accepted', user_id = new.id, accepted_at = now() where id = inv.id;
  end if;
  return new;
end $$;
revoke execute on function public.link_tenant_on_signup() from public, anon, authenticated;
create trigger link_tenant_on_signup_trg after insert on auth.users for each row execute function public.link_tenant_on_signup();

-- repair requests know where they came from
alter table public.maintenance_requests add column source text not null default 'public_form' check (source in ('public_form','tenant_portal','staff'));
alter table public.maintenance_requests add column tenant_user_id uuid references auth.users(id) on delete set null;
create index maint_tenant_user_idx on public.maintenance_requests(tenant_user_id);

-- ---------- tenant functions ----------
create or replace function public.tenant_account()
returns public.tenant_accounts language sql stable security definer set search_path = '' as $$
  select a.* from public.tenant_accounts a where a.user_id = auth.uid() and a.status = 'active'
$$;
revoke execute on function public.tenant_account() from public, anon;
grant execute on function public.tenant_account() to authenticated;

create or replace function public.tenant_me()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare a public.tenant_accounts; out jsonb;
begin
  select * into a from public.tenant_accounts where user_id = auth.uid() and status = 'active';
  if a.user_id is null then return null; end if;
  select jsonb_build_object(
    'name', r.full_name,
    'property', (select jsonb_build_object('name', p.name, 'phone', p.office_phone, 'email', p.office_email, 'address', concat_ws(', ', p.address, p.city, p.state || ' ' || coalesce(p.zip,'')))
                 from public.properties p where p.id = a.property_id),
    'leases', coalesce((select jsonb_agg(jsonb_build_object(
        'unit', public.unit_label(u.building, u.unit_number), 'building', u.building, 'floor_plan', u.floor_plan,
        'bedrooms', u.bedrooms, 'bathrooms', u.bathrooms,
        'start_date', l.start_date, 'end_date', l.end_date, 'rent', l.lease_rent, 'deposit', l.deposit_held,
        'role', lr.role,
        'household', (select coalesce(jsonb_agg(r2.full_name order by lr2.role, r2.full_name), '[]'::jsonb)
                      from public.lease_residents lr2 join public.residents r2 on r2.id = lr2.resident_id where lr2.lease_id = l.id)
      ) order by l.start_date desc)
      from public.lease_residents lr join public.leases l on l.id = lr.lease_id join public.units u on u.id = l.unit_id
      where lr.resident_id = a.resident_id and l.is_current), '[]'::jsonb)
  ) into out
  from public.residents r where r.id = a.resident_id;
  return out;
end $$;
revoke execute on function public.tenant_me() from public, anon;
grant execute on function public.tenant_me() to authenticated;

create or replace function public.tenant_requests()
returns table (ticket_no bigint, created_at timestamptz, status text, category text, urgency text, unit text,
               description text, scheduled_for timestamptz, completed_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select m.ticket_no, m.created_at, m.status, m.category, m.urgency, m.unit, m.description, m.scheduled_for, m.completed_at
  from public.maintenance_requests m
  where exists (select 1 from public.tenant_accounts a where a.user_id = auth.uid() and a.status = 'active')
    and (m.tenant_user_id = auth.uid()
         or m.unit_id in (select l.unit_id from public.tenant_accounts a join public.lease_residents lr on lr.resident_id = a.resident_id
                          join public.leases l on l.id = lr.lease_id where a.user_id = auth.uid() and l.is_current))
  order by m.created_at desc limit 100
$$;
revoke execute on function public.tenant_requests() from public, anon;
grant execute on function public.tenant_requests() to authenticated;

create or replace function public.tenant_submit_request(p_category text, p_urgency text, p_description text,
                                                        p_permission_to_enter text, p_pets_in_unit boolean, p_phone text)
returns bigint language plpgsql volatile security definer set search_path = '' as $$
declare a public.tenant_accounts; l record; nm text; em text; t bigint; recent int;
begin
  select * into a from public.tenant_accounts where user_id = auth.uid() and status = 'active';
  if a.user_id is null then raise exception 'Not a tenant login' using errcode = '42501'; end if;
  select count(*) into recent from public.maintenance_requests where tenant_user_id = auth.uid() and created_at > now() - interval '1 day';
  if recent >= 10 then raise exception 'Too many requests today. Please call the office.' using errcode = 'P0001'; end if;
  select u.id as unit_id, u.property_id, public.unit_label(u.building, u.unit_number) as label into l
    from public.lease_residents lr join public.leases le on le.id = lr.lease_id join public.units u on u.id = le.unit_id
   where lr.resident_id = a.resident_id and le.is_current order by le.start_date desc nulls last limit 1;
  if l.unit_id is null then raise exception 'No current lease found. Please call the office.' using errcode = 'P0001'; end if;
  select full_name into nm from public.residents where id = a.resident_id;
  select email into em from auth.users where id = auth.uid();
  insert into public.maintenance_requests (property_id, unit_id, unit, unit_verified, reporter_name, phone, email, category, urgency,
                                           description, permission_to_enter, pets_in_unit, source, tenant_user_id)
  values (l.property_id, l.unit_id, l.label, true, nm, btrim(coalesce(p_phone,'')), em, p_category,
          coalesce(nullif(p_urgency,''), 'routine'), btrim(coalesce(p_description,'')),
          case when p_permission_to_enter = 'call_first' then 'call_first' else 'yes' end, coalesce(p_pets_in_unit, false),
          'tenant_portal', auth.uid())
  returning ticket_no into t;
  return t;
end $$;
revoke execute on function public.tenant_submit_request(text, text, text, text, boolean, text) from public, anon;
grant execute on function public.tenant_submit_request(text, text, text, text, boolean, text) to authenticated;

-- ---------- staff side ----------
alter table public.tenant_invites enable row level security;
alter table public.tenant_accounts enable row level security;
create policy tenant_invites_staff_read on public.tenant_invites for select to authenticated
  using ((select public.is_staff(array['admin','manager'])));
create policy tenant_invites_staff_update on public.tenant_invites for update to authenticated
  using ((select public.is_staff(array['admin','manager']))) with check ((select public.is_staff(array['admin','manager'])));
create policy tenant_accounts_read on public.tenant_accounts for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_staff(array['admin','manager'])));
create policy tenant_accounts_staff_update on public.tenant_accounts for update to authenticated
  using ((select public.is_staff(array['admin','manager']))) with check ((select public.is_staff(array['admin','manager'])));
revoke all on public.tenant_invites, public.tenant_accounts from anon, authenticated;
grant select on public.tenant_invites, public.tenant_accounts to authenticated;
grant update (status) on public.tenant_invites, public.tenant_accounts to authenticated;
-- inserts into tenant_invites happen only in the invite-tenant Edge Function (service role)
