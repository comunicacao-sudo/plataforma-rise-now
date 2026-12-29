-- Rastreio do canal (plano 2026-12-29-pendencias-rastreio-disparo-rise, etapa 4).
-- Cada registro de auditoria passa a dizer por onde a ação veio (plataforma, WhatsApp ou equipe)
-- e de qual participante ela trata. Só acrescenta colunas: nada existente muda.
-- Não há trava de UPDATE/DELETE aqui: a anonimização da LGPD (exclusão de conta) atualiza o
-- audit_log. A trava fica para as tabelas novas do disparo (etapa 6).
alter table public.audit_log
  add column if not exists channel text
    check (channel is null or channel in ('plataforma', 'whatsapp', 'equipe')),
  add column if not exists subject_enrollment_id uuid
    references public.enrollments(id) on delete set null;

create index if not exists audit_log_subject_enrollment_idx
  on public.audit_log (subject_enrollment_id, created_at desc)
  where subject_enrollment_id is not null;

-- Registros antigos de 1:1 pela central e pela equipe ganham o canal e a participante.
update public.audit_log a
   set channel = 'whatsapp',
       subject_enrollment_id = r.enrollment_id
  from public.booking_reservations r
 where a.action = 'one_to_one_via_central'
   and a.channel is null
   and r.id::text = a.target;
update public.audit_log
   set channel = 'whatsapp'
 where action = 'one_to_one_via_central' and channel is null;
update public.audit_log a
   set channel = 'equipe',
       subject_enrollment_id = e.id
  from public.enrollments e
 where a.action = 'one_to_one_booked_for_mentee'
   and a.channel is null
   and a.payload ? 'enrollmentId'
   and e.id::text = a.payload->>'enrollmentId';
