import assert from "node:assert/strict";
import test from "node:test";

import {
  FORECAST_LABEL_MAX_LENGTH,
  cleanForecastLabel,
  forecastText,
  stepDateLabel,
} from "./journey-forecast";

test("previsão: guarda o texto cru, sem espaços sobrando", () => {
  assert.equal(cleanForecastLabel("  14 a   23/12 "), "14 a 23/12");
  assert.equal(cleanForecastLabel(""), null);
  assert.equal(cleanForecastLabel("   "), null);
  assert.equal(cleanForecastLabel(null), null);
  assert.equal(cleanForecastLabel(42), null);
});

test("previsão: não duplica o prefixo quando a mentora já escreveu 'Previsto:'", () => {
  assert.equal(cleanForecastLabel("Previsto: 14 a 23/12"), "14 a 23/12");
  assert.equal(cleanForecastLabel("previsto 14/12"), "14/12");
  assert.equal(forecastText("Previsto: semana de 04/01"), "Previsto: semana de 04/01");
  assert.equal(cleanForecastLabel("Previsto:"), null);
});

test("previsão: limita ao tamanho aceito pelo banco", () => {
  const long = "x".repeat(FORECAST_LABEL_MAX_LENGTH + 20);
  assert.equal(cleanForecastLabel(long)?.length, FORECAST_LABEL_MAX_LENGTH);
});

test("data da etapa: data real vence a previsão", () => {
  assert.equal(stepDateLabel("14/12/2026", "14 a 23/12"), "14/12/2026");
});

test("data da etapa: sem data, mostra a previsão com o prefixo", () => {
  assert.equal(stepDateLabel(null, "14 a 23/12"), "Previsto: 14 a 23/12");
  assert.equal(stepDateLabel("  ", "março"), "Previsto: março");
});

test("data da etapa: sem data e sem previsão, mantém o texto padrão da tela", () => {
  assert.equal(stepDateLabel(null, null), "Data a definir");
  assert.equal(stepDateLabel(undefined, "  ", "Data a confirmar"), "Data a confirmar");
});
