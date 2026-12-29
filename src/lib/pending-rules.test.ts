import assert from "node:assert/strict";
import test from "node:test";
import {
  OUTREACH_MIN_DAYS,
  daysBetween,
  dueForOutreach,
  pendingItems,
  todaySaoPaulo,
  type PendingInput,
  type PendingStep,
} from "../../supabase/functions/_shared/pending-rules.ts";

// 29/12/2026 ao meio-dia em Brasília.
const NOW = Date.parse("2026-12-29T15:00:00Z");

const step = (key: string, extra: Partial<PendingStep> = {}): PendingStep => ({
  stableKey: key,
  title: `Etapa ${key}`,
  required: true,
  monthNumber: 1,
  releaseAt: null,
  scheduledAt: null,
  completionRule: "player_ended",
  ...extra,
});

const base = (extra: Partial<PendingInput> = {}): PendingInput => ({
  enrollment: { id: "e1", status: "ativa", currentMonth: 2, journeyStartsOn: "2026-11-02" },
  steps: [],
  completedStepKeys: [],
  windows: [],
  reservations: [],
  questionnaires: [],
  submittedQuestionnaireIds: [],
  videos: [],
  completedVideoIds: [],
  rise90: null,
  tasks: [],
  ...extra,
});

const keys = (input: PendingInput) => pendingItems(input, NOW).map((i) => i.key);

test("matrícula que não está ativa não tem pendência", () => {
  const input = base({ steps: [step("s1")] });
  input.enrollment.status = "pausada";
  assert.deepEqual(pendingItems(input, NOW), []);
});

test("1:1: período aberto sem reserva é pendência; com reserva ativa ou etapa feita, não", () => {
  const w = { id: "w1", stepKey: "s1", opensOn: "2026-12-20", closesOn: "2027-01-05" };
  const steps = [step("s1", { title: "1:1 do mês 2", completionRule: "mentor_confirmation" })];
  const [item] = pendingItems(base({ steps, windows: [w] }), NOW);
  assert.equal(item?.tipo, "agenda");
  assert.equal(item?.texto, '1:1 de "1:1 do mês 2" liberado até 05/01 e ainda não marcado');
  assert.equal(item?.atrasoDias, 9);
  assert.equal(item?.resolvivelPorWhats, true);
  assert.deepEqual(
    keys(
      base({
        steps,
        windows: [w],
        reservations: [{ status: "confirmed", stepKey: "s1", startsAt: "2027-01-04T13:00:00Z" }],
      }),
    ),
    [],
  );
  assert.deepEqual(
    keys(
      base({
        steps,
        windows: [w],
        reservations: [{ status: "cancelled", stepKey: "s1", startsAt: "2027-01-04T13:00:00Z" }],
      }),
    ),
    ["agenda:w1"],
  );
  assert.deepEqual(keys(base({ steps, windows: [w], completedStepKeys: ["s1"] })), []);
  assert.deepEqual(keys(base({ steps, windows: [{ ...w, opensOn: "2027-01-02" }] })), []);
});

test("1:1 com prazo vencido continua pendente, com o texto do prazo", () => {
  const items = pendingItems(
    base({ windows: [{ id: "w1", stepKey: null, opensOn: "2026-12-01", closesOn: "2026-12-15" }] }),
    NOW,
  );
  assert.equal(items[0]?.texto, "1:1 não marcado (o prazo era 15/12)");
});

