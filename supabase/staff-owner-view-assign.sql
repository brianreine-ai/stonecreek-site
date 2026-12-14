-- NOT APPLIED. Run only after Brian's go, after main is fast-forwarded to the staff_owner_view commit.
-- Creates no sign-in links and sends no email. Emailed-link sign-in works once the staff_roles row exists.
begin;
-- 1) Donna's bot: create login if missing (no password login needed; confirmed email; nothing sent)
select set_config('app.allow_auth_user_create', 'on', true);
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
select '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', '5dr24wjs@mail.grokbot.com', extensions.crypt(encode(extensions.gen_random_bytes(24), 'hex'), extensions.gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
where not exists (select 1 from auth.users where lower(email) = '5dr24wjs@mail.grokbot.com');
insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
select gen_random_uuid(), u.id, u.id::text, jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true), 'email', now(), now(), now()
from auth.users u where lower(u.email) = '5dr24wjs@mail.grokbot.com'
  and not exists (select 1 from auth.identities i where i.user_id = u.id and i.provider = 'email');

-- 2) Colette's bot
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
select '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', 'colette@mail.grokbot.com', extensions.crypt(encode(extensions.gen_random_bytes(24), 'hex'), extensions.gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
where not exists (select 1 from auth.users where lower(email) = 'colette@mail.grokbot.com');
insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
select gen_random_uuid(), u.id, u.id::text, jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true), 'email', now(), now(), now()
from auth.users u where lower(u.email) = 'colette@mail.grokbot.com'
  and not exists (select 1 from auth.identities i where i.user_id = u.id and i.provider = 'email');

-- 3) Role rows: insert or upgrade the existing login (Brandie's bot is manager today)
insert into public.staff_roles (user_id, role, display_name)
select u.id, 'staff_owner_view', v.name from auth.users u
join (values ('5dr24wjs@mail.grokbot.com', 'Donna''s bot'), ('colette@mail.grokbot.com', 'Colette''s bot'), ('n2g6psby@mail.grokbot.com', 'Brandie''s bot')) v(email, name)
  on lower(u.email) = v.email
on conflict (user_id) do update set role = 'staff_owner_view';
commit;

-- Check: expect 3 rows, all staff_owner_view
select u.email, s.role, s.display_name from public.staff_roles s join auth.users u on u.id = s.user_id
where lower(u.email) in ('5dr24wjs@mail.grokbot.com', 'colette@mail.grokbot.com', 'n2g6psby@mail.grokbot.com');
