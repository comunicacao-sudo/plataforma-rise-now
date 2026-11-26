import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CONNECTION_MESSAGE, isConnectionError, userErrorMessage } from "./user-error";

const fallback = "Não foi possível reservar.";

test("mensagem clara do servidor passa como está", () => {
  assert.equal(
    userErrorMessage(new Error("Este horário acabou de ser reservado por outra pessoa."), fallback),
    "Este horário acabou de ser reservado por outra pessoa.",
  );
});

test("falha de rede vira orientação de conexão", () => {
  for (const raw of [
    "Failed to fetch",
    "Load failed",
    "NetworkError when attempting to fetch resource.",
    "The operation was aborted.",
  ]) {
    assert.equal(userErrorMessage(new TypeError(raw), fallback), CONNECTION_MESSAGE);
    assert.equal(isConnectionError(new TypeError(raw)), true);
  }
});

test("erro técnico de código, HTTP ou banco nunca aparece", () => {
  for (const raw of [
    "Cannot read properties of undefined (reading 'id')",
    "Edge Function returned a non-2xx status code",
    'duplicate key value violates unique constraint "x_pkey"',
    "Unexpected token < in JSON at position 0",
    "Request failed with status 500",
    "PGRST116",
  ]) {
    assert.equal(userErrorMessage(new Error(raw), fallback), fallback);
  }
});

test("valores sem mensagem usam o texto padrão", () => {
  assert.equal(userErrorMessage(null, fallback), fallback);
  assert.equal(userErrorMessage({}, fallback), fallback);
  assert.equal(userErrorMessage(new Error(""), fallback), fallback);
});

test("telas da mentorada não mostram error.message cru", () => {
  for (const file of [
    "src/components/journey-content.tsx",
    "src/components/recorded-lessons.tsx",
    "src/components/rise-calendar.tsx",
    "src/components/rise-extras.tsx",
    "src/components/rise-assessment.tsx",
    "src/components/google-drive-card.tsx",
  ]) {
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(
      source,
      /\berror\.message\b(?!\s*!==)/,
      `${file} ainda mostra error.message`,
    );
  }
});

test("agenda da mentorada mostra erro com Tentar novamente, não lista vazia", () => {
  const source = readFileSync("src/components/rise-ops.tsx", "utf8");
  const mentee = source.slice(source.indexOf("export function MenteeMeetings"));
  const block = mentee.slice(0, mentee.indexOf("Nenhum encontro agendado ainda"));
  assert.match(block, /meetingsQuery\.isError \? \(\s*<LoadError/);
});

test("reserva de 1:1 pede confirmação e cancelamento não usa a caixa do navegador (2.7)", () => {
  const source = readFileSync("src/components/rise-calendar.tsx", "utf8");
  assert.match(source, /onClick=\{\(\) => setPending\(slot\)\}/);
  assert.match(source, /Confirmar reserva/);
  const agenda = source.slice(source.indexOf("export function MenteeBookingAgenda"));
  assert.doesNotMatch(
    agenda.slice(
      0,
      agenda.indexOf("\nexport function ", 10) > 0
        ? agenda.indexOf("\nexport function ", 10)
        : undefined,
    ),
    /window\.confirm/,
  );
});

test("entregas: aviso da mentorada abre a jornada e a equipe tem o menu Entregas (2.3)", () => {
  const source = readFileSync("src/components/rise-platform.tsx", "utf8");
  assert.match(source, /link === "entregas"\s*\?\s*\(scrollToDeliverables\(\), "jornada"\)/);
  assert.match(source, /<JourneyDeliverablesSection trail=\{trail\} \/>/);
  assert.match(source, /\{ label: "Entregas", view: "entregas" \}/);
  const staffViews = source.slice(
    source.indexOf("const staffViews"),
    source.indexOf("];", source.indexOf("const staffViews")),
  );
  assert.match(staffViews, /"entregas"/);
});
