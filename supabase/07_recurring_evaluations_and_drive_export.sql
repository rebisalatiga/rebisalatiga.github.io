-- SIGAP PMII FEBI — siklus evaluasi berulang, kebijakan RLS submit, dan metadata arsip Drive.
-- Snapshot perubahan yang sudah diterapkan pada project Supabase produksi.

begin;

alter table public.evaluations
  add column if not exists evaluation_cycle text not null default 'monthly',
  add column if not exists evaluation_month date default (date_trunc('month', current_date)::date),
  add column if not exists drive_file_url text,
  add column if not exists drive_exported_at timestamptz,
  add column if not exists final_score numeric(5,2);

alter table public.evaluations drop constraint if exists evaluations_cycle_month_check;
alter table public.evaluations add constraint evaluations_cycle_month_check check (
  (evaluation_cycle='monthly' and evaluation_month is not null and evaluation_month=date_trunc('month',evaluation_month)::date)
  or (evaluation_cycle in ('midterm','full_period') and evaluation_month is null)
);
alter table public.evaluation_scores add column if not exists notes text;
alter table public.evaluation_scores alter column notes set not null;
alter table public.evaluation_scores drop constraint if exists evaluation_scores_notes_required_check;
alter table public.evaluation_scores add constraint evaluation_scores_notes_required_check check (char_length(btrim(notes)) >= 3);

-- Hilangkan pembatasan satu penilaian per target untuk seluruh periode.
alter table public.evaluations drop constraint if exists evaluations_period_id_evaluator_membership_id_subject_membe_key;
drop index if exists public.evaluations_unique_unit_subject_per_evaluator;

-- Bulanan: satu kali per bulan, evaluator, dan sasaran.
create unique index if not exists evaluations_monthly_membership_unique on public.evaluations(period_id,evaluator_membership_id,subject_membership_id,evaluation_month) where evaluation_cycle='monthly' and subject_membership_id is not null;
create unique index if not exists evaluations_monthly_roster_unique on public.evaluations(period_id,evaluator_membership_id,subject_roster_id,evaluation_month) where evaluation_cycle='monthly' and subject_roster_id is not null;
create unique index if not exists evaluations_monthly_unit_unique on public.evaluations(period_id,evaluator_membership_id,subject_unit_id,evaluation_month) where evaluation_cycle='monthly' and subject_unit_id is not null;

-- Tengah periode dan seluruh periode: masing-masing satu kali per evaluator dan sasaran.
create unique index if not exists evaluations_midterm_membership_unique on public.evaluations(period_id,evaluator_membership_id,subject_membership_id) where evaluation_cycle='midterm' and subject_membership_id is not null;
create unique index if not exists evaluations_midterm_roster_unique on public.evaluations(period_id,evaluator_membership_id,subject_roster_id) where evaluation_cycle='midterm' and subject_roster_id is not null;
create unique index if not exists evaluations_midterm_unit_unique on public.evaluations(period_id,evaluator_membership_id,subject_unit_id) where evaluation_cycle='midterm' and subject_unit_id is not null;
create unique index if not exists evaluations_full_membership_unique on public.evaluations(period_id,evaluator_membership_id,subject_membership_id) where evaluation_cycle='full_period' and subject_membership_id is not null;
create unique index if not exists evaluations_full_roster_unique on public.evaluations(period_id,evaluator_membership_id,subject_roster_id) where evaluation_cycle='full_period' and subject_roster_id is not null;
create unique index if not exists evaluations_full_unit_unique on public.evaluations(period_id,evaluator_membership_id,subject_unit_id) where evaluation_cycle='full_period' and subject_unit_id is not null;

