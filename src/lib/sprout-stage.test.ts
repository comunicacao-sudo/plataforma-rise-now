import assert from "node:assert/strict";
import test from "node:test";

import { sproutStage } from "./sprout-stage";

test("a planta cresce pelo mês; a estrela só acende no fim (meses 5 e 6)", () => {
  assert.equal(sproutStage("Reflexão", 1), 1);
  assert.equal(sproutStage("Identidade e Segurança", 2), 2);
  assert.equal(sproutStage("Evolução", 3), 3);
  assert.equal(sproutStage("Evolução", 4), 3);
  assert.equal(sproutStage("Evolução", 5), 4);
  assert.equal(sproutStage("Evolução", 6), 4);
});

test("sem mês, usa o pilar", () => {
  assert.equal(sproutStage("Reflexão"), 1);
  assert.equal(sproutStage("Identidade"), 2);
  assert.equal(sproutStage("Segurança"), 3);
  assert.equal(sproutStage("Evolução"), 4);
  assert.equal(sproutStage(""), 1);
});