test("questionário de etapa liberada e não enviado; enviado ou de etapa bloqueada, não", () => {
  const steps = [
    step("s1", { releaseAt: "2026-12-10T12:00:00Z", completionRule: "final_submission" }),
    step("s2", { monthNumber: 3 }),
    step("s3", { releaseAt: "2027-01-10T12:00:00Z" }),
  ];
  const questionnaires = [
    { contentId: "q1", title: "Mapa", stepKey: "s1" },
    { contentId: "q2", title: "Futuro", stepKey: "s2" },
    { contentId: "q3", title: "Ainda não", stepKey: "s3" },
  ];
  const items = pendingItems(base({ steps, questionnaires }), NOW);
  assert.deepEqual(
    items.map((i) => [i.key, i.desde, i.atrasoDias]),
    [["questionario:q1", "2026-12-10", 19]],
  );
  assert.deepEqual(keys(base({ steps, questionnaires, submittedQuestionnaireIds: ["q1"] })), []);
});

test("etapa da mentorada sem data usa o início do mês da jornada; a da mentora é da equipe", () => {
  const steps = [
    step("s1", { monthNumber: 2 }),
    step("s2", { completionRule: "mentor_confirmation", scheduledAt: "2026-12-01T13:00:00Z" }),
    step("s3", { required: false }),
  ];
  const items = pendingItems(base({ steps }), NOW);
  const s1 = items.find((i) => i.key === "etapa:s1");
  assert.equal(s1?.desde, "2026-12-02");
  assert.equal(s1?.responsavel, "mentorada");
  const s2 = items.find((i) => i.key === "etapa:s2");
  assert.equal(s2?.responsavel, "equipe");
  assert.match(s2?.texto ?? "", /aguardando confirmação da equipe/);
  assert.equal(
    items.some((i) => i.key === "etapa:s3"),
    false,
  );
});

test("a etapa com questionário não aparece duas vezes para a mentorada", () => {
  const steps = [step("s1", { completionRule: "final_submission" })];
  assert.deepEqual(
    keys(base({ steps, questionnaires: [{ contentId: "q1", title: "Mapa", stepKey: "s1" }] })),
    ["questionario:q1"],
  );
});

test("atividade dentro de aula é opcional e nunca vira pendência (Ana, 29/12)", () => {
  const steps = [
    step("aula", { format: "recorded_class" }),
    step("vivo", { format: "live_group" }),
    step("quest", { format: "questionnaire", completionRule: "final_submission" }),
  ];
  const questionnaires = [
    { contentId: "a1", title: "Atividade", stepKey: "aula" },
    { contentId: "a2", title: "Atividade ao vivo", stepKey: "vivo" },
    { contentId: "q1", title: "Perfil", stepKey: "quest" },
  ];
  const videos = [{ contentId: "v1", title: "Aula 1", stepKey: "aula" }];
  assert.deepEqual(keys(base({ steps, questionnaires, videos })).sort(), [
    "aula:v1",
    "etapa:vivo",
    "questionario:q1",
  ]);
});

test("aula não assistida de etapa liberada; assistida ou etapa concluída, não", () => {
  const steps = [step("s1")];
  const videos = [
    { contentId: "v1", title: "Aula 1", stepKey: "s1" },
    { contentId: "v2", title: "Aula 2", stepKey: "s1" },
  ];
  assert.deepEqual(keys(base({ steps, videos, completedVideoIds: ["v1"] })), ["aula:v2"]);
  assert.deepEqual(keys(base({ steps, videos, completedStepKeys: ["s1"] })), []);
});

test("RISE 90 parado usa a regra do painel (14 dias)", () => {
  const items = pendingItems(
    base({
      rise90: { month: 4, hasGoal: true, activityDates: ["2026-12-01T12:00:00Z"] },
    }),
    NOW,
  );
  assert.equal(items[0]?.texto, "RISE 90 sem atualização há 28 dias");
  assert.equal(items[0]?.atrasoDias, 14);
  assert.deepEqual(
    keys(base({ rise90: { month: 4, hasGoal: true, activityDates: ["2026-12-25T12:00:00Z"] } })),
    [],
  );
});

