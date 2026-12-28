# Questionário pelo WhatsApp: contrato da plataforma RISE NOW para a central

**Origem:** decisão e plano de 23/12/2026, no projeto `rise-now-mentoria`.
- Decisão: `.merlin-core/thoughts/shared/decisions/party-2026-12-23-questionario-e-assistente-whatsapp-rise.md`
- Plano: `.merlin-core/thoughts/shared/plans/2026-12-23-questionario-pelo-whatsapp-rise.md`

O formato é o mesmo do contrato do Clube (`clube-do-empresario-caro/apps/clubeempresariocaro/docs/central/questionario-whatsapp.md`), para que o motor de conversa da central sirva às duas plataformas. As diferenças estão marcadas com **RISE**.

## Quem faz o quê

- **A central** conversa com a mentorada no WhatsApp:
  - faz as perguntas;
  - junta as mensagens de uma mesma resposta;
  - transcreve os áudios;
  - confirma com ela;
  - chama esta API.
- **A plataforma** cuida das regras:
  - identifica a mentorada;
  - sabe o que está liberado;
  - valida, grava e envia.

  Por baixo, ela usa o mesmo código do site.
- A central não decide nada sobre o questionário. Quando recebe um erro, repete à mentorada a `explicacao` que veio na resposta.

## Regras de conversa (obrigatórias)

1. **Número.** **RISE:** a conversa usa o número de WhatsApp da plataforma RISE, o mesmo que já envia os avisos. Nunca use o WhatsApp pessoal nem o Business da Ana. Na central, é o número que recebeu a mensagem que decide se a plataforma é a RISE ou o Clube. Não procure o mesmo telefone nas duas.
2. **Identidade.** A mentorada nunca vê "Merlin". A conversa se apresenta como a equipe da RISE NOW.
3. **OK da Ana.** Nada é enviado sem o ok da Ana: nem convite, nem a primeira mensagem de cada lote.
   - No máximo 20 envios por dia, contando os avisos automáticos da plataforma.
   - Pelo menos 45 segundos entre um envio e outro.
   - Só no privado, nunca em grupo.
4. **Ritmo.** Uma pergunta por mensagem, com o número dela ("Pergunta 2 de 5") e o nome do questionário.
5. **Confirmação.** Antes de gravar, confirme com a mentorada ("Posso registrar assim?"). Se ela mandou várias mensagens para a mesma pergunta, junte tudo numa resposta só.
6. **Privacidade.** No início, mande o `aviso` de privacidade que vem em `/pendentes`.
7. **Áudio.** **RISE:** a central transcreve o áudio e manda o resultado em `texto`. Esta versão não tem `/audio-url`.
8. **Já enviado.** **RISE:** questionário enviado não reabre, nem pelo WhatsApp nem pelo site (decisão da Ana).

## Acesso

- `POST https://riakceytqrlvdcgcwfdx.supabase.co/functions/v1/rise-central/questionarios/<rota>`
- Cabeçalho: `Authorization: Bearer <CENTRAL_API_SECRET>`.
  - Essa senha é só da central e tem no mínimo 32 caracteres.
  - Na plataforma, ela fica nos secrets das Edge Functions do Supabase.
  - No hub, fica em `.merlin/central/segredos/RISE_CENTRAL_API_SECRET.txt`.
- O corpo vai em JSON. Todas as rotas são POST, e o telefone vai sempre no corpo, nunca no endereço.
- O telefone pode vir em qualquer formato: `(11) 99999-8888`, `5511999998888`, com ou sem o nono dígito.
- Limite: 600 chamadas por minuto.

| Situação | Status | `erro` |
|---|---|---|
| Senha não configurada na plataforma | 503 | `nao_configurado` |
| Senha errada ou ausente | 401 | `nao_autorizado` |
| Rota que não existe | 404 | `rota_desconhecida` |
| Corpo inválido | 400 | `dados_invalidos` |
| Número não cadastrado, ou sem matrícula ativa | 404 | `desconhecido` |
| Número sem aceite de WhatsApp, ou cadastrado em duas contas | 404 | `sem_aceite` |
| Chamadas demais | 429 | `muitas_chamadas` |
| Falha inesperada | 500 | `erro_interno` |

Quando vier `desconhecido` ou `sem_aceite`, não fale do questionário. Encaminhe a pessoa para a equipe.

Todo erro tem este formato: `{ "erro": "<código>", "explicacao": "<texto para repetir à mentorada>" }`.

## Fluxo

```
/pendentes → (mentorada escolhe) → /proxima {kind} → [pergunta → /resposta]… → {fim} → /concluir
```

A partir de `/proxima {kind}`, use sempre o `respostaId` que voltou.

### 1. `/pendentes`: o que a pessoa pode responder

Esta rota só lê; não começa nada.

```json
{ "telefone": "5511999998888" }
```
```json
{
  "nome": "Diogo",
  "pendentes": [
    { "kind": "<id do questionário>", "titulo": "Forward Reflection", "secao": "Reflexão",
      "situacao": "nao-iniciado", "respostaId": null, "total": 5, "respondidas": 0,
      "aviso": "Suas respostas ficam registradas na plataforma da RISE NOW…" }
  ]
}
```

- A ordem segue a jornada: pilar, etapa e posição.
- Entram só os questionários de etapas já liberadas para ela, considerando mês da jornada, data de liberação, turma e público.
- Fica de fora o que já foi enviado, pelo site ou pelo WhatsApp.
- Se ela começou pelo site e ainda não enviou, aparece `em-andamento` e a central continua de onde ela parou.
- **RISE:** `kind` é o id do questionário. Não existe diagnóstico nem sócio.

