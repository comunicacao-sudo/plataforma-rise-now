# 1:1 pelo WhatsApp: contrato da plataforma RISE NOW para a central

**Origem:** pedido da Ana em 28/12/2026, no projeto `rise-now-mentoria`.
- Plano: `.merlin-core/thoughts/shared/plans/2026-12-28-agendamento-1a1-pela-central.md`

Quando a Ana combina um 1:1 com uma pessoa pelo WhatsApp Business dela (pela central), o 1:1 é marcado sozinho na plataforma. As regras são as mesmas de quando a pessoa marca pelo site, porque a plataforma usa o mesmo código (`supabase/functions/_shared/booking-core.ts`).

## Quem faz o quê

- **A central** conversa no WhatsApp: oferece os horários, entende o que a pessoa escolheu e chama esta API.
- **A plataforma** decide. Ela confere se o horário está livre, cria o evento no Google da mentora (com Meet e convite por e-mail) e grava o 1:1.
- **Aviso à mentora:** a plataforma já avisa a mentora sozinha pela automação "Mentora: 1:1 agendado com ela". A central **não** avisa a mentora.

## Regras de conversa (obrigatórias)

1. **Número.** A conversa é no WhatsApp Business da Ana, pela central (pedido da Ana em 28/12). Nunca no WhatsApp pessoal dela.
2. **Só confirme depois do `ok: true`.** Enquanto a plataforma não responde, a pessoa só recebe algo como "Vou confirmar e já te retorno". Nunca diga "marcado" antes da resposta da plataforma.
3. **Erro vai para a Ana, não para a pessoa.** Toda resposta com `erro` (ou falha de rede, ou status 5xx) vira um recado para a Ana. O recado leva o código do erro, a `explicacao`, o nome da pessoa e o horário pedido. A pessoa não recebe a `explicacao`. A Ana decide o que responder.
4. **Remarcar com `antigoCancelado: false`** também vira recado para a Ana: o novo 1:1 está marcado, mas o antigo ficou de pé e ela precisa cancelá-lo pela plataforma. Para a pessoa, o novo horário pode ser confirmado normalmente.
5. **Horário exato.** Em `marcar` e `remarcar`, `inicio` é sempre um `inicio` que veio de `/agenda/horarios` (ISO com `Z`). Não monte o horário a partir do texto da pessoa sem conferir na lista.
6. **Identidade, ritmo e privado:** as mesmas regras de `questionario-whatsapp.md` (equipe RISE NOW, nunca "Merlin"; 45 s entre envios; só no privado).

## Acesso

- `POST https://riakceytqrlvdcgcwfdx.supabase.co/functions/v1/rise-central/agenda/<rota>`
- Mesma senha e mesmo limite das rotas do questionário: `Authorization: Bearer <CENTRAL_API_SECRET>`, 600 chamadas por minuto. No hub, a senha fica em `.merlin/central/segredos/RISE_CENTRAL_API_SECRET.txt`.
- O corpo vai em JSON. O telefone vai sempre no corpo, em qualquer formato. A pessoa é achada pelo telefone e só se tiver dado o aceite do WhatsApp na plataforma.
- `ofertaId` é opcional em todas as rotas. Só é preciso quando a resposta for `escolher_oferta`.

## Rotas

### `horarios`: horários livres

```json
{ "telefone": "11999998888", "dias": 7, "limite": 6 }
```

`dias` vai de 1 a 14 (padrão 7). `limite` vai de 1 a 20 (padrão 6).

```json
{
  "nome": "Diogo",
  "oferta": { "id": "…", "titulo": "Encontro individual 1:1", "mentora": "Camila Um", "duracaoMinutos": 90 },
  "horarios": [
    { "inicio": "2026-12-29T13:45:00.000Z", "fim": "2026-12-29T15:15:00.000Z", "rotulo": "ter, 29/12 às 10h45" }
  ],
  "totalLivres": 14,
  "motivoVazio": null
}
```

`rotulo` já vem no horário de Brasília, pronto para a mensagem. Quando `horarios` vem vazia, `motivoVazio` diz o porquê (por exemplo, `google_ocupado`). Nesse caso, mande recado para a Ana.

### `marcar`

```json
{ "telefone": "11999998888", "inicio": "2026-12-29T13:45:00.000Z" }
```

