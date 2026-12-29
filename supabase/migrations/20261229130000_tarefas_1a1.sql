-- Tarefas combinadas no 1:1 (plano 2026-12-29-pendencias-rastreio-disparo-rise, etapa 5),
-- no molde da company_task do Clube. A equipe cria; a tarefa vencida vira pendência
-- (vence no dia seguinte ao prazo). A participante dá baixa nas dela pela plataforma
-- (e, na etapa 6, pelo WhatsApp). Ninguém apaga: "remover" só preenche deleted_at.
create table if not exists public.mentee_tasks (
  id uuid primary key default gen_random_uuid(),
  enrollment_id uuid not null references public.enrollments(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  due_date date,
  responsible text not null default 'mentorada' check (responsible in ('mentorada', 'equipe')),
  meeting_id uuid references public.meetings(id) on delete set null,
  done_at timestamptz,
  done_by uuid references public.profiles(id) on delete set null,
  done_channel text check (done_channel is null or done_channel in ('plataforma', 'whatsapp', 'equipe')),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

comment on table public.mentee_tasks is
  'Tarefas combinadas no 1:1. Vencida = pendência. Lidas e gravadas pelo rise-backend (service role).';

create index if not exists mentee_tasks_enrollment_idx
  on public.mentee_tasks (enrollment_id)
  where deleted_at is null;

alter table public.mentee_tasks enable row level security;

drop policy if exists mentee_tasks_read on public.mentee_tasks;
create policy mentee_tasks_read on public.mentee_tasks
  for select to authenticated
  using (deleted_at is null and (public.is_enrollment_mentee(enrollment_id) or public.is_staff()));

revoke all on public.mentee_tasks from anon;
grant select on public.mentee_tasks to authenticated;
grant all on public.mentee_tasks to service_role;
