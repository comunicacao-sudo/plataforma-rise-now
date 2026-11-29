import assert from "node:assert/strict";
import test from "node:test";

import {
  RISE90_MOOD_LABELS,
  checkinProgress,
  rise90CheckinDue,
  rise90Cycle,
  snapProgress,
} from "./rise90";

const DAY = 86_400_000;
const now = Date.parse("2026-11-29T12:00:00Z");
const ago = (days: number) => new Date(now - days * DAY).toISOString();

test("ciclo: sem metas, dia 0 e 90 dias pela frente", () => {
  assert.deepEqual(rise90Cycle([], now), { day: 0, left: 90, pct: 0 });
});

test("ciclo: começa na primeira meta e conta o dia de hoje", () => {
  const goals = [
    { created_at: ago(9.5), progress_pct: 40 },
    { created_at: ago(2), progress_pct: 20 },
  ];
  assert.deepEqual(rise90Cycle(goals, now), { day: 10, left: 80, pct: 30 });
});

test("ciclo: nunca passa do dia 90", () => {
  assert.equal(rise90Cycle([{ created_at: ago(200), progress_pct: 100 }], now).day, 90);
});

test("check-in: só é pedido com meta definida", () => {
  assert.equal(rise90CheckinDue(false, null, now), false);
  assert.equal(rise90CheckinDue(true, null, now), true);
});

test("check-in: pendente a partir de 7 dias do último", () => {
  assert.equal(rise90CheckinDue(true, ago(6.9), now), false);
  assert.equal(rise90CheckinDue(true, ago(7), now), true);
  assert.equal(rise90CheckinDue(true, "data inválida", now), true);
});

test("check-in: progresso de 5 em 5, entre 0 e 100", () => {
  assert.equal(snapProgress(42), 40);
  assert.equal(snapProgress(43), 45);
  assert.equal(snapProgress(-10), 0);
  assert.equal(snapProgress(130), 100);
  assert.equal(checkinProgress([40, 55]), 50);
  assert.equal(checkinProgress([]), 0);
});

test("check-in: três respostas rápidas em português", () => {
  assert.deepEqual(Object.values(RISE90_MOOD_LABELS), [
    "Avancei",
    "Fiquei parada",
    "Tive um obstáculo",
  ]);
});