```json
{
  "ok": true,
  "jaMarcado": false,
  "reservaId": "…",
  "inicio": "2026-12-29T13:45:00.000Z",
  "fim": "2026-12-29T15:15:00.000Z",
  "rotulo": "ter, 29/12 às 10h45",
  "encontro": "Encontro individual 1:1",
  "mentora": "Camila Um",
  "linkMeet": "https://meet.google.com/…"
}
```

Repetir o mesmo pedido (mesma pessoa, mesmo `inicio`) devolve a mesma reserva com `jaMarcado: true`, sem criar outra. Se a central não souber se a primeira tentativa deu certo, ela pode chamar de novo.

### `remarcar`

```json
{ "telefone": "11999998888", "reservaId": "…", "inicio": "2026-12-30T13:45:00.000Z" }
```

A plataforma marca o novo horário primeiro e só depois cancela o antigo. Se o novo falhar, o antigo continua marcado. A resposta é igual à de `marcar`, com mais estes campos:
- `antigoCancelado` (veja a regra 4);
- `anterior`: o 1:1 antigo, com `reservaId`, `inicio` e `rotulo`.

### `cancelar`

```json
{ "telefone": "11999998888", "reservaId": "…" }
```

```json
{ "ok": true, "jaCancelado": false, "avisoGoogle": false, "reservaId": "…", "inicio": "…", "rotulo": "…" }
```

`avisoGoogle: true` quer dizer que o 1:1 foi cancelado na plataforma, mas o Google ainda não apagou o evento (a plataforma tenta de novo sozinha). Isso só precisa de recado se continuar assim.

### `meus`: 1:1s futuros

```json
{ "telefone": "11999998888" }
```

```json
{ "nome": "Diogo", "reservas": [ { "reservaId": "…", "inicio": "…", "rotulo": "…", "mentora": "Camila Um", "linkMeet": "…", "podeMudar": true } ] }
```

`podeMudar: false` quer dizer que o prazo de cancelamento já passou: só a equipe muda, pela plataforma.

## Erros

Todo erro chega como `{ "erro": "<código>", "explicacao": "…" }`. **Todos viram recado para a Ana** (regra 3).

| `erro` | Status | Quando |
|---|---|---|
| `nao_configurado` / `nao_autorizado` / `muitas_chamadas` | 503 / 401 / 429 | Iguais ao questionário |
| `dados_invalidos` | 400 | Corpo errado, `dias` fora de 1 a 14 etc. |
| `desconhecido` | 404 | Número não cadastrado |
| `sem_aceite` | 404 | Sem aceite do WhatsApp, ou número em duas contas |
| `sem_matricula` | 404 | Sem matrícula ativa |
| `sem_oferta` | 404 | Nenhum 1:1 aberto para a turma da pessoa |
| `escolher_oferta` | 409 | Mais de um tipo de 1:1. Vem com `ofertas: [{id, titulo, mentora}]`; repita com `ofertaId` |
| `horario_indisponivel` | 409 | O horário não está livre (ocupado, fora da antecedência mínima ou fora da agenda) |
| `horario_ocupado` | 409 | Alguém marcou o mesmo horário no mesmo instante |
| `sobrepoe_atual` | 409 | Remarcar para um horário que encosta no 1:1 atual |
| `mesmo_horario` | 409 | Remarcar para o mesmo horário |
| `prazo_encerrado` | 409 | Cancelar ou remarcar depois do prazo de cancelamento da oferta |
| `reserva_nao_encontrada` | 404 | `reservaId` que não é desta pessoa ou não existe |
| `reserva_cancelada` | 409 | Remarcar um 1:1 que já estava cancelado |
| `fora_da_turma` | 409 | Oferta que não é da turma da pessoa |
| `google_mentora` | 503 | A mentora precisa reconectar o Google Agenda |
| `google_falhou` | 502 | O Google não criou o evento. Nada foi marcado |
| `erro_interno` | 500 | Falha inesperada. Nada foi confirmado |

## O que a plataforma registra

- A reserva fica em nome da pessoa (`booked_by` = ela), igual a quando ela marca pelo site.
- Cada marcação, remarcação ou cancelamento pela central gera um registro de auditoria `one_to_one_via_central`.
- O log da função grava só a rota e o código do erro. Nunca grava telefone.
