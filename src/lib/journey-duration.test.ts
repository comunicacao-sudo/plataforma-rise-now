import assert from "node:assert/strict";
import test from "node:test";

import { formatMinutes, stageMetaLabel, totalMinutes } from "./journey-duration";

test("etapa com várias aulas mostra a soma das durações", () => {
  const videos = [{ durationMinutes: 3 }, { durationMinutes: 6 }, { durationMinutes: 71 }];
  assert.equal(totalMinutes(videos), 80);
  assert.equal(stageMetaLabel(videos, 3, "Aula gravada"), "3 aulas · 1 h 20");
});

test("formato curto e legível", () => {
  assert.equal(formatMinutes(45), "45 min");
  assert.equal(formatMinutes(60), "1 h");
  assert.equal(formatMinutes(125), "2 h 05");
  assert.equal(formatMinutes(0), null);
});

test("uma aula só mantém o tipo e a duração dela", () => {
  assert.equal(
    stageMetaLabel([{ durationMinutes: 12 }], 12, "Aula gravada"),
    "Aula gravada · 12 min",
  );
  assert.equal(stageMetaLabel(undefined, null, "Questionário"), "Questionário");
});
