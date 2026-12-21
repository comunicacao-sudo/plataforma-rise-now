-- Período do 1:1 calculado automaticamente (Ana, 21/12), no mesmo modelo do Clube.
--
-- Regra: quando a participante conclui a etapa que vem logo antes do próximo 1:1
-- da jornada dela, abre um período de 14 dias (último dia incluso) para marcar esse 1:1.
-- Um período por participante por etapa de 1:1; abrir de novo não muda nada.
--
-- Avisos no sino (notifications), só enquanto o 1:1 não está marcado nem concluído:
--   aberto  → no dia em que o período abre;
--   meio    → quando faltam 7 dias;
--   fim     → quando faltam 2 dias (ou menos).
-- Cada aviso sai uma vez por período (coluna notified).
--
-- O período não bloqueia a agenda: marcar fora dele continua possível. Ele dá o prazo,
-- avisa a participante e substitui a previsão escrita à mão ("Previsto: ...") na tela.
--
-- Roda pelo rise-cron (a cada 10 min) via public.refresh_one_to_one_windows().

create table if not exists public.one_to_one_windows (
  id uuid primary key default gen_random_uuid(),
  enrollment_id uuid not null references public.enrollments(id) on delete cascade,
  step_key uuid not null,
  trigger_step_key uuid,
  opens_on date not null,
  closes_on date not null,
  source text not null default 'entrega' check (source in ('entrega', 'retroativo', 'mentora')),
  notified text[] not null default '{}',
  extended_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (enrollment_id, step_key),
  constraint one_to_one_windows_dates check (closes_on >= opens_on)
);

comment on table public.one_to_one_windows is
  'Período para marcar cada 1:1 da jornada: abre quando a etapa anterior é concluída e dura 14 dias.';

create index if not exists one_to_one_windows_open_idx
  on public.one_to_one_windows (closes_on, opens_on);

alter table public.one_to_one_windows enable row level security;

drop policy if exists one_to_one_windows_read on public.one_to_one_windows;
create policy one_to_one_windows_read on public.one_to_one_windows
  for select to authenticated
  using (public.is_enrollment_mentee(enrollment_id) or public.is_staff());

revoke all on public.one_to_one_windows from anon;
grant select on public.one_to_one_windows to authenticated;
grant all on public.one_to_one_windows to service_role;

-- Abre os períodos que faltam e envia os avisos do dia. Devolve quantos de cada.
create or replace function public.refresh_one_to_one_windows()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'America/Sao_Paulo')::date;
  v_opened integer := 0;
  v_notified integer := 0;
  w record;
  v_left integer;
  v_kind text;
  v_title text;
  v_body text;
  v_until text;