test("tarefa vence no dia seguinte ao prazo; feita não conta; a da equipe não vai por WhatsApp", () => {
  const tasks = [
    {
      id: "t1",
      title: "Enviar planilha",
      dueDate: "2026-12-20",
      doneAt: null,
      responsible: "mentorada" as const,
    },
    {
      id: "t2",
      title: "Hoje ainda vale",
      dueDate: "2026-12-29",
      doneAt: null,
      responsible: "mentorada" as const,
    },
    {
      id: "t3",
      title: "Feita",
      dueDate: "2026-12-01",
      doneAt: "2026-12-02T10:00:00Z",
      responsible: "mentorada" as const,
    },
    {
      id: "t4",
      title: "Mandar material",
      dueDate: "2026-12-10",
      doneAt: null,
      responsible: "equipe" as const,
    },
  ];
  const items = pendingItems(base({ tasks }), NOW);
  assert.deepEqual(
    items.map((i) => [i.key, i.atrasoDias, i.resolvivelPorWhats]),
    [
      ["tarefa:t4", 19, false],
      ["tarefa:t1", 9, true],
    ],
  );
  assert.equal(items[1]?.texto, 'Tarefa "Enviar planilha" venceu em 20/12');
});

test("ordem: 1:1 primeiro, depois tarefa, questionário, etapa, aula e RISE 90; mais atrasado antes", () => {
  const steps = [step("s1"), step("s2", { releaseAt: "2026-12-26T12:00:00Z" })];
  const items = pendingItems(
    base({
      steps,
      videos: [{ contentId: "v1", title: "Aula", stepKey: "s1" }],
      windows: [{ id: "w1", stepKey: null, opensOn: "2026-12-28", closesOn: "2027-01-05" }],
    }),
    NOW,
  );
  assert.deepEqual(
    items.map((i) => i.key),
    ["agenda:w1", "etapa:s2", "aula:v1"],
  );
});

test("lote da data X: só da mentorada, com 7 dias ou mais; o 1:1 entra já", () => {
  const steps = [
    step("velha", { releaseAt: "2026-12-01T12:00:00Z" }),
    step("nova", { releaseAt: "2026-12-26T12:00:00Z" }),
    step("mentora", { completionRule: "mentor_confirmation", releaseAt: "2026-12-01T12:00:00Z" }),
  ];
  const items = pendingItems(
    base({
      steps,
      windows: [{ id: "w1", stepKey: null, opensOn: "2026-12-28", closesOn: "2027-01-05" }],
    }),
    NOW,
  );
  assert.equal(OUTREACH_MIN_DAYS, 7);
  assert.deepEqual(
    dueForOutreach(items).map((i) => i.key),
    ["agenda:w1", "etapa:velha"],
  );
});

test("datas em Brasília: 23h30 do dia 29 ainda é dia 29", () => {
  assert.equal(todaySaoPaulo(Date.parse("2026-12-30T02:30:00Z")), "2026-12-29");
  assert.equal(daysBetween("2026-12-20", "2026-12-29"), 9);
  assert.equal(daysBetween("2026-10-25", "2026-11-05"), 11);
});

test("etapa da mentora: com 1:1 no futuro não é pendência; depois do encontro, vira da equipe", () => {
  const steps = [step("s1", { title: "1:1", completionRule: "mentor_confirmation" })];
  const windows = [{ id: "w1", stepKey: "s1", opensOn: "2026-12-01", closesOn: "2026-12-20" }];
  const future = { status: "confirmed", stepKey: "s1", startsAt: "2027-01-04T13:00:00Z" };
  assert.deepEqual(keys(base({ steps, windows, reservations: [future] })), []);
  const past = { status: "confirmed", stepKey: "s1", startsAt: "2026-12-18T13:00:00Z" };
  const items = pendingItems(base({ steps, windows, reservations: [past] }), NOW);
  assert.deepEqual(
    items.map((i) => [i.key, i.responsavel, i.desde, i.atrasoDias]),
    [["etapa:s1", "equipe", "2026-12-18", 11]],
  );
  assert.deepEqual(dueForOutreach(items), []);
});
