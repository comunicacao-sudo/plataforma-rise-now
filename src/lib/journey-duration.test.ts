import assert from "node:assert/strict";
import test from "node:test";

import {
  formatMinutes,
  lessonMinutes,
  sequencePosition,
  sequenceProgressLabel,
  stageMetaLabel,
  totalMinutes,
} from "./journey-duration";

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

test("duração da aula: a real do vídeo manda, arredondada", () => {
  assert.equal(lessonMinutes(121.6, 3), 2);
  assert.equal(lessonMinutes(20, 3), 1);
  assert.equal(lessonMinutes(null, 3), 3);
  assert.equal(lessonMinutes(Number.NaN, null), null);
});

test("posição: aula conta só aulas, questionário só questionários", () => {
  const seq = [
    { id: "v1", kind: "video" as const, completed: true },
    { id: "q1", kind: "questionnaire" as const, completed: false },
    { id: "v2", kind: "video" as const, completed: false },
  ];
  const aula = sequencePosition(seq, "v2");
  assert.equal(`${aula.index} de ${aula.total}`, "2 de 2");
  const quiz = sequencePosition(seq, "q1");
  assert.equal(`${quiz.kind} ${quiz.index} de ${quiz.total}`, "questionnaire 1 de 1");
  assert.equal(sequenceProgressLabel(aula), "1 de 2 aulas · 0 de 1 questionário concluídos");
  assert.equal(
    sequenceProgressLabel(
      sequencePosition(
        seq.filter((s) => s.kind === "video"),
        "v1",
      ),
    ),
    "1 de 2 aulas concluídas",
  );
});
