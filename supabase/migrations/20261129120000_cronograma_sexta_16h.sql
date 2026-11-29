-- Ana, 29/11 (W6): o cronograma da semana passa a sair na sexta às 16:00 (antes, 17:00).
--
-- O código já cria a automação padrão com 16:00, mas a linha que JÁ EXISTE no banco
-- continua com o horário antigo. Esta atualização muda só a automação padrão
-- "weekly_schedule" e só se ela ainda estiver no horário padrão antigo (sexta, 17:00):
-- se a equipe já escolheu outro horário no painel, nada muda.
--
-- Opcional: o mesmo efeito se consegue editando a automação "Cronograma da semana no
-- grupo" no painel de WhatsApp. Só dados, sem mudança de estrutura.

update public.whatsapp_automations
   set send_time = '16:00',
       updated_at = now()
 where default_key = 'weekly_schedule'
   and weekday = 5
   and send_time = '17:00'
   and deleted_at is null;
