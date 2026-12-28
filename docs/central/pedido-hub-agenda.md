# Pedido para a sessão do hub: a central marcar o 1:1 da RISE na plataforma

> **Substituído por `pedido-hub-rise.md`** (questionário + agenda num pedido só, 28/12).

Cole o texto abaixo numa sessão aberta no projeto do hub (`merlin-3.6.9`).

---

Preciso ajustar a central do WhatsApp para marcar sozinha, na plataforma RISE NOW, os 1:1 que a Ana combina pelo WhatsApp Business dela. Pedido da Ana em 28/12/2026.

**Contrato da plataforma:** `C:\DevOps\rise-now-mentoria\apps\plataforma-rise-now\docs\central\agenda-whatsapp.md` (leia inteiro; só leitura, não edite nada fora do hub).

**Endpoint:** `POST https://riakceytqrlvdcgcwfdx.supabase.co/functions/v1/rise-central/agenda/<rota>`, com rotas `horarios`, `marcar`, `remarcar`, `cancelar` e `meus`. Senha: `Authorization: Bearer` com o conteúdo de `.merlin/central/segredos/RISE_CENTRAL_API_SECRET.txt`. Nunca imprima a senha nem coloque em log.

**O que a central precisa fazer:**

1. Quando a conversa no WhatsApp Business da Ana for sobre marcar, remarcar ou cancelar um 1:1 de uma pessoa da RISE:
   - buscar `horarios` e oferecer 3 opções usando o `rotulo`;
   - mandar à plataforma exatamente o `inicio` da opção escolhida.
2. **Só confirmar à pessoa depois de `ok: true`.** Enquanto a resposta não chega, só "Vou confirmar e já te retorno". A confirmação leva o `rotulo`, a mentora e o `linkMeet`.
3. **Qualquer erro vira recado para a Ana, nunca para a pessoa.** Isso inclui:
   - resposta com `erro`;
   - status 5xx;
   - falha de rede;
   - `horarios` vazio;
   - `remarcar` com `antigoCancelado: false`.

   O recado leva o nome da pessoa, o que ela pediu, o código do erro e a `explicacao`. A pessoa não recebe a `explicacao`.
4. **Sem resposta** (timeout ou rede): chame `marcar` de novo com o mesmo `inicio`. A plataforma não duplica, e se já tinha marcado responde `jaMarcado: true`. Se falhar de novo, mande recado para a Ana.
5. **Não avise a mentora.** A plataforma já avisa sozinha pela automação "Mentora: 1:1 agendado com ela".
6. **Plataforma certa.** A central já fala com o Clube. Use BASE e senha por plataforma, sem misturar as duas. Esta agenda é só da RISE.
7. **Regras de sempre:**
   - a conversa se apresenta como a equipe da RISE NOW, nunca como Merlin;
   - só no privado;
   - pelo menos 45 s entre envios;
   - a primeira mensagem de cada conversa nova só sai com o OK da Ana.

**Pronto quando:** numa conversa de teste com uma pessoa da equipe, a central:
- busca horários, marca, remarca e cancela, com a confirmação chegando só depois do `ok: true`;
- manda recado para a Ana quando pedimos um horário ocupado;
- não registra o telefone nem a senha em log.

Antes do teste, combine com a Ana quem participa, porque a mentora recebe o aviso e o convite do Google.
