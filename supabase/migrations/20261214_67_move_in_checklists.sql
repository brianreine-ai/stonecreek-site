-- Dec 14, 2026: rental / move-in checklist (preview only page; tables are additive and unused by the live site).
-- One checklist per applicant or unit, tracking each step from showing to keys.
-- Staff only (admin, manager), same as Applications and Lease signing. Finance and maintenance get no access (applicant phones/emails stay out of finance's view).
-- Screening is recorded only: vendor name, report number, recommendation and staff decision. No live pull, no SSN, no ID numbers, no bank data.
-- Money steps are recorded only (amount, date, receipt number). No payments are taken here.

create table if not exists public.move_in_checklists (
  id uuid primary key default gen_random_uuid(),
  ref bigint generated always as identity,
  property_id uuid not null references public.properties(id),
  unit_id uuid references public.units(id) on delete set null,
  application_id uuid references public.applications(id) on delete set null,
  tour_request_id uuid references public.tour_requests(id) on delete set null,
  lease_draft_id uuid references public.lease_drafts(id) on delete set null,
  applicant_name text not null check (char_length(btrim(applicant_name)) between 2 and 120),
  applicant_phone text check (char_length(applicant_phone) <= 40),
  applicant_email text check (char_length(applicant_email) <= 200),
  unit_label text check (char_length(unit_label) <= 60),
  target_move_in date,
  status text not null default 'open' check (status in ('open','approved','denied','withdrawn','moved_in','canceled')),
  is_preview boolean not null default false,

  -- 1 inquiry / showing
  inquiry_on date, showing_on date, showing_note text check (char_length(showing_note) <= 500),
  -- 2 application + fees (recorded only)
  application_on date,
  app_fee_amount numeric(10,2) check (app_fee_amount >= 0 and app_fee_amount <= 10000),
  app_fee_paid_on date,
  admin_fee_amount numeric(10,2) check (admin_fee_amount >= 0 and admin_fee_amount <= 10000),
  admin_fee_paid_on date,
  fee_receipt_no text check (char_length(fee_receipt_no) <= 60),
  -- 3 screening-criteria notice (LA RS 9:3258.1), before the fee is taken
  criteria_notice_given_on date,
  criteria_notice_method text check (criteria_notice_method in ('paper','email','online','in_person')),
  criteria_ack_on date,
  -- 4 ID (seen in person; the number is never typed)
  id_checked_on date,
  id_type text check (id_type in ('la_dl','other_dl','state_id','passport','military_id','other')),
  id_note text check (char_length(id_note) <= 300),
  -- 5 screening (stub: recorded result only)
  screening_vendor text check (char_length(screening_vendor) <= 80),
  screening_ordered_on date,
  screening_report_no text check (char_length(screening_report_no) <= 40),
  screening_done_on date,
  screening_recommendation text check (screening_recommendation in ('accept','conditional','decline','review','not_run')),
  screening_credit text check (screening_credit in ('meets','conditional','does_not_meet','not_checked')),
  screening_criminal text check (screening_criminal in ('meets','conditional','does_not_meet','not_checked')),
  screening_eviction text check (screening_eviction in ('meets','conditional','does_not_meet','not_checked')),
  screening_note text check (char_length(screening_note) <= 1000),
  -- 6 income / employment
  income_verified_on date,
  income_method text check (income_method in ('pay_stubs','employer_form','tax_returns','bank_statements_seen','screening_income','other')),
  income_meets_3x boolean,
  income_note text check (char_length(income_note) <= 500),
  -- 7 landlord references
  landlord_ref_on date,
  landlord_ref_result text check (landlord_ref_result in ('good','concerns','no_response','not_applicable')),
  landlord_ref_note text check (char_length(landlord_ref_note) <= 500),
  -- 8 decision + notices
  decision text check (decision in ('approved','approved_conditional','denied')),
  decided_on date,
  decision_reason text check (char_length(decision_reason) <= 1000),
  decision_used_report boolean,
  approval_notice_on date,
  adverse_action_on date,
  adverse_action_method text check (adverse_action_method in ('paper','email','mail','in_person')),
  -- 9 holding deposit (recorded only)
  holding_deposit_amount numeric(10,2) check (holding_deposit_amount >= 0 and holding_deposit_amount <= 100000),
  holding_deposit_on date,
  holding_deposit_note text check (char_length(holding_deposit_note) <= 300),
  -- 12 move-in charges (recorded only)
  security_deposit_amount numeric(10,2) check (security_deposit_amount >= 0 and security_deposit_amount <= 100000),
  security_deposit_on date,
  nonrefundable_amount numeric(10,2) check (nonrefundable_amount >= 0 and nonrefundable_amount <= 100000),
  first_month_amount numeric(10,2) check (first_month_amount >= 0 and first_month_amount <= 100000),
  first_month_on date,
  pet_fee_amount numeric(10,2) check (pet_fee_amount >= 0 and pet_fee_amount <= 100000),
  move_in_receipt_no text check (char_length(move_in_receipt_no) <= 60),
  -- 13 move-in inspection (Move-In Inventory & Condition form)
  inspection_on date,
  inspection_by text check (char_length(inspection_by) <= 80),
  inspection_returned_on date,
  inspection_items jsonb not null default '{}'::jsonb,
  inspection_note text check (char_length(inspection_note) <= 2000),
  -- 14 keys
  keys_given_on date,
  keys_count integer check (keys_count between 0 and 20),
  mailbox_keys_count integer check (mailbox_keys_count between 0 and 10),
  fobs_count integer check (fobs_count between 0 and 10),
  keys_note text check (char_length(keys_note) <= 300),
  -- 15 utilities
  electric_account text check (char_length(electric_account) <= 60),
  electric_start_on date,
  water_note text check (char_length(water_note) <= 200),
  utilities_note text check (char_length(utilities_note) <= 300),
  -- 16 renter's insurance
  insurance_company text check (char_length(insurance_company) <= 100),
  insurance_policy_no text check (char_length(insurance_policy_no) <= 60),
  insurance_expires_on date,
  insurance_additional_interest boolean,
  insurance_received_on date,
  -- other lease packet items
  rules_ack_on date,
  pet_agreement_on date,
  notes text check (char_length(notes) <= 2000),

  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists move_in_checklists_unit_idx on public.move_in_checklists(unit_id);
create index if not exists move_in_checklists_app_idx on public.move_in_checklists(application_id);
create index if not exists move_in_checklists_status_idx on public.move_in_checklists(status);

-- change log (who changed which fields, when)
create table if not exists public.move_in_checklist_events (
  id bigint generated always as identity primary key,
  checklist_id uuid not null references public.move_in_checklists(id) on delete cascade,
  at timestamptz not null default now(),
  actor_user uuid references auth.users(id) on delete set null default auth.uid(),
  event text not null check (event in ('created','updated')),
  changed text check (char_length(changed) <= 2000)
);
create index if not exists move_in_checklist_events_idx on public.move_in_checklist_events(checklist_id, at);

create or replace function public.move_in_checklists_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  new.applicant_name := btrim(new.applicant_name);
  if new.property_id is null then select id into new.property_id from public.properties where code = 'stone-creek'; end if;
  if public.looks_sensitive(concat_ws(' | ', new.applicant_name, new.applicant_phone, new.applicant_email, new.unit_label,
      new.showing_note, new.fee_receipt_no, new.id_note, new.screening_vendor, new.screening_report_no, new.screening_note,
      new.income_note, new.landlord_ref_note, new.decision_reason, new.holding_deposit_note, new.move_in_receipt_no,
      new.inspection_by, new.inspection_items::text, new.inspection_note, new.keys_note, new.electric_account, new.water_note,
      new.utilities_note, new.insurance_company, new.insurance_policy_no, new.notes)) then
    raise exception 'That looks like a Social Security, ID or card number. Do not type it here.' using errcode = '22023';
  end if;
  if new.inspection_items is null or jsonb_typeof(new.inspection_items) <> 'object' then new.inspection_items := '{}'::jsonb; end if;
  return new;
end $$;

create or replace function public.move_in_checklists_log() returns trigger language plpgsql security definer set search_path = '' as $$
declare ch text;
begin
  if tg_op = 'INSERT' then
    insert into public.move_in_checklist_events(checklist_id, event, changed) values (new.id, 'created', null);
  else
    select string_agg(o.key, ', ' order by o.key) into ch
      from jsonb_each(to_jsonb(old)) o join jsonb_each(to_jsonb(new)) n on n.key = o.key
     where o.value is distinct from n.value and o.key <> 'updated_at';
    if ch is not null then
      insert into public.move_in_checklist_events(checklist_id, event, changed) values (new.id, 'updated', left(ch, 2000));
    end if;
  end if;
  return new;
end $$;

drop trigger if exists move_in_checklists_updated on public.move_in_checklists;
create trigger move_in_checklists_updated before update on public.move_in_checklists for each row execute function public.set_updated_at();
drop trigger if exists move_in_checklists_guard_trg on public.move_in_checklists;
create trigger move_in_checklists_guard_trg before insert or update on public.move_in_checklists for each row execute function public.move_in_checklists_guard();
drop trigger if exists move_in_checklists_log_trg on public.move_in_checklists;
create trigger move_in_checklists_log_trg after insert or update on public.move_in_checklists for each row execute function public.move_in_checklists_log();

alter table public.move_in_checklists enable row level security;
alter table public.move_in_checklist_events enable row level security;
drop policy if exists move_in_checklists_staff on public.move_in_checklists;
create policy move_in_checklists_staff on public.move_in_checklists for all to authenticated
  using ((select public.is_staff(array['admin','manager']))) with check ((select public.is_staff(array['admin','manager'])));
drop policy if exists move_in_checklist_events_read on public.move_in_checklist_events;
create policy move_in_checklist_events_read on public.move_in_checklist_events for select to authenticated
  using ((select public.is_staff(array['admin','manager'])));
revoke all on public.move_in_checklists, public.move_in_checklist_events from anon, authenticated;
grant select, insert, update, delete on public.move_in_checklists to authenticated;
grant select on public.move_in_checklist_events to authenticated;
