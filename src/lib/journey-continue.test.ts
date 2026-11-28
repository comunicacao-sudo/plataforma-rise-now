import assert from "node:assert/strict";
import test from "node:test";

import { pendingMonthLabel, selectContinueItems } from "./journey-continue";

const item = (stepKey: string, monthNumber: number, position: number, completed = false) => ({
  stepKey,
  monthNumber,
  position,
  completed,
});

test("Início mostra só o que falta, até o mês atual, pendências antigas primeiro", () => {
  const items = [
    item("onboarding", 1, 1, true),
    item("mapa-1-1", 1, 2),
    item("questionario", 1, 3, true), // respondido: não aparece mais
    item("consciencia", 1, 4),
    item("self-brand", 2, 1),
    item("ia-pratica", 2, 4),
    item("decisao", 3, 1), // mês 3 ainda não liberado
  ];
  assert.deepEqual(
    selectContinueItems(items, 2).map((x) => x.stepKey),
    ["mapa-1-1", "consciencia", "self-brand", "ia-pratica"],
  );
});

test("ordem segue mês e posição mesmo se a lista vier embaralhada", () => {
  const items = [item("b", 2, 1), item("a", 1, 9), item("c", 2, 0)];
  assert.deepEqual(
    selectContinueItems(items, 2).map((x) => x.stepKey),
    ["a", "c", "b"],
  );
});

test("tudo concluído: lista vazia (a seção some)", () => {
  assert.deepEqual(selectContinueItems([item("a", 1, 1, true)], 1), []);
});

test("sem mês atual conhecido, considera o Mês 1", () => {
  assert.deepEqual(
    selectContinueItems([item("a", 1, 1), item("b", 2, 1)], null).map((x) => x.stepKey),
    ["a"],
  );
});

test("etiqueta 'Pendente do Mês N' só para mês anterior", () => {
  assert.equal(pendingMonthLabel(1, 2), "Pendente do Mês 1");
  assert.equal(pendingMonthLabel(2, 2), null);
  assert.equal(pendingMonthLabel(null, 2), null);
});
