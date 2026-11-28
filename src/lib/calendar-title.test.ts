import assert from "node:assert/strict";
import test from "node:test";

import { calendarPeriodTitle } from "./calendar-title";

test("semana no mesmo mês: '22 a 28 de nov. de 2026'", () => {
  assert.equal(
    calendarPeriodTitle("week", new Date(2026, 10, 22), new Date(2026, 10, 28)),
    "22 a 28 de nov. de 2026",
  );
});

test("semana que cruza o mês e o ano", () => {
  assert.equal(
    calendarPeriodTitle("week", new Date(2026, 10, 29), new Date(2026, 11, 5)),
    "29 de nov. a 5 de dez. de 2026",
  );
  assert.equal(
    calendarPeriodTitle("week", new Date(2026, 11, 27), new Date(2027, 0, 2)),
    "27 de dez. de 2026 a 2 de jan. de 2027",
  );
});

test("mês e dia com só a primeira letra maiúscula", () => {
  assert.equal(calendarPeriodTitle("month", new Date(2026, 10, 1)), "Novembro de 2026");
  assert.equal(calendarPeriodTitle("day", new Date(2026, 10, 28)), "Sábado, 28 de novembro");
});
