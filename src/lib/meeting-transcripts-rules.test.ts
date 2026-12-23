import assert from "node:assert/strict";
import test from "node:test";

import {
  isRiseTranscriptName,
  MAX_TRANSCRIPT_CHARS,
  cleanTranscriptText,
  driveQuery,
  isTranscriptName,
  matchTranscript,
  parseTranscriptSummary,
  placementFromMatch,
  platformSnapshot,
  recordedAtFromName,
  summaryInput,
  summaryIsEmpty,
  type MeetingCandidate,
} from "../../supabase/functions/_shared/meeting-transcripts-rules";

test("nome do arquivo: reconhece transcrição e anotações do Meet", () => {
  assert.ok(isTranscriptName("RISE NOW · Consolidação – 2026/12/22 14:00 GMT-03:00 – Transcrição"));
  assert.ok(isTranscriptName("Reunião – Anotações do Gemini"));
  assert.ok(isTranscriptName("Meeting – Notes by Gemini"));
  assert.ok(!isTranscriptName("Roteiro da aula 3"));
  assert.match(driveQuery("2026-10-01T00:00:00Z"), /modifiedTime > '2026-10-01T00:00:00Z'/);
});

test("data do encontro sai do nome, com fuso", () => {
  const at = recordedAtFromName("1:1 – 2026/12/22 14:00 GMT-03:00 – Transcrição");
  assert.equal(at?.toISOString(), "2026-12-22T17:00:00.000Z");
  const semFuso = recordedAtFromName("1:1 – 2026/12/22 09:30 – Transcrição");
  assert.equal(semFuso?.toISOString(), "2026-12-22T12:30:00.000Z");
  assert.equal(recordedAtFromName("Transcrição sem data"), null);
});

test("limpa o texto e corta no limite", () => {
  assert.equal(cleanTranscriptText("\uFEFFOi  \r\n\r\n\r\n\r\nTudo bem?\t\n"), "Oi\n\nTudo bem?");
  const long = cleanTranscriptText("a".repeat(MAX_TRANSCRIPT_CHARS + 10));
  assert.ok(long.endsWith("[…transcrição cortada no limite]"));
});

const at = (iso: string) => new Date(iso);
const candidates: MeetingCandidate[] = [
  {
    id: "m-1a1",
    kind: "individual",
    enrollmentId: "e-diogo",
    startsAt: at("2026-12-22T17:00:00Z"),
    endsAt: at("2026-12-22T18:00:00Z"),
  },
  {
    id: "m-grupo",
    kind: "grupo",
    enrollmentId: null,
    startsAt: at("2026-12-22T22:00:00Z"),
    endsAt: at("2026-12-22T23:30:00Z"),
  },
  {
    id: "m-sem",
    kind: "individual",
    enrollmentId: null,
    startsAt: at("2026-12-23T13:00:00Z"),
    endsAt: at("2026-12-23T14:00:00Z"),
  },
];

test("liga ao 1:1 pelo horário, com folga de 30 min", () => {
  assert.deepEqual(matchTranscript(at("2026-12-22T16:35:00Z"), candidates), {
    kind: "um_a_um",
    meetingId: "m-1a1",
    enrollmentId: "e-diogo",
  });
  assert.deepEqual(matchTranscript(at("2026-12-22T16:20:00Z"), candidates), { kind: "nenhum" });
});

test("coletivo vira ignorada; nada bateu ou 1:1 sem mentorada vira sem_mentorada", () => {
  const coletivo = matchTranscript(at("2026-12-22T22:05:00Z"), candidates);
  assert.equal(coletivo.kind, "coletivo");
  assert.equal(placementFromMatch(at("2026-12-22T22:05:00Z"), coletivo).status, "ignorada");
  const semMentorada = matchTranscript(at("2026-12-23T13:00:00Z"), candidates);
  assert.equal(semMentorada.kind, "nenhum");
  assert.equal(
    placementFromMatch(at("2026-12-23T13:00:00Z"), semMentorada).status,
    "sem_mentorada",
  );
  assert.equal(placementFromMatch(null, { kind: "nenhum" }).status, "sem_mentorada");
  const ok = placementFromMatch(
    at("2026-12-22T17:00:00Z"),
    matchTranscript(at("2026-12-22T17:00:00Z"), candidates),
  );
  assert.deepEqual(ok, { status: "nova", meetingId: "m-1a1", enrollmentId: "e-diogo", note: null });
});

