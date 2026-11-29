import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_PRIVATE_SENDS_PER_HOUR,
  MAX_PRIVATE_SENDS_PER_RUN,
  RUN_BUDGET_MS,
  SEND_GAP_MAX_MS,
  SEND_GAP_MIN_MS,
  gapThatFits,
  prioritizeBatches,
  privateSendBudget,
  privateSendsInLastHour,
  randomSendGap,
} from "../../supabase/functions/_shared/send-pacing.ts";

test("W2: pausa aleatória entre 20 e 90 segundos", () => {
  assert.equal(
    randomSendGap(() => 0),
    20_000,
  );
  assert.equal(
    randomSendGap(() => 1),
    90_000,
  );
  assert.equal(
    randomSendGap(() => 0.5),
    55_000,
  );
  for (let i = 0; i < 200; i += 1) {
    const gap = randomSendGap();
    assert.ok(gap >= SEND_GAP_MIN_MS && gap <= SEND_GAP_MAX_MS, String(gap));
  }
});

test("W2: a execução nunca passa do limite de tempo da função", () => {
  assert.equal(gapThatFits(0, 90_000), 90_000);
  // 60 s já usados: cabem no máximo 60 s de pausa (140 − 20 de envio − 60)
  assert.equal(gapThatFits(60_000, 90_000), 60_000);
  // não cabe nem a pausa mínima: fica para a próxima execução
  assert.equal(gapThatFits(105_000, 20_000), null);
  const elapsed = 30_000;
  const gap = gapThatFits(elapsed, 90_000)!;
  assert.ok(elapsed + gap + 20_000 <= RUN_BUDGET_MS);
});

test("W2: no máximo 30 por hora no privado (resumo conta como 1) e 3 por execução", () => {
  const now = new Date("2026-11-29T15:00:00.000Z");
  const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();
  const rows = [
    { id: "a", provider_message_id: "p1", sent_at: minutesAgo(5) },
    { id: "b", provider_message_id: "p1", sent_at: minutesAgo(5) }, // mesmo resumo
    { id: "c", provider_message_id: null, sent_at: minutesAgo(30) },
    { id: "d", provider_message_id: "p2", sent_at: minutesAgo(61) }, // fora da hora
  ];
  assert.equal(privateSendsInLastHour(rows, now), 2);
  assert.equal(privateSendBudget(0), MAX_PRIVATE_SENDS_PER_RUN);
  assert.equal(privateSendBudget(28), 2);
  assert.equal(privateSendBudget(MAX_PRIVATE_SENDS_PER_HOUR), 0);
  assert.equal(privateSendBudget(45), 0);
});

test("W2: grupo primeiro, depois lembretes de encontro, depois o resto", () => {
  const meeting = new Set(["auto-2h"]);
  const ordered = prioritizeBatches(
    [
      [{ id: "privado-1", chat_id: null, automation_id: null }],
      [{ id: "lembrete", chat_id: null, automation_id: "auto-2h" }],
      [{ id: "grupo", chat_id: "123-456@g.us", automation_id: "auto-2h" }],
      [{ id: "privado-2", chat_id: null, automation_id: "outra" }],
    ],
    meeting,
  );
  assert.deepEqual(
    ordered.map((batch) => batch[0]!.id),
    ["grupo", "lembrete", "privado-1", "privado-2"],
  );
});
