-- Pendências dispensadas (Ana, 29/12: "editar o que irei manter pra ser feito e o que não").
-- A equipe marca uma pendência como "não cobrar": só para uma participante (enrollment_id)
-- ou para todas (enrollment_id nulo; vale para aula, questionário e etapa, que têm a mesma
-- chave para todo mundo). Dispensada some do "Para resolver", de "Minhas pendências" e da
-- cobrança da data X. "Voltar a cobrar" só preenche restored_at: nada é apagado.
create table if not exists public.pending_dismissals (
  id uuid primary key default gen_random_uuid(),
  enrollment_id uuid references public.enrollments(id) on delete cascade,
  pending_key text not null check (char_length(pending_key) between 1 and 200),
  dismissed_by uuid references public.profiles(id) on delete set null,
  dismissed_at timestamptz not null default now(),
  restored_by uuid references public.profiles(id) on delete set null,
  restored_at timestamptz
);

comment on table public.pending_dismissals is
  'Pendências que a equipe decidiu não cobrar (por participante ou para todas). Lidas e gravadas pelo rise-backend.';

create unique index if not exists pending_dismissals_active_idx
  on public.pending_dismissals (
    coalesce(enrollment_id, '00000000-0000-0000-0000-000000000000'::uuid),
    pending_key
  )
  where restored_at is null;

alter table public.pending_dismissals enable row level security;

drop policy if exists pending_dismissals_staff_read on public.pending_dismissals;
create policy pending_dismissals_staff_read on public.pending_dismissals
  for select to authenticated
  using (public.is_staff());

revoke all on public.pending_dismissals from anon;
grant select on public.pending_dismissals to authenticated;
grant all on public.pending_dismissals to service_role;
