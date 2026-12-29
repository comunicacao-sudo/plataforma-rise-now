import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  loadHistory,
  loadPending,
  loadTasks,
} from "../../supabase/functions/_shared/pending-load.ts";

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

test("tarefas combinadas: a vencida vira pendência e entra no histórico; removida some", async () => {
  const tables = {
    ...db(),
    mentee_tasks: [
      {
        id: "t1",
        enrollment_id: "e2",
        title: "Enviar planilha",
        due_date: "2026-12-20",
        responsible: "mentorada",
        done_at: null,
        deleted_at: null,
        created_at: "2026-12-15T12:00:00Z",
      },
      {
        id: "t2",
        enrollment_id: "e2",
        title: "Removida",
        due_date: "2026-12-01",
        responsible: "mentorada",
        done_at: null,
        deleted_at: "2026-12-02T00:00:00Z",
        created_at: "2026-11-30T12:00:00Z",
      },
      {
        id: "t3",
        enrollment_id: "e2",
        title: "Feita",
        due_date: "2026-12-01",
        responsible: "mentorada",
        done_at: "2026-12-05T12:00:00Z",
        done_channel: "whatsapp",
        deleted_at: null,
        created_at: "2026-11-30T12:00:00Z",
      },
    ],
  };
  const [mine] = await loadPending(fakeAdmin(tables), { menteeId: "m2" }, NOW);
  assert.deepEqual(
    mine.itens.map((i: { key: string }) => i.key),
    ["tarefa:t1"],
  );
  const history = await loadHistory(fakeAdmin(tables), "e2");
  const texts = history.map((e: { texto: string; canal: string }) => `${e.texto} | ${e.canal}`);
  assert.ok(texts.includes('Tarefa "Feita" feita | whatsapp'));
  assert.ok(texts.includes('Tarefa combinada: "Enviar planilha" | equipe'));
  assert.equal(
    texts.some((t: string) => t.includes("Removida")),
    false,
  );
  const tasks = await loadTasks(fakeAdmin(tables), "e2");
  assert.deepEqual(
    tasks.map((t: { id: string }) => t.id),
    ["t1", "t3"],
  );
});

test("sem a tabela de tarefas (antes da migração), as pendências seguem funcionando", async () => {
  const admin = fakeAdmin(db());
  const original = admin.from.bind(admin);
  const broken = {
    from(name: string) {
      if (name !== "mentee_tasks") return original(name);
      const q = {
        select: () => q,
        in: () => q,
        is: () => q,
        limit: () => q,
        then: (ok: (v: unknown) => unknown) =>
          Promise.resolve({ data: null, error: { message: "relation does not exist" } }).then(ok),
      };
      return q;
    },
  };
  const rows = await loadPending(broken, {}, NOW);
  assert.equal(rows.length, 2);
});

test("tarefas: criar e remover só a equipe; dar baixa a equipe ou a dona da tarefa", () => {
  const backend = readFileSync("supabase/functions/rise-backend/index.ts", "utf8");
  const fn = backend.slice(backend.indexOf("async function menteeTaskAction"));
  const body = fn.slice(0, fn.indexOf("\nasync function "));
  const create = body.slice(body.indexOf('action === "createMenteeTask"'));
  assert.match(create.slice(0, 120), /await requireStaff\(c\)/);
  assert.match(body, /removeMenteeTask[\s\S]{0,80}if \(!staff\) throw/);
  assert.match(body, /mentee_id === c\.userId && task\.responsible === "mentorada"/);
  assert.match(body, /if \(!staff && !own\) throw/);
  assert.doesNotMatch(body, /\.delete\(/);
});

test("não cobrar: só de uma participante ou de todas; a dispensa some das pendências e fica listada", async () => {
  const tables = {
    ...db(),
    pending_dismissals: [
      {
        id: "d1",
        enrollment_id: "e1",
        pending_key: "agenda:w1",
        dismissed_at: "2026-12-29T12:00:00Z",
        restored_at: null,
      },
      {
        id: "d2",
        enrollment_id: null,
        pending_key: "questionario:q1",
        dismissed_at: "2026-12-29T12:00:00Z",
        restored_at: null,
      },
      {
        id: "d3",
        enrollment_id: "e1",
        pending_key: "rise90",
        dismissed_at: "2026-12-01T12:00:00Z",
        restored_at: "2026-12-02T12:00:00Z",
      },
    ],
  };
  const [bia] = await loadPending(fakeAdmin(tables), { menteeId: "m1" }, NOW);
  assert.deepEqual(bia.itens, []);
  assert.deepEqual(
    bia.dispensadas.map((d: { key: string; dispensaId: string; paraTodas: boolean }) => [
      d.key,
      d.dispensaId,
      d.paraTodas,
    ]),
    [
      ["agenda:w1", "d1", false],
      ["questionario:q1", "d2", true],
    ],
  );
  // Sem a tabela de dispensas (antes da migração), nada fica dispensado.
  const [semTabela] = await loadPending(fakeAdmin(db()), { menteeId: "m1" }, NOW);
  assert.deepEqual(
    semTabela.itens.map((i: { key: string }) => i.key),
    ["agenda:w1", "questionario:q1"],
  );
});

test("não cobrar: só a equipe; 'de todas' só para aula, questionário e etapa; voltar não apaga", () => {
  const backend = readFileSync("supabase/functions/rise-backend/index.ts", "utf8");
  const fn = backend.slice(backend.indexOf("async function pendingDismissAction"));
  const body = fn.slice(0, fn.indexOf("\nasync function "));
  assert.match(body.slice(0, 200), /await requireStaff\(c\)/);
  assert.match(body, /forAll && !SHARED_KINDS\.includes/);
  assert.match(body, /restored_at: now/);
  assert.doesNotMatch(body, /\.delete\(/);
  const list = backend.slice(backend.indexOf('action === "listPendencias"'));
  assert.match(list.slice(0, 300), /dispensadas: dispensadas\.length/);
});