-- Validasi hak pengirim dan sasaran dilakukan di fungsi privat SECURITY DEFINER,
-- sehingga pemeriksaan subquery tidak terhalang kebijakan SELECT atas tabel referensi.
create or replace function private.can_submit_evaluation(p_period_id uuid,p_evaluator_membership_id uuid,p_subject_membership_id uuid,p_subject_roster_id uuid,p_subject_unit_id uuid)
returns boolean language sql stable security definer set search_path=''
as $function$
 select num_nonnulls(p_subject_membership_id,p_subject_roster_id,p_subject_unit_id)=1
 and exists(select 1 from public.evaluation_periods ep where ep.id=p_period_id and ep.status='active'::public.period_status)
 and exists(
   select 1 from public.memberships evaluator
   join public.profiles actor_profile on actor_profile.id=evaluator.user_id
   where evaluator.id=p_evaluator_membership_id
    and evaluator.user_id=(select auth.uid())
    and evaluator.status='active'::public.membership_status
    and actor_profile.account_status='active'::public.account_status
    and (evaluator.period_id=p_period_id or (evaluator.role='admin'::public.app_role and evaluator.period_id is null and private.is_system_admin()))
 )
 and (
   (p_subject_membership_id is not null and exists(select 1 from public.memberships subject where subject.id=p_subject_membership_id and subject.period_id=p_period_id and subject.status='active'::public.membership_status) and private.can_evaluate(p_subject_membership_id))
   or (p_subject_roster_id is not null and exists(select 1 from public.member_roster r where r.id=p_subject_roster_id and r.period_id=p_period_id and r.is_active=true) and private.can_evaluate_roster(p_subject_roster_id))
   or (p_subject_unit_id is not null and private.can_evaluate_unit(p_subject_unit_id))
 );
$function$;

create or replace function private.can_update_evaluation(p_evaluation_id uuid)
returns boolean language sql stable security definer set search_path=''
as $function$
 select exists(
  select 1 from public.evaluations e
  join public.memberships evaluator on evaluator.id=e.evaluator_membership_id
  join public.profiles actor_profile on actor_profile.id=evaluator.user_id
  where e.id=p_evaluation_id and e.status='draft'::public.evaluation_status
   and evaluator.user_id=(select auth.uid())
   and evaluator.status='active'::public.membership_status
   and actor_profile.account_status='active'::public.account_status
 );
$function$;

create or replace function private.can_write_evaluation_scores(p_evaluation_id uuid)
returns boolean language sql stable security definer set search_path=''
as $function$
 select exists(
  select 1 from public.evaluations e
  join public.memberships evaluator on evaluator.id=e.evaluator_membership_id
  join public.profiles actor_profile on actor_profile.id=evaluator.user_id
  where e.id=p_evaluation_id and e.status='draft'::public.evaluation_status
   and evaluator.user_id=(select auth.uid())
   and evaluator.status='active'::public.membership_status
   and actor_profile.account_status='active'::public.account_status
 );
$function$;

revoke all on function private.can_submit_evaluation(uuid,uuid,uuid,uuid,uuid) from public;
revoke all on function private.can_update_evaluation(uuid) from public;
revoke all on function private.can_write_evaluation_scores(uuid) from public;
grant execute on function private.can_submit_evaluation(uuid,uuid,uuid,uuid,uuid) to authenticated;
grant execute on function private.can_update_evaluation(uuid) to authenticated;
grant execute on function private.can_write_evaluation_scores(uuid) to authenticated;

drop policy if exists evaluations_insert_authorized on public.evaluations;
create policy evaluations_insert_authorized on public.evaluations for insert to authenticated
with check(status='draft'::public.evaluation_status and private.can_submit_evaluation(period_id,evaluator_membership_id,subject_membership_id,subject_roster_id,subject_unit_id));
drop policy if exists evaluations_update_evaluator_or_admin on public.evaluations;
create policy evaluations_update_evaluator_or_admin on public.evaluations for update to authenticated
using(private.is_system_admin() or private.can_update_evaluation(id))
with check(private.is_system_admin() or (status=any(array['draft'::public.evaluation_status,'submitted'::public.evaluation_status]) and private.can_submit_evaluation(period_id,evaluator_membership_id,subject_membership_id,subject_roster_id,subject_unit_id)));

drop policy if exists evaluation_scores_insert_draft on public.evaluation_scores;
create policy evaluation_scores_insert_draft on public.evaluation_scores for insert to authenticated with check(private.can_write_evaluation_scores(evaluation_id));
drop policy if exists evaluation_scores_update_draft on public.evaluation_scores;
create policy evaluation_scores_update_draft on public.evaluation_scores for update to authenticated using(private.can_write_evaluation_scores(evaluation_id)) with check(private.can_write_evaluation_scores(evaluation_id));
drop policy if exists evaluation_scores_delete_draft on public.evaluation_scores;
create policy evaluation_scores_delete_draft on public.evaluation_scores for delete to authenticated using(private.can_write_evaluation_scores(evaluation_id));

commit;
