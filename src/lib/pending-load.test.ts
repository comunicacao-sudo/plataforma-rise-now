import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadHistory, loadPending } from "../../supabase/functions/_shared/pending-load.ts";

type Row = Record<string, unknown>;

/** Banco falso: guarda as colunas pedidas para conferir que telefone e texto nunca são lidos. */
function fakeAdmin(tables: Record<string, Row[]>, selects: Record<string, string[]> = {}) {
  return {
    from(name: string) {
      const filters: Array<(row: Row) => boolean> = [];
      const rows = () => (tables[name] ?? []).filter((row) => filters.every((f) => f(row)));
      const q = {
        select: (columns: string) => ((selects[name] ??= []).push(columns), q),
        eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
        is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), q),
        in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), q),
        limit: () => q,
        order: () => q,
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown) =>
          Promise.resolve({ data: rows(), error: null }).then(ok),
      };
      return q;
    },
  };
}

const NOW = Date.parse("2026-12-29T15:00:00Z");

const db = () => ({
  enrollments: [
    {
      id: "e1",
      status: "ativa",
      current_month: 2,
      journey_starts_on: "2026-11-02",
      cohort_id: "c1",
      mentee_id: "m1",
      mentee: { full_name: "Bia Souza" },
    },
    {
      id: "e2",
      status: "ativa",
      current_month: 2,
      journey_starts_on: "2026-11-02",
      cohort_id: "c1",
      mentee_id: "m2",
      mentee: { full_name: "Ana Lima" },
    },
    { id: "e3", status: "desativada", mentee_id: "m3", mentee: { full_name: "Fora" } },
  ],
  journey_pillars: [{ id: "p1", current_published_version_id: "v1" }],
  enrollment_journey_versions: [],
  journey_steps: [
    {
      version_id: "v1",
      stable_key: "s1",
      title: "Mapa",
      required: true,
      month_number: 1,
      completion_rule: "final_submission",
      access_scope: "general",
      archived_at: null,
    },
    {
      version_id: "v1",
      stable_key: "s2",
      title: "1:1 do mês 2",
      required: true,
      month_number: 2,
      completion_rule: "mentor_confirmation",
      access_scope: "general",
      archived_at: null,
    },
    {
      version_id: "v1",
      stable_key: "s9",
      title: "Só da outra turma",
      required: true,
      month_number: 1,
      completion_rule: "player_ended",
      access_scope: "cohort",
      cohort_id: "c2",
      archived_at: null,
    },
  ],
  journey_step_progress: [{ enrollment_id: "e2", step_key: "s1", status: "completed" }],
  one_to_one_windows: [
    {
      id: "w1",
      enrollment_id: "e1",
      step_key: "s2",
      opens_on: "2026-12-20",
      closes_on: "2027-01-05",
    },
    {
      id: "w2",
      enrollment_id: "e2",
      step_key: "s2",
      opens_on: "2026-12-20",
      closes_on: "2027-01-05",
    },
  ],
  booking_reservations: [
    {
      id: "r1",
      enrollment_id: "e2",
      status: "confirmed",
      starts_at: "2027-01-04T13:00:00Z",
      meeting_id: "mt1",
    },
  ],
  meetings: [{ id: "mt1", journey_step_key: "s2" }],
  journey_stage_contents: [
    {
      id: "q1",
      step_key: "s1",
      content_type: "questionnaire",
      title: "Mapa de clareza",
      access_scope: "general",
      active: true,
      deleted_at: null,
    },
  ],
  journey_stage_questionnaire_responses: [
    { enrollment_id: "e2", content_id: "q1", submitted_at: "2026-12-10T12:00:00Z" },
  ],
  journey_video_progress: [],
  rise90_goals: [],
  rise90_checkins: [],
});