### 2. `/proxima`: começar, retomar ou pedir uma pergunta

A rota aceita três formatos:

```json
{ "telefone": "…", "kind": "<id do questionário>" }
{ "telefone": "…", "respostaId": "…" }
{ "telefone": "…", "respostaId": "…", "perguntaId": "…" }
```

- O primeiro começa ou retoma o questionário.
- O segundo devolve a próxima pergunta ainda não respondida.
- O terceiro devolve uma pergunta específica, por exemplo um item de `faltando`.

Saída com pergunta:

```json
{
  "respostaId": "…",
  "pergunta": {
    "id": "…", "numero": 2, "total": 5, "questionario": "Forward Reflection", "secao": "Reflexão",
    "titulo": "O que realmente aconteceu?\n\nDescreva a situação…", "ajuda": null,
    "tipo": "aberta", "obrigatoria": true, "opcoes": [], "aceitaOutro": false, "escala": null,
    "aceitaTexto": true, "aceitaAudio": false, "maxAudioSegundos": null, "soPeloSite": false,
    "respostaAtual": null
  }
}
```

- **`tipo`:**
  - `aberta`: resposta em texto. O áudio chega aqui já transcrito pela central.
  - `escolha_unica`: a mentorada responde com o número de uma das `opcoes`.
- **`respostaAtual`:** vem preenchida quando a pergunta já tem resposta, inclusive se foi dada no site. Pergunte se ela quer manter.
- **`aceitaAudio: false`:** a plataforma não recebe arquivo de áudio. A central transcreve e manda `texto`.

Saída no fim:

```json
{ "respostaId": "…", "fim": true, "faltando": [{ "id": "…", "numero": 1, "titulo": "…" }] }
```

- Se `faltando` vier vazio, peça para a mentorada confirmar o envio e chame `/concluir`.
- Se vier com itens, são obrigatórias sem resposta. Peça uma de cada vez com `/proxima {respostaId, perguntaId}`.
- Se a resposta já foi enviada, a saída é `{ "fim": true, "concluido": true }`.

Erros:

| Erro | Status |
|---|---|
| `etapa_bloqueada` | 403 |
| `sem_formulario` | 404 |
| `ja_concluido` | 409 |
| `resposta_nao_encontrada` | 404 |
| `pergunta_desatualizada` | 409, já trazendo a pergunta certa ou `fim` |

### 3. `/resposta`: gravar uma resposta

```json
{ "telefone": "…", "respostaId": "…", "perguntaId": "…", "mensagemId": "<id da mensagem>",
  "texto": "…" }
```

Mande só um destes campos:

| Pergunta | Campo |
|---|---|
| aberta (texto ou áudio transcrito) | `texto` |
| escolha | `opcoes: [2]`, com o número de `opcoes[].n`. Também aceita `texto` igual ao da opção |
| opcional que a mentorada não quer responder | `pular: true` |

- Saída: `{ "gravado": true, "respostaId": "…", "pergunta": {…} }` com a próxima pergunta, ou `{ "gravado": true, "fim": true, "faltando": […] }`.
- Gravar de novo a mesma pergunta substitui a resposta anterior, enquanto o questionário não for enviado.
- `mensagemId` serve só para o registro.

| `erro` | O que fazer |
|---|---|
| `formato_invalido` | O campo não combina com o tipo da pergunta. Repita a pergunta mostrando o formato certo |
| `resposta_vazia` | Peça a resposta de novo |
| `opcao_invalida` | O número não existe. Mostre as opções de novo |
| `uma_opcao_so` | Ela mandou mais de um número |
| `muito_longa` | O texto passou de 10.000 caracteres (o mesmo limite do site) |
| `obrigatoria` | Ela tentou pular uma pergunta obrigatória |
| `pergunta_desatualizada` (409) | Siga pela pergunta que veio junto |
| `ja_concluido` (409) | O questionário já foi enviado. Nada é regravado |
| `resposta_nao_encontrada` (404) | O `respostaId` não é desta mentorada |
| `etapa_bloqueada` (403) | O questionário não está mais liberado para ela |

### 4. `/concluir`: enviar

```json
{ "telefone": "…", "respostaId": "…" }
```

- `{ "ok": true, "jaEnviado": false }`: enviado agora.
  - A etapa é concluída quando todos os questionários dela foram enviados.
  - A mentora recebe o aviso de sempre, do mesmo jeito que pelo site.
- `{ "ok": true, "jaEnviado": true }`: já estava enviado. Repetir não repete nenhum aviso.
- `{ "ok": false, "faltando": [{ "id", "numero", "titulo" }] }`: ainda faltam obrigatórias.

### 5. `/convites`: quem pode ser convidada

```json
{}
```
```json
{ "convites": [{ "telefone": "5511…", "primeiroNome": "Diogo", "kind": "…", "titulo": "Forward Reflection" }] }
```

- A lista traz mentoradas com aceite de WhatsApp confirmado pela equipe e com um questionário liberado que ainda não começaram.
- Número em duas contas fica de fora.
- Esta rota só lê.
- A central guarda quem já convidou e monta o lote. **A Ana aprova o lote antes de qualquer envio.**

## Fora desta versão

- Envio de arquivo de áudio para a plataforma (`/audio-url`). A central transcreve.
- Marca de canal (site, WhatsApp ou misto) na resposta.
- O assistente tira-dúvidas. Ele terá contrato próprio depois que a Ana aprovar as respostas que ele pode dar.