test("vale o encontro de início mais próximo quando há dois na janela", () => {
  const two: MeetingCandidate[] = [
    { ...candidates[0]!, id: "a" },
    {
      ...candidates[0]!,
      id: "b",
      enrollmentId: "e-outra",
      startsAt: at("2026-12-22T17:40:00Z"),
      endsAt: at("2026-12-22T18:20:00Z"),
    },
  ];
  const result = matchTranscript(at("2026-12-22T17:35:00Z"), two);
  assert.equal(result.kind === "um_a_um" && result.meetingId, "b");
});

test("retrato da plataforma: só o período entre o 1:1 anterior e este", () => {
  const snapshot = platformSnapshot(
    {
      stepsCompleted: [
        { title: "Forward Reflection", completedAt: "2026-11-25T12:00:00Z" },
        { title: "Onboarding", completedAt: "2026-10-16T12:00:00Z" },
      ],
      submissions: [
        { title: "Mapa do Mês 2", status: "enviada", updatedAt: "2026-12-01T10:00:00Z" },
      ],
      rise90Checkins: [
        { createdAt: "2026-12-10T10:00:00Z", mood: "advanced", nextStep: "Conversar com o gestor" },
      ],
    },
    at("2026-11-01T00:00:00Z"),
    at("2026-12-22T17:00:00Z"),
  );
  assert.deepEqual(snapshot.etapas_concluidas, ['2026-11-25: concluiu "Forward Reflection"']);
  assert.equal(snapshot.entregas.length, 1);
  assert.match(snapshot.checkins_rise90[0]!, /Conversar com o gestor/);
  assert.equal(snapshot.vazio, false);
  assert.equal(
    platformSnapshot({ stepsCompleted: [], submissions: [], rise90Checkins: [] }, null, new Date())
      .vazio,
    true,
  );
});

test("resumo da IA é validado e limpo", () => {
  const summary = parseTranscriptSummary({
    discutido: "  Conversamos sobre   a transição. ",
    decisoes: ["Focar em liderança", 3],
    combinados_mentorada: [
      { titulo: "Atualizar o LinkedIn", prazo: "2026-12-30" },
      { titulo: "Ler o material", prazo: "semana que vem" },
      { titulo: "", prazo: null },
    ],
    combinados_equipe: "não é lista",
    proximos_passos: ["Marcar o 1:1 de Consolidação"],
    feito_na_plataforma: "Concluiu o Forward Reflection.",
    extra: "ignorado",
  });
  assert.equal(summary.discutido, "Conversamos sobre a transição.");
  assert.deepEqual(summary.decisoes, ["Focar em liderança"]);
  assert.deepEqual(summary.combinados_mentorada, [
    { titulo: "Atualizar o LinkedIn", prazo: "2026-12-30" },
    { titulo: "Ler o material", prazo: null },
  ]);
  assert.deepEqual(summary.combinados_equipe, []);
  assert.equal(summaryIsEmpty(summary), false);
  assert.equal(summaryIsEmpty(parseTranscriptSummary(null)), true);
});

test("entrada da IA leva encontro, retrato e texto", () => {
  const input = JSON.parse(
    summaryInput({
      recordedAt: at("2026-12-22T17:00:00Z"),
      mentorName: "Camila Mariano",
      menteeName: "Diogo",
      snapshot: null,
      text: "Olá",
    }),
  ) as { encontro: { data: string; mentora: string }; transcricao: string };
  assert.equal(input.encontro.data, "2026-12-22");
  assert.equal(input.encontro.mentora, "Camila Mariano");
  assert.equal(input.transcricao, "Olá");
});

test("só títulos da RISE entram sem depender do horário (Ana, 23/12)", () => {
  for (const name of [
    "1:1 RISE | Marcelo Gebeluca - 2026/12/04 13:58 GMT-03:00 - Anotações do Gemini",
    "RISE NOW · Forward Reflection - 2026/11/25 16:38 GMT-03:00 - Anotações do Gemini",
    "Vigor & RISE Now - 2026/10/19 16:58 GMT-03:00 - Transcript",
    "1:1 Mapa de Clareza | Daniele - 2026/10/23 10:58 GMT-03:00 - Transcript",
  ])
    assert.equal(isRiseTranscriptName(name), true, name);
  for (const name of [
    "Encontro 1:1 · Clube do Empresário Caro - 2026/10/29 14:15 GMT-03:00 - Anotações do Gemini",
    "VLC 1:1 Refricon | Rodrigo & Camila Um & Paulo Kito - 2026/11/16 14:47 GMT-03:00 - Transcript",
    "Merlin | entregáveis e próximos passos - 2026/12/03 10:01 GMT-03:00 - Anotações do Gemini",
    "Reunião sobre franquia Enterprise - 2026/12/03 10:01 GMT-03:00 - Transcript",
  ])
    assert.equal(isRiseTranscriptName(name), false, name);
});
