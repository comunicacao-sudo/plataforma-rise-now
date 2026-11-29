-- RISE 90 com mais visibilidade (Ana, 29/11).
-- 1) Check-in semanal de 1 minuto da participante (rise90_checkins).
-- 2) Data da última alteração em metas e marcos (updated_at), para o painel da mentora
--    saber quem está com o RISE 90 parado há 14 dias ou mais.

-- 1) Check-in semanal ---------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'rise90_checkin_mood'
  ) then
    create type public.rise90_checkin_mood as enum ('advanced', 'stalled', 'blocked');
  end if;
end $$;

create table if not exists public.rise90_checkins (
  id uuid primary key default gen_random_uuid(),
  enrollment_id uuid not null references public.enrollments(id) on delete cascade,
  author_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  mood public.rise90_checkin_mood not null,
  progress integer not null check (progress between 0 and 100 and progress % 5 = 0),
  next_step text check (next_step is null or char_length(next_step) <= 280),
  created_at timestamptz not null default now()
);

comment on table public.rise90_checkins is
  'Check-in semanal do RISE 90: como foi a semana, quanto do objetivo está concluído e o próximo passo.';

create index if not exists rise90_checkins_enrollment_created_idx
  on public.rise90_checkins(enrollment_id, created_at desc);
create index if not exists rise90_checkins_author_id_idx on public.rise90_checkins(author_id);

alter table public.rise90_checkins enable row level security;
revoke all on public.rise90_checkins from public, anon, authenticated;
grant select, insert on public.rise90_checkins to authenticated;
grant all on public.rise90_checkins to service_role;

-- Mesmas regras das metas do RISE 90: a participante lê e grava os próprios check-ins;
-- mentoras e administração leem. Ninguém edita nem apaga pelo app.
drop policy if exists "read rise90 checkins" on public.rise90_checkins;
create policy "read rise90 checkins" on public.rise90_checkins
  for select to authenticated
  using ((select private.can_access_enrollment(enrollment_id)) or (select private.is_staff()));

drop policy if exists "mentee inserts own rise90 checkin" on public.rise90_checkins;
create policy "mentee inserts own rise90 checkin" on public.rise90_checkins
  for insert to authenticated
  with check (
    author_id = (select auth.uid())
    and (select private.is_enrollment_mentee(enrollment_id))
  );

drop policy if exists "approved account required" on public.rise90_checkins;
create policy "approved account required" on public.rise90_checkins
  as restrictive for all to authenticated
  using ((select private.has_platform_access()))
  with check ((select private.has_platform_access()));

-- 2) Última alteração em metas e marcos ----------------------------------------------
alter table public.rise90_goals add column if not exists updated_at timestamptz;
update public.rise90_goals set updated_at = created_at where updated_at is null;
alter table public.rise90_goals alter column updated_at set default now();
alter table public.rise90_goals alter column updated_at set not null;

alter table public.rise90_milestones add column if not exists updated_at timestamptz;
update public.rise90_milestones set updated_at = created_at where updated_at is null;
alter table public.rise90_milestones alter column updated_at set default now();
alter table public.rise90_milestones alter column updated_at set not null;

create or replace function private.touch_rise90_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists touch_rise90_goals_updated_at on public.rise90_goals;
create trigger touch_rise90_goals_updated_at
  before update on public.rise90_goals
  for each row when (old.* is distinct from new.*)
  execute function private.touch_rise90_updated_at();

drop trigger if exists touch_rise90_milestones_updated_at on public.rise90_milestones;
create trigger touch_rise90_milestones_updated_at
  before update on public.rise90_milestones
  for each row when (old.* is distinct from new.*)
  execute function private.touch_rise90_updated_at();
