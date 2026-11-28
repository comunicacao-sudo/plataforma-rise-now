import assert from "node:assert/strict";
import test from "node:test";

import { capitalizeFirst, pillarName } from "./pillar-name";

test("letra do pilar vira nome; nome completo passa direto", () => {
  assert.equal(pillarName("R"), "Reflexão");
  assert.equal(pillarName("s"), "Segurança");
  assert.equal(pillarName("Evolução"), "Evolução");
  assert.equal(pillarName(null), "");
});

test("dia da semana com só a primeira maiúscula", () => {
  assert.equal(capitalizeFirst("quarta-feira, 17:00"), "Quarta-feira, 17:00");
});