begin
  -- 1) Abrir: próximo 1:1 pendente de cada matrícula ativa, cuja etapa anterior
  --    (na ordem da jornada dela) já está concluída, sem período e sem encontro.
  with ordered as (
    select e.id as enrollment_id, s.stable_key,
           row_number() over (partition by e.id order by jp.position, s.position) as rn
      from public.enrollments e
      join public.journey_pillars jp on jp.program_id = e.program_id
      left join public.enrollment_journey_versions ejv
        on ejv.enrollment_id = e.id and ejv.pillar_id = jp.id
      join public.journey_versions v
        on v.id = coalesce(ejv.version_id, jp.current_published_version_id)
       and v.status in ('published', 'archived')
      join public.journey_steps s
        on s.version_id = v.id
       and s.archived_at is null
     where e.status = 'ativa'
       and (
         s.access_scope = 'general'
         or (s.access_scope = 'cohort' and s.cohort_id = e.cohort_id)
         or (s.access_scope = 'mentee' and s.mentee_id = e.mentee_id)
       )
  ),
  next_one as (
    select e.id as enrollment_id, private.next_individual_step(e.id) as step_key
      from public.enrollments e
     where e.status = 'ativa'
  ),
  candidates as (
    select n.enrollment_id, n.step_key, prev.stable_key as trigger_step_key, pr.completed_at
      from next_one n
      join ordered cur on cur.enrollment_id = n.enrollment_id and cur.stable_key = n.step_key
      join ordered prev on prev.enrollment_id = n.enrollment_id and prev.rn = cur.rn - 1
      join public.journey_step_progress pr
        on pr.enrollment_id = n.enrollment_id
       and pr.step_key = prev.stable_key
       and pr.status = 'completed'
     where n.step_key is not null
       and not exists (
         select 1 from public.one_to_one_windows x
          where x.enrollment_id = n.enrollment_id and x.step_key = n.step_key
       )
       and not exists (
         select 1 from public.meetings m
          where m.deleted_at is null
            and m.enrollment_id = n.enrollment_id
            and m.journey_step_key = n.step_key
       )
  )
  insert into public.one_to_one_windows (enrollment_id, step_key, trigger_step_key, opens_on, closes_on, source)
  select c.enrollment_id, c.step_key, c.trigger_step_key, v_today, v_today + 14,
         case when coalesce(c.completed_at, now()) < now() - interval '2 days'
              then 'retroativo' else 'entrega' end
    from candidates c
  on conflict (enrollment_id, step_key) do nothing;
  get diagnostics v_opened = row_count;

  -- 2) Avisar: períodos abertos hoje, com 1:1 ainda não marcado nem concluído.
  for w in
    select ow.id, ow.closes_on, ow.notified, e.mentee_id,
           coalesce((
             select s.title
               from public.journey_steps s
              where s.stable_key = ow.step_key
              order by s.created_at desc
              limit 1
           ), '1:1') as step_title
      from public.one_to_one_windows ow
      join public.enrollments e on e.id = ow.enrollment_id and e.status = 'ativa'
     where v_today between ow.opens_on and ow.closes_on
       and not exists (
         select 1 from public.meetings m
          where m.deleted_at is null
            and m.enrollment_id = ow.enrollment_id
            and m.journey_step_key = ow.step_key
       )
       and not exists (
         select 1 from public.journey_step_progress pr
          where pr.enrollment_id = ow.enrollment_id
            and pr.step_key = ow.step_key
            and pr.status = 'completed'
       )
  loop
    v_left := w.closes_on - v_today;
    v_until := to_char(w.closes_on, 'DD/MM');
    v_kind := null;
    if not ('aberto' = any(w.notified)) then
      v_kind := 'aberto';
      v_title := 'Seu 1:1 está liberado: ' || w.step_title;
      v_body := 'Você pode marcar até ' || v_until || '. Escolha um horário na Agenda.';
    elsif v_left <= 2 and not ('fim' = any(w.notified)) then
      v_kind := 'fim';
      v_title := 'Últimos dias para marcar seu 1:1';
      v_body := case
        when v_left = 0 then 'Hoje é o último dia para marcar ' || w.step_title || '.'
        when v_left = 1 then 'Falta 1 dia para marcar ' || w.step_title || ' (até ' || v_until || ').'
        else 'Faltam ' || v_left || ' dias para marcar ' || w.step_title || ' (até ' || v_until || ').'
      end;
    elsif v_left <= 7 and not ('meio' = any(w.notified)) then
      v_kind := 'meio';
      v_title := 'Lembrete: marque seu 1:1';
      v_body := 'Faltam ' || v_left || ' dias para marcar ' || w.step_title || ' (até ' || v_until || ').';
    end if;

    if v_kind is not null then
      insert into public.notifications (user_id, type, title, body, link)
      values (w.mentee_id, 'one_to_one_window', v_title, v_body, 'agenda');
      -- Quem já passou de um marco não recebe o aviso anterior atrasado.
      update public.one_to_one_windows
         set notified = (
               select array_agg(distinct k)
                 from unnest(
                   notified
                   || array[v_kind]
                   || case when v_left <= 7 then array['meio'] else array[]::text[] end
                   || case when v_left <= 2 then array['fim'] else array[]::text[] end
                 ) k
             ),
             updated_at = now()
       where id = w.id;
      v_notified := v_notified + 1;
    end if;
  end loop;

  return jsonb_build_object('opened', v_opened, 'notified', v_notified);
end $$;

revoke all on function public.refresh_one_to_one_windows() from public, anon, authenticated;
grant execute on function public.refresh_one_to_one_windows() to service_role;