test("pendências de todas as ativas: a desativada fica de fora; quem tem mais vem primeiro", async () => {
  const rows = await loadPending(fakeAdmin(db()), {}, NOW);
  assert.deepEqual(
    rows.map((r: { nome: string; itens: Array<{ key: string }> }) => [
      r.nome,
      r.itens.map((i) => i.key),
    ]),
    [
      ["Bia Souza", ["agenda:w1", "questionario:q1"]],
      ["Ana Lima", []],
    ],
  );
});

test("pendências de uma pessoa só (a mentorada vê as dela)", async () => {
  const [mine] = await loadPending(fakeAdmin(db()), { menteeId: "m2" }, NOW);
  assert.equal(mine.enrollmentId, "e2");
  assert.deepEqual(mine.itens, []);
  assert.deepEqual(await loadPending(fakeAdmin(db()), { menteeId: "ninguem" }, NOW), []);
});

test("histórico: o que fez, com o canal de cada 1:1, sem ler telefone nem texto da mensagem", async () => {
  const selects: Record<string, string[]> = {};
  const tables = {
    ...db(),
    journey_step_progress: [
      {
        enrollment_id: "e1",
        step_key: "s1",
        status: "completed",
        completed_at: "2026-12-11T12:00:00Z",
        confirmation_source: "mentor",
      },
    ],
    journey_stage_questionnaire_responses: [
      { enrollment_id: "e1", content_id: "q1", submitted_at: "2026-12-10T12:00:00Z" },
    ],
    booking_reservations: [
      {
        id: "r1",
        enrollment_id: "e1",
        status: "confirmed",
        starts_at: "2027-01-04T13:00:00Z",
        created_at: "2026-12-28T18:00:00Z",
        booked_by: "staff",
      },
      {
        id: "r2",
        enrollment_id: "e1",
        status: "cancelled",
        starts_at: "2026-12-22T13:00:00Z",
        created_at: "2026-12-15T18:00:00Z",
        cancelled_at: "2026-12-16T10:00:00Z",
        booked_by: "m1",
      },
    ],
    audit_log: [{ action: "one_to_one_via_central", target: "r1" }],
    whatsapp_notifications: [
      {
        recipient_user_id: "m1",
        automation_id: "a1",
        status: "sent",
        created_at: "2026-12-27T12:00:00Z",
        sent_at: "2026-12-27T12:01:00Z",
        phone: "5511999999999",
        message: "texto privado",
      },
    ],
    whatsapp_automations: [{ id: "a1", name: "Lembrete de 1:1" }],
  };
  const history = await loadHistory(fakeAdmin(tables, selects), "e1");
  assert.deepEqual(
    history.map((e: { texto: string; canal: string }) => [e.texto, e.canal]),
    [
      ["1:1 marcado para 04/01, 10:00", "whatsapp"],
      ["WhatsApp: Lembrete de 1:1 (enviado)", "whatsapp"],
      ["1:1 de 22/12, 10:00 cancelado", "plataforma"],
      ["1:1 marcado para 22/12, 10:00", "plataforma"],
      ['Etapa "Mapa" concluída', "equipe"],
      ['Questionário "Mapa de clareza" enviado', "plataforma"],
    ],
  );
  const read = (selects["whatsapp_notifications"] ?? []).join();
  assert.doesNotMatch(read, /phone|message/);
});

test("as ações de pendência: a lista geral e a ficha são da equipe; a mentorada só vê as dela", () => {
  const backend = readFileSync("supabase/functions/rise-backend/index.ts", "utf8");
  const fn = backend.slice(backend.indexOf("async function pendenciasAction"));
  const body = fn.slice(0, fn.indexOf("\nasync function "));
  assert.match(body, /getMyPendencias[\s\S]*menteeId: c\.userId[\s\S]*responsavel === "mentorada"/);
  assert.ok(body.indexOf("await requireStaff(c)") < body.indexOf("listPendencias"));
  assert.ok(body.indexOf("await requireStaff(c)") < body.indexOf("loadHistory"));
});
