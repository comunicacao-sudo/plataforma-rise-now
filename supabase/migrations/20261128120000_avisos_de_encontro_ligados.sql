-- Auditoria 3 (27/11), F6 e F7: avisos de encontro órfãos.
--
-- Antes: o aviso "Novo encontro: X" não guardava QUAL encontro avisou. Quando o
-- encontro era apagado ou cancelado, o aviso ficava para sempre (a mentorada via
-- "1:1 em 30/11" sem nada na Agenda, um "1:1 teste" e duas "Aula 03").
--
-- Agora:
--   1. o aviso guarda meeting_id; apagar o encontro de vez apaga o aviso (cascade);
--   2. cancelar (deleted_at preenchido) troca "Novo encontro" por "Encontro cancelado"
--      para quem ainda não leu, e tira o aviso de quem já leu;
--   3. avisos antigos são ligados ao encontro pelo título + data; os que não têm
--      encontro ativo correspondente são removidos (decisão da Ana, 27/11: "sim").
--
-- CONFERIR ANTES: a definição em produção de notify_meeting_audience e on_attendee_added
-- tem que ser a mesma do repositório (select pg_get_functiondef(...)). Se mudou no painel,
-- ajustar esta migration antes de aplicar.
--
-- PRÉVIA (rodar ANTES, só leitura) — lista o que o passo 3 vai remover:
--   select n.user_id, n.title, n.body, n.created_at
--   from public.notifications n
--   where n.type = 'meeting' and n.title like 'Novo encontro: %' and not exists (
--     select 1 from public.meetings m
--     where m.deleted_at is null
--       and n.title = 'Novo encontro: ' || m.title
--       and n.body = to_char(m.scheduled_at at time zone 'America/Sao_Paulo', 'DD/MM "às" HH24:MI'))
--   order by n.created_at;

alter table public.notifications
  add column if not exists meeting_id uuid references public.meetings(id) on delete cascade;
create index if not exists notifications_meeting_id_idx on public.notifications (meeting_id);

-- 1. Novos avisos já nascem ligados ao encontro.
create or replace function public.notify_meeting_audience(_meeting_id uuid, _type text, _title text, _body text)
returns void language plpgsql security definer set search_path = public as $$
declare m public.meetings%rowtype;
begin
  select * into m from public.meetings where id = _meeting_id;
  if m.id is null then return; end if;
  insert into public.notifications (user_id, type, title, body, link, meeting_id)
  select distinct e.mentee_id, _type, _title, _body, 'agenda', m.id
  from public.enrollments e
  where e.status = 'ativa' and (
    m.audience = 'all'
    or (m.audience = 'cohort' and e.cohort_id = m.cohort_id)
    or e.id = m.enrollment_id
    or exists (select 1 from public.meeting_attendees a where a.meeting_id = m.id and a.enrollment_id = e.id));
end; $$;

create or replace function public.on_attendee_added() returns trigger
language plpgsql security definer set search_path = public as $$
declare m public.meetings%rowtype;
begin
  select * into m from public.meetings where id = new.meeting_id;
  insert into public.notifications (user_id, type, title, body, link, meeting_id)
  select e.mentee_id, 'meeting', 'Novo encontro: ' || m.title,
    to_char(m.scheduled_at at time zone 'America/Sao_Paulo', 'DD/MM "às" HH24:MI'), 'agenda', m.id
  from public.enrollments e where e.id = new.enrollment_id;
  return new;
end; $$;

-- 2. Cancelado (apagado com deleted_at): avisa quem não leu, limpa de quem já leu.
create or replace function public.on_meeting_cancelled() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.deleted_at is null and new.deleted_at is not null then
    update public.notifications
      set title = 'Encontro cancelado: ' || new.title, type = 'meeting_cancelled'
      where meeting_id = new.id and type = 'meeting' and read_at is null;
    delete from public.notifications
      where meeting_id = new.id and type = 'meeting' and read_at is not null;
  end if;
  return new;
end; $$;
drop trigger if exists meetings_cancel_notify on public.meetings;
create trigger meetings_cancel_notify after update of deleted_at on public.meetings
  for each row execute function public.on_meeting_cancelled();

-- 3. Avisos antigos: liga ao encontro ativo correspondente; remove os órfãos.
update public.notifications n
  set meeting_id = m.id
  from public.meetings m
  where n.type = 'meeting' and n.meeting_id is null and m.deleted_at is null
    and n.title = 'Novo encontro: ' || m.title
    and n.body = to_char(m.scheduled_at at time zone 'America/Sao_Paulo', 'DD/MM "às" HH24:MI');

delete from public.notifications n
  where n.type = 'meeting' and n.meeting_id is null
    and n.title like 'Novo encontro: %'; -- 'Você foi indicada para: …' (aviso da mentora) fica

-- Mesmo endurecimento das demais funções de gatilho (0019): só o sistema executa.
revoke execute on function public.on_meeting_cancelled() from public, anon, authenticated;
grant execute on function public.on_meeting_cancelled() to service_role;
