import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { assessmentPdfTitle } from "./assessment-pdf";

test("nome do PDF leva o nome de quem participa", () => {
  assert.equal(assessmentPdfTitle("Diogo Souza"), "Mapeamento RISE - Diogo Souza");
});

test("nome do PDF remove caracteres que quebram o arquivo", () => {
  assert.equal(assessmentPdfTitle('  Ana/Luiza: "teste"  '), "Mapeamento RISE - Ana Luiza teste");
  assert.equal(assessmentPdfTitle("  "), "Mapeamento RISE");
});

test("PDF do mapeamento fica só na visão da equipe e sem orientações privadas", () => {
  const report = readFileSync("src/components/rise-assessment.tsx", "utf8");
  const mentorContent = report.slice(report.indexOf("export function AssessmentMentorContent"));
  const menteeArea = report.slice(0, report.indexOf("export function AssessmentMentorContent"));
  assert.match(mentorContent, /<AssessmentPdfButton/);
  assert.doesNotMatch(menteeArea, /<AssessmentPdfButton/);
  const printDoc = readFileSync("src/components/assessment-print.tsx", "utf8");
  for (const privateField of ["mentor_guidance", "mentor_conversation_agenda", "evidence_notes"]) {
    // Qualquer uso do campo privado no documento impresso (ai.x, ai?.x ou destructuring).
    assert.doesNotMatch(printDoc, new RegExp(`\\b${privateField}\\b`));
  }
});
