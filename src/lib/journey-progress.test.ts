import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { journeyProgressByEnrollment } from "../../supabase/functions/_shared/journey-progress";

const step = (over: Record<string, unknown>) => ({
  versionId: "v1",
  pillarId: "p1",
  stableKey: "s",
  required: true,
  monthNumber: 1,
  accessScope: "general",
  cohortId: null,
  menteeId: null,
  ...over,
});

test("avanço conta etapas obrigatórias concluídas até o mês atual", () => {
  const result = journeyProgressByEnrollment(
    [{ id: "e1", menteeId: "m1", cohortId: "c1", currentMonth: 2 }],
    [{ id: "p1", currentPublishedVersionId: "v1" }],
    [],
    [
      step({ stableKey: "a" }),
      step({ stableKey: "b" }),
      step({ stableKey: "c", monthNumber: 2 }),
      step({ stableKey: "d", monthNumber: 3 }), // ainda não liberada
      step({ stableKey: "e", required: false }), // opcional
      step({ stableKey: "f", accessScope: "cohort", cohortId: "c2" }), // outra turma
      step({ stableKey: "g", accessScope: "mentee", menteeId: "m1" }), // só dela
    ],
    [
      { enrollmentId: "e1", stepKey: "a" },
      { enrollmentId: "e1", stepKey: "g" },
      { enrollmentId: "e1", stepKey: "d" },
    ],
  );
  assert.deepEqual(result.get("e1"), { done: 2, total: 4, pct: 50 });
});

test("versão atribuída à matrícula vale mais que a publicada", () => {
  const result = journeyProgressByEnrollment(
    [{ id: "e1", menteeId: "m1", cohortId: null, currentMonth: 1 }],
    [{ id: "p1", currentPublishedVersionId: "v2" }],
    [{ enrollmentId: "e1", pillarId: "p1", versionId: "v1" }],
    [step({ stableKey: "velha", versionId: "v1" }), step({ stableKey: "nova", versionId: "v2" })],
    [{ enrollmentId: "e1", stepKey: "velha" }],
  );
  assert.deepEqual(result.get("e1"), { done: 1, total: 1, pct: 100 });
});

test("painel da equipe usa o avanço da jornada nova", () => {
  const source = readFileSync("supabase/functions/rise-backend/index.ts", "utf8");
  assert.match(source, /progress: journeyProgress\.get\(e\.id\)\?\.pct \?\? e\.progress_pct/);
});
