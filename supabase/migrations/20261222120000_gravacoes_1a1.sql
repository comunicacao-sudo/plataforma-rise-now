-- Gravações do 1:1 → resumo para a equipe (plano 2026-12-22-plataforma-rise-gravacoes-1a1-devolutiva, Fase 1).
-- Aditiva: só cria tabelas novas. Nada aqui aparece para a mentorada.

create table if not exists public.meeting_transcripts (
  id uuid primary key default gen_random_uuid(),
  -- id do arquivo no Drive ou "manual:<uuid>" para transcrição colada pela equipe.
  source_ref text not null unique,
  source text not null default 'drive' check (source in ('drive', 'manual')),
  title text not null default '',
  -- Mentora em cujo Drive o arquivo foi achado (ou quem colou).
  mentor_user_id uuid references public.profiles(id) on delete set null,
  enrollment_id uuid references public.enrollments(id) on delete set null,
  meeting_id uuid references public.meetings(id) on delete set null,
  recorded_at timestamptz,
  text text not null default '',
  status text not null default 'nova'
    check (status in ('nova', 'resumindo', 'resumida', 'sem_mentorada', 'ignorada', 'erro')),
  summary jsonb,
  ai_response_id text,
  note text,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.meeting_transcripts is
  'Transcrições dos 1:1 (Drive das mentoras ou coladas) e o resumo da IA. Só a equipe RISE lê.';

create index if not exists meeting_transcripts_status_idx
  on public.meeting_transcripts (status, updated_at);
create index if not exists meeting_transcripts_meeting_idx
  on public.meeting_transcripts (meeting_id);
create index if not exists meeting_transcripts_enrollment_idx
  on public.meeting_transcripts (enrollment_id, recorded_at desc);

alter table public.meeting_transcripts enable row level security;

drop policy if exists meeting_transcripts_staff_read on public.meeting_transcripts;
create policy meeting_transcripts_staff_read on public.meeting_transcripts
  for select to authenticated
  using (public.is_staff());

revoke all on public.meeting_transcripts from anon;

-- Última leitura do Drive (uma linha só), para a tela da equipe e para não ler o Drive a cada rodada.
create table if not exists public.meeting_transcript_scans (
  id smallint primary key default 1 check (id = 1),
  last_scan_at timestamptz,
  last_result jsonb,
  updated_at timestamptz not null default now()
);

alter table public.meeting_transcript_scans enable row level security;

drop policy if exists meeting_transcript_scans_staff_read on public.meeting_transcript_scans;
create policy meeting_transcript_scans_staff_read on public.meeting_transcript_scans
  for select to authenticated
  using (public.is_staff());

revoke all on public.meeting_transcript_scans from anon;
