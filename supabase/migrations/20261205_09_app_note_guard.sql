-- Stage 3h: reject SSN/card-like numbers in the staff decision note on applications (UI test found it was not checked).
create or replace function public.applications_note_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.decision_note is distinct from old.decision_note and public.looks_sensitive(new.decision_note) then
    raise exception 'Sensitive number detected (SSN or card-like). Rejected.' using errcode = '22023';
  end if;
  return new;
end $$;
revoke execute on function public.applications_note_guard() from public, anon, authenticated;
drop trigger if exists applications_note_guard_trg on public.applications;
create trigger applications_note_guard_trg before update of decision_note on public.applications
  for each row execute function public.applications_note_guard();
