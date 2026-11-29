-- Previsões combinadas com a Ana (29/11) para a Turma 1.
-- Roda depois de 20261129150000_previsao_das_etapas.sql (coluna forecast_label).
-- Grava nas DUAS versões de cada pilar: a publicada (o que a participante vê) e o
-- rascunho (o que o editor da Jornada mostra e publica depois). Casa pelo título.
-- "Next Level Lab" existe em dois meses: o mês desempata quando o título é igual.
-- Idempotente: rodar de novo não muda nada.

do $$
declare
  v_changed integer;
  v_missing text;
begin
  create temporary table previsao_turma1(title text, label text, month_number integer) on commit drop;
  insert into previsao_turma1(title, label, month_number) values
    ('Forward Reflection', 'até 10/12', null),
    ('Consolidação', 'até 11/12', null),
    ('Self Brand & Posicionamento', '14 a 23/12', null),
    ('Identity Session', '14 a 23/12', null),
    ('O Novo Profissional | Aula 1: a era da IA', 'semana de 04/01', null),
    ('O Novo Profissional | Aula 2: ChatGPT', 'semana de 04/01', null),
    ('O Novo Profissional | Aula 3: Claude', 'semana de 11/01', null),
    ('O Novo Profissional | Aula 4: Copilot', 'semana de 11/01', null),
    ('IA na Prática', 'semana de 18/01', null),
    ('AI & Productivity Session', '25 a 29/01', null),
    ('Tomada de Decisão Profissional', 'fevereiro', null),
    ('RISE Decision Room', 'fevereiro', null),
    ('1:1 Direção', 'fevereiro', null),
    ('RISE 90 START', 'março', null),
    ('Next Level Lab', 'março', 4),
    ('Competências do Próximo Nível', 'março', null),
    ('Consistência & Accountability', 'abril', null),
    ('RISE 90 CHECKPOINT', 'abril', null),
    ('Next Level Lab, Consistência', 'abril', null),
    ('Next Level Lab', 'abril', 5),
    ('Sustentar a Evolução', 'maio', null),
    ('RISE Board', 'maio', null),
    ('RISE 90 REVIEW', 'início de junho', null),
    ('RISE Closing', 'início de junho', null);

  with versions as (
    select p.current_published_version_id as id
    from public.journey_pillars p
    where p.current_published_version_id is not null
    union
    select v.id
    from public.journey_versions v
    where v.status = 'draft'
  )
  update public.journey_steps s
  set forecast_label = f.label
  from previsao_turma1 f
  where s.version_id in (select id from versions)
    and lower(btrim(regexp_replace(s.title, '\s+', ' ', 'g'))) = lower(f.title)
    and (f.month_number is null or s.month_number = f.month_number)
    and s.forecast_label is distinct from f.label;
  get diagnostics v_changed = row_count;
  raise notice 'Previsões gravadas: % etapa(s).', v_changed;

  select string_agg(distinct f.title, '; ')
  into v_missing
  from previsao_turma1 f
  where f.month_number is null
    and not exists (
      select 1 from public.journey_steps s
      join public.journey_pillars p on p.current_published_version_id = s.version_id
      where lower(btrim(regexp_replace(s.title, '\s+', ' ', 'g'))) = lower(f.title)
    );
  if v_missing is not null then
    raise notice 'Sem etapa publicada com este título (conferir no editor): %', v_missing;
  end if;
end $$;
