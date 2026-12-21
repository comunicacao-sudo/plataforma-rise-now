import assert from "node:assert/strict";
import test from "node:test";

import { stepDateLabel, stepWhenText } from "./journey-forecast";
import { bookingWindowText, todayInBrasilia } from "./one-to-one-window";

const window = { opensOn: "2026-12-21", closesOn: "2027-01-04" };

test("período do 1:1: mostra o prazo enquanto está aberto", () => {
  assert.equal(bookingWindowText(window, "2026-12-21"), "Marque até 04/01");
  assert.equal(bookingWindowText(window, "2027-01-03"), "Marque até 04/01");
});

test("período do 1:1: avisa no último dia", () => {
  assert.equal(bookingWindowText(window, "2027-01-04"), "Marque até hoje, 04/01");
});

test("período do 1:1: diz que encerrou depois do último dia", () => {
  assert.equal(bookingWindowText(window, "2027-01-05"), "Prazo para marcar encerrou em 04/01");
});

test("período do 1:1: nada sem período, antes de abrir ou com data inválida", () => {
  assert.equal(bookingWindowText(null, "2026-12-21"), null);
  assert.equal(bookingWindowText(window, "2026-12-20"), null);
  assert.equal(bookingWindowText({ opensOn: "21/12", closesOn: "04/01" }, "2026-12-21"), null);
});

test("período do 1:1: hoje é calculado no fuso de Brasília", () => {
  // 02h UTC do dia 22 ainda é dia 21 em Brasília (UTC-3).
  assert.equal(todayInBrasilia(new Date("2026-12-22T02:00:00Z")), "2026-12-21");
});

test("período do 1:1: data marcada vence o prazo, e o prazo vence a previsão", () => {
  const open = { opensOn: "2000-01-01", closesOn: "2999-12-31" };
  assert.equal(
    stepDateLabel("seg., 05 jan.", "14 a 23/12", "Data a definir", open),
    "seg., 05 jan.",
  );
  assert.equal(stepDateLabel(null, "14 a 23/12", "Data a definir", open), "Marque até 31/12");
  assert.equal(stepWhenText("14 a 23/12", null), "Previsto: 14 a 23/12");
  assert.equal(stepWhenText(null, null), null);
});
