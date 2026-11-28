import assert from "node:assert/strict";
import test from "node:test";

import { formatBrazilPhone } from "./phone-format";

test("celular com 55 vira (11) 96396-6358", () => {
  assert.equal(formatBrazilPhone("5511963966358"), "(11) 96396-6358");
  assert.equal(formatBrazilPhone("+55 11 96396-6358"), "(11) 96396-6358");
  assert.equal(formatBrazilPhone("11963966358"), "(11) 96396-6358");
});

test("fixo com 10 dígitos e número estranho", () => {
  assert.equal(formatBrazilPhone("1133334444"), "(11) 3333-4444");
  assert.equal(formatBrazilPhone("+1 415 555 0100"), "+1 415 555 0100");
  assert.equal(formatBrazilPhone(null), "");
});
