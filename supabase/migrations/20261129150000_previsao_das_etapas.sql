-- Previsão de data por etapa da jornada (Ana, 29/11).
-- A mentora escreve no editor da Jornada o período previsto ("14 a 23/12"); a plataforma
-- mostra "Previsto: 14 a 23/12" enquanto não houver encontro marcado na Agenda.
--
-- A jornada é versionada (rascunho x publicada). Para a previsão não se perder:
-- 1) salvar o rascunho grava forecast_label (e preserva o valor quando um app antigo,
--    que ainda não conhece o campo, salva sem ele);
-- 2) publicar leva forecast_label para o novo rascunho criado na publicação.
-- As funções antigas (private.apply_journey_draft e private.publish_journey_draft) não
-- foram reescritas: os passos novos rodam logo depois delas, na mesma transação.
-- A restauração de etapa pela lixeira já copia a linha inteira (jsonb_populate_record).

alter table public.journey_steps add column if not exists forecast_label text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'journey_steps_forecast_label_length'
      and conrelid = 'public.journey_steps'::regclass
  ) then
    alter table public.journey_steps
      add constraint journey_steps_forecast_label_length
      check (forecast_label is null or char_length(forecast_label) between 1 and 60);
  end if;
end $$;

comment on column public.journey_steps.forecast_label is
  'Previsão de data escrita pela mentora (ex.: "14 a 23/12"). A tela mostra "Previsto: ..." quando não há data marcada.';

-- 1) Salvar rascunho: mesma função de 20261109130310, com a previsão aplicada no fim.
create or replace function private.save_protected_journey_draft(p_pillar_id uuid,p_expected_revision integer,p_steps jsonb,p_proof_hash text)
returns integer language plpgsql security definer set search_path='' as $$
declare v_version_id uuid; removed public.journey_steps; has_removed boolean; session_id uuid;
  v_previous jsonb; v_revision integer;
begin
 if not public.can_manage_journey_pillar(p_pillar_id) then raise exception 'Acesso restrito ao pilar.'; end if;
 select id into v_version_id from public.journey_versions where pillar_id=p_pillar_id and status='draft' for update;
 if v_version_id is null then raise exception 'Rascunho não encontrado.'; end if;
 select exists(select 1 from public.journey_steps s where s.version_id=v_version_id
   and not exists(select 1 from jsonb_array_elements(coalesce(p_steps,'[]')) x where x->>'stableKey'=s.stable_key::text))
 into has_removed;
 if has_removed then
   session_id:=(auth.jwt()->>'session_id')::uuid;
   perform private.consume_protected_proof(auth.uid(),session_id,'draft',p_pillar_id,'delete',p_proof_hash);
   for removed in select * from public.journey_steps s where s.version_id=v_version_id
    and not exists(select 1 from jsonb_array_elements(coalesce(p_steps,'[]')) x where x->>'stableKey'=s.stable_key::text)
   loop
     insert into public.admin_trash(resource_type,resource_id,label,snapshot,deleted_by)
     values('draft_step',removed.stable_key,removed.title,
       jsonb_build_object('row',to_jsonb(removed),'pillarId',p_pillar_id),auth.uid());
   end loop;
 end if;
 -- O rascunho é regravado do zero; guarda as previsões atuais antes.
 select coalesce(jsonb_object_agg(s.stable_key::text, s.forecast_label), '{}'::jsonb)
 into v_previous
 from public.journey_steps s
 where s.version_id=v_version_id and s.forecast_label is not null;
 v_revision := private.apply_journey_draft(p_pillar_id,p_expected_revision,p_steps);
 update public.journey_steps s
 set forecast_label = case
   when x ? 'forecastLabel' then nullif(btrim(left(btrim(regexp_replace(coalesce(x->>'forecastLabel',''),'\s+',' ','g')),60)),'')
   else v_previous->>(s.stable_key::text)
 end
 from jsonb_array_elements(coalesce(p_steps,'[]')) x
 where s.version_id=v_version_id and s.stable_key::text = x->>'stableKey';
 return v_revision;
end $$;

-- 2) Publicar: a publicação transforma o rascunho na versão publicada (que mantém a
-- previsão) e cria um rascunho novo copiando as colunas conhecidas. Este passo leva a
-- previsão da versão publicada para o rascunho novo.
create or replace function private.carry_journey_forecasts(p_pillar_id uuid, p_published_version uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
 if not public.can_manage_journey_pillar(p_pillar_id) then raise exception 'Acesso restrito ao pilar.'; end if;
 update public.journey_steps d
 set forecast_label = p.forecast_label
 from public.journey_steps p, public.journey_versions v
 where v.pillar_id = p_pillar_id and v.status = 'draft' and d.version_id = v.id
   and p.version_id = p_published_version and p.stable_key = d.stable_key
   and d.forecast_label is distinct from p.forecast_label;
end $$;

create or replace function public.publish_journey_draft(
  p_pillar_id uuid,
  p_expected_revision integer,
  p_apply_active boolean default false
)
returns uuid language plpgsql volatile security invoker set search_path='' as $$
declare v_published uuid;
begin
 v_published := private.publish_journey_draft(p_pillar_id, p_expected_revision, p_apply_active);
 perform private.carry_journey_forecasts(p_pillar_id, v_published);
 return v_published;
end $$;

revoke all on function private.carry_journey_forecasts(uuid,uuid) from public,anon;
grant execute on function private.carry_journey_forecasts(uuid,uuid) to authenticated,service_role;
revoke all on function public.publish_journey_draft(uuid,integer,boolean) from public,anon;
grant execute on function public.publish_journey_draft(uuid,integer,boolean) to authenticated,service_role;
revoke all on function private.save_protected_journey_draft(uuid,integer,jsonb,text) from public,anon;
grant execute on function private.save_protected_journey_draft(uuid,integer,jsonb,text) to authenticated,service_role;
