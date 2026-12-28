# Pedido para a sessão do hub: a central passa a atender a plataforma RISE NOW

Cole o texto abaixo numa sessão aberta no projeto do hub (`merlin-3.6.9`). Ele junta o questionário e a agenda num pedido só e substitui `pedido-hub-agenda.md`.

---

Preciso que a central do WhatsApp atenda também a plataforma **RISE NOW**, além do Clube. As duas funções já estão no ar e foram testadas do lado da plataforma em 28/12/2026. Pedido da Ana.

## Antes de começar

**Leia os dois contratos.** Eles mandam em caso de dúvida. Só leitura: não edite nada fora do hub.
- `C:\DevOps\rise-now-mentoria\apps\plataforma-rise-now\docs\central\questionario-whatsapp.md`
- `C:\DevOps\rise-now-mentoria\apps\plataforma-rise-now\docs\central\agenda-whatsapp.md`

**Endereço:** `https://riakceytqrlvdcgcwfdx.supabase.co/functions/v1/rise-central/`
- seguido de `questionarios/<rota>` ou `agenda/<rota>`;
- sempre `POST` com corpo JSON, e o telefone vai no corpo.

**Senha:** `Authorization: Bearer` com o conteúdo de `.merlin/central/segredos/RISE_CENTRAL_API_SECRET.txt`.
- Nunca imprima a senha nem o telefone, nem em log.

**Separação das plataformas:**
- Clube e RISE têm BASE, senha e lista de pessoas próprias.
- O número que recebeu a mensagem decide a plataforma. Nunca procure o mesmo telefone nas duas.

## Parte 1: questionário pelo WhatsApp

**Número:** o da plataforma RISE, o mesmo que já manda os avisos, pelo gateway Pamaris.
- Nunca o WhatsApp pessoal nem o Business da Ana.
- **Bloqueio:** a Ana está confirmando com a Pamaris se esse número consegue receber mensagens por webhook. Enquanto isso não for confirmado, implemente e teste, mas não ligue.

**Rotas:**

| Rota | Para quê |
|---|---|
| `pendentes` | O que a pessoa pode responder, e o aviso de privacidade (mande no início) |
| `proxima` | Começar, retomar ou pedir uma pergunta |
| `resposta` | Gravar uma resposta |
| `concluir` | Enviar o questionário |
| `convites` | Quem pode ser convidada. Só lê; **a Ana aprova o lote antes de qualquer envio** |

**Conversa:**
- Uma pergunta por mensagem, no formato "Pergunta 2 de 5" com o nome do questionário.
- Se a pessoa mandar várias mensagens para a mesma pergunta, junte numa resposta só.
- Antes de gravar, pergunte: "Posso registrar assim?".
- Áudio: a central transcreve e manda como `texto`. Não existe rota de upload de áudio.
- Questionário já enviado não reabre: `jaEnviado: true` ou `ja_concluido`.

**Erros:** no questionário, a central repete à pessoa a `explicacao` que veio na resposta, conforme o contrato.

## Parte 2: 1:1 marcado sozinho na plataforma

**Número:** o **WhatsApp Business da Ana**, pela central. Foi pedido dela em 28/12. É aqui que ela combina o 1:1 com a pessoa.

**Rotas:**

| Rota | Para quê |
|---|---|
| `horarios` | Horários livres; ofereça 3 usando o `rotulo` |
| `marcar` | Mande exatamente o `inicio` da opção escolhida |
| `remarcar` | Mande o `reservaId` e o novo `inicio` |
| `cancelar` | Mande o `reservaId` |
| `meus` | Os próximos 1:1 da pessoa, com `reservaId` e `podeMudar` |

**Regras (obrigatórias):**
1. **Só confirme à pessoa depois de `ok: true`.** Até lá, só "Vou confirmar e já te retorno". A confirmação leva o `rotulo`, a mentora e o `linkMeet`.
2. **Qualquer problema vira recado para a Ana, nunca para a pessoa.** Conta como problema:
   - resposta com `erro`;
   - status 5xx;
   - falha de rede;
   - `horarios` vazio;
   - `remarcar` com `antigoCancelado: false`.

   O recado leva o nome da pessoa, o que ela pediu, o código e a `explicacao`. Diferente do questionário, aqui a pessoa não recebe a `explicacao`.
3. **`em_andamento`:** espere alguns segundos e chame de novo com o mesmo `inicio`.
4. **Sem resposta (timeout ou rede):** chame `marcar` de novo com o mesmo `inicio`.
   - A plataforma não duplica e responde `jaMarcado: true` se já tinha marcado.
   - Se falhar de novo, mande recado para a Ana.
5. **Não avise a mentora.** A plataforma já faz isso pela automação "Mentora: 1:1 agendado com ela".

## Regras de sempre (as duas partes)

- A conversa se apresenta como a equipe da RISE NOW, nunca como Merlin.
- Só no privado, nunca em grupo.
- Pelo menos 45 s entre envios e no máximo 20 por dia no número da plataforma, contando os avisos automáticos.
- A primeira mensagem de cada conversa nova só sai com o OK da Ana.

## Pronto quando

Numa conversa de teste com alguém da equipe que a Ana indicar:
- **Agenda:** a central busca horários, marca, remarca e cancela. A confirmação só chega depois do `ok: true`.
- **Horário ocupado:** pedir um horário ocupado gera recado para a Ana, e a pessoa não recebe o erro.
- **Questionário:** a central responde um questionário de ponta a ponta (pendentes → proxima → resposta → concluir). Isso fica para depois da confirmação da Pamaris.
- **Log:** não aparece telefone nem senha.

Combine o teste com a Ana antes. O 1:1 cria um evento de verdade no Google da mentora e manda convite por e-mail. Na plataforma, já existe o jeito de testar com uma oferta só da equipe: peça à sessão do projeto `rise-now-mentoria` para reabrir a oferta "TESTE central".
