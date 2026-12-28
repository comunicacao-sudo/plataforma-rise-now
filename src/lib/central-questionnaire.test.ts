import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CentralError,
  handleCentral,
  interpretReply,
  phoneVariants,
} from "../../supabase/functions/_shared/central-questionnaire.ts";
import {
  QuestionnaireError,
  cleanSubmission,
  questionsOf,
  submitStageResponse,
} from "../../supabase/functions/_shared/questionnaire-core.ts";

type Row = Record<string, unknown>;
type Pergunta = {
  id: string;
  numero: number;
  total: number;
  tipo: string;
  opcoes: Array<{ n: number; texto: string }>;
};
type Out = {
  nome?: string;
  respostaId?: string;
  gravado?: boolean;
  fim?: boolean;
  ok?: boolean;
  jaEnviado?: boolean;
  pergunta: Pergunta;
  faltando: Array<{ id: string }>;
  pendentes: Array<{
    kind: string;
    situacao: string;
    total: number;
    respondidas: number;
    aviso: string;
  }>;
  convites: unknown[];
};
const call = (...args: Parameters<typeof handleCentral>) => handleCentral(...args) as Promise<Out>;

/** Banco em memória com o pedaço da API do supabase-js que o núcleo usa. */
function fakeDb(seed: Record<string, Row[]>) {
  const tables: Record<string, Row[]> = {};
  for (const [name, rows] of Object.entries(seed)) tables[name] = rows.map((r) => ({ ...r }));
  let seq = 0;
  const rpcCalls: string[] = [];
  const completed = new Set<string>();

  function from(table: string) {
    const filters: Array<(row: Row) => boolean> = [];
    let op: "select" | "upsert" | "update" | "insert" = "select";
    let payload: Row = {};
    let opts: Row = {};
    let max = Infinity;
    const rows = () => (tables[table] ??= []);

    function run(): Row[] {
      if (op === "insert") {
        if (
          table === "journey_stage_questionnaire_responses" &&
          rows().some(
            (r) =>
              r["content_id"] === payload["content_id"] &&
              r["enrollment_id"] === payload["enrollment_id"],
          )
        )
          throw Object.assign(new Error("duplicate"), { code: "23505" });
        const created = { id: `id-${++seq}`, ...payload };
        rows().push(created);
        return [created];
      }
      if (op === "upsert") {
        const keys = String(opts["onConflict"] ?? "id").split(",");
        const found = rows().find((r) => keys.every((k) => r[k] === payload[k]));
        if (found) {
          if (opts["ignoreDuplicates"]) return [];
          Object.assign(found, payload);
          return [found];
        }
        const created = { id: `id-${++seq}`, ...payload };
        rows().push(created);
        return [created];
      }
      const matched = rows().filter((r) => filters.every((f) => f(r)));
      if (op === "update") {
        for (const r of matched) Object.assign(r, payload);
        return matched;
      }
      return matched.slice(0, max);
    }

    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), chain),
      neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), chain),
      in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), chain),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), chain),
      not: (k: string, _op: string, v: unknown) => (
        filters.push((r) => (r[k] ?? null) !== v),
        chain
      ),
      order: () => chain,
      limit: (n: number) => ((max = n), chain),
      upsert: (p: Row, o: Row = {}) => ((op = "upsert"), (payload = p), (opts = o), chain),
      update: (p: Row) => ((op = "update"), (payload = p), chain),
      insert: (p: Row) => ((op = "insert"), (payload = p), chain),
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      single: async () => {
        const row = run()[0];
        return row ? { data: row, error: null } : { data: null, error: { message: "not found" } };
      },
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
        let out: { data: Row[] | null; error: unknown };
        try {
          out = { data: run(), error: null };
        } catch (error) {
          out = { data: null, error };
        }
        return Promise.resolve(out).then(resolve, reject);
      },
    };
    return chain;
  }

  return {
    tables,
    rpcCalls,
    admin: {
      from,
      // Como no banco: a conclusão automática só devolve true na primeira vez.
      rpc: async (name: string, args: Record<string, unknown> = {}) => {
        rpcCalls.push(name);
        const key = `${name}:${String(args["p_enrollment_id"])}:${String(args["p_step_key"])}`;
        const first = !completed.has(key);
        completed.add(key);
        return { data: first, error: null };
      },
    },
  };
}

const PHONE = "5511988887777";

type Db = ReturnType<typeof fakeDb>;
const T = (db: Db, name: string): Row[] => db.tables[name] ?? [];
const R = (db: Db, name: string): Row => T(db, name)[0] ?? {};

function seed() {
  return fakeDb({
    enrollments: [
      {
        id: "e1",
        program_id: "p1",
        cohort_id: null,
        mentee_id: "u1",
        current_month: 1,
        status: "ativa",
        created_at: "2026-10-01",
      },
      {
        id: "e2",
        program_id: "p1",
        cohort_id: null,
        mentee_id: "u2",
        current_month: 1,
        status: "ativa",
        created_at: "2026-10-01",
      },
    ],
    journey_pillars: [
      {
        id: "pi1",
        name: "Reflexão",
        position: 1,
        program_id: "p1",
        current_published_version_id: "v1",
      },
    ],
    enrollment_journey_versions: [],
    journey_steps: [
      {
        version_id: "v1",
        stable_key: "s1",
        title: "Forward Reflection",
        resource_type: "questionnaire",
        month_number: 1,
        release_at: null,
        position: 1,
        access_scope: "general",
        archived_at: null,
      },
      {
        version_id: "v1",
        stable_key: "s2",
        title: "Mês 3",
        resource_type: "questionnaire",
        month_number: 3,
        release_at: null,
        position: 2,
        access_scope: "general",
        archived_at: null,
      },
    ],
    journey_stage_contents: [
      {
        id: "q1",
        step_key: "s1",
        pillar_id: "pi1",
        content_type: "questionnaire",
        title: "Forward Reflection",
        access_scope: "general",
        active: true,
        deleted_at: null,
        position: 1,
        questionnaire: {
          questions: [
            { id: "a", type: "long_text", prompt: "O que aconteceu?" },
            {
              id: "b",
              type: "single_choice",
              prompt: "Como se sentiu?",
              options: ["Calmo", "Irritado"],
            },
            { id: "c", type: "long_text", prompt: "Algo mais?", required: false },
          ],
        },
      },
      {
        id: "q2",
        step_key: "s2",
        pillar_id: "pi1",
        content_type: "questionnaire",
        title: "Bloqueado",
        access_scope: "general",
        active: true,
        deleted_at: null,
        position: 1,
        questionnaire: { questions: [{ id: "x", type: "long_text", prompt: "?" }] },
      },
    ],
    journey_stage_questionnaire_responses: [],
    journey_content_progress: [],
    profiles: [
      { id: "u1", full_name: "Diogo Barboza", phone: "(11) 98888-7777" },
      { id: "u2", full_name: "Outra Pessoa", phone: "11977776666" },
      { id: "u3", full_name: "Mais Uma", phone: "11977776666" },
    ],
    whatsapp_contact_permissions: [
      { user_id: "u1", authorized: true, phone: PHONE },
      { user_id: "u2", authorized: true, phone: "5511977776666" },
      { user_id: "u3", authorized: true, phone: "5511977776666" },
    ],
  });
}

async function code(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CentralError) return `${error.code}:${error.status}`;
    if (error instanceof QuestionnaireError) return `${error.code}:${error.status}`;
    throw error;
  }
  return "ok";
}

test("telefone: aceita formatos com e sem 55 e com e sem o nono dígito", () => {
  assert.deepEqual(phoneVariants("(11) 98888-7777").sort(), ["551188887777", "5511988887777"]);
  assert.deepEqual(phoneVariants("551188887777").sort(), ["551188887777", "5511988887777"]);
  assert.deepEqual(phoneVariants("123"), []);
});

test("número desconhecido, em duas contas ou sem aceite: resposta neutra", async () => {
  const db = seed();
  assert.equal(
    await code(handleCentral(db.admin, "pendentes", { telefone: "5521911112222" })),
    "desconhecido:404",
  );
  assert.equal(
    await code(handleCentral(db.admin, "pendentes", { telefone: "11977776666" })),
    "sem_aceite:404",
  );
  R(db, "whatsapp_contact_permissions")["authorized"] = false;
  assert.equal(
    await code(handleCentral(db.admin, "pendentes", { telefone: PHONE })),
    "sem_aceite:404",
  );
});

test("rota e corpo inválidos", async () => {
  const db = seed();
  assert.equal(
    await code(handleCentral(db.admin, "apagar", { telefone: PHONE })),
    "rota_desconhecida:404",
  );
  assert.equal(await code(handleCentral(db.admin, "pendentes", {})), "dados_invalidos:400");
  assert.equal(
    await code(
      handleCentral(db.admin, "resposta", { telefone: PHONE, respostaId: "r", perguntaId: "a" }),
    ),
    "dados_invalidos:400",
  );
});

test("pendentes: só o que está liberado e não foi enviado, com o aviso de privacidade", async () => {
  const db = seed();
  const out = await call(db.admin, "pendentes", { telefone: PHONE }, { appUrl: "https://x.test" });
  assert.equal(out.nome, "Diogo");
  assert.deepEqual(
    out.pendentes.map((p) => p.kind),
    ["q1"],
  );
  assert.equal(out.pendentes[0]?.situacao, "nao-iniciado");
  assert.equal(out.pendentes[0]?.total, 3);
  assert.match(out.pendentes[0]?.aviso, /transcritos/);
});

test("fluxo completo pelo WhatsApp, com aviso à mentora uma vez só", async () => {
  const db = seed();
  let notices = 0;
  const ctx = { onStepCompleted: async () => void (notices += 1) };

  const first = await call(db.admin, "proxima", { telefone: PHONE, kind: "q1" }, ctx);
  assert.equal(first.pergunta.numero, 1);
  assert.equal(first.pergunta.total, 3);
  assert.equal(first.pergunta.tipo, "aberta");
  const respostaId = first.respostaId;
  const draft = R(db, "journey_stage_questionnaire_responses");
  assert.equal(draft["submitted_at"], null);

  const second = await call(db.admin, "resposta", {
    telefone: PHONE,
    respostaId,
    perguntaId: "a",
    texto: "  Um funcionário mentiu  ",
    mensagemId: "m1",
  });
  assert.equal(second.gravado, true);
  assert.equal(second.pergunta.tipo, "escolha_unica");
  assert.deepEqual(second.pergunta.opcoes, [
    { n: 1, texto: "Calmo" },
    { n: 2, texto: "Irritado" },
  ]);
  assert.equal((draft["answers"] as Record<string, string>)["a"], "Um funcionário mentiu");

  assert.equal(
    await code(
      handleCentral(db.admin, "resposta", {
        telefone: PHONE,
        respostaId,
        perguntaId: "b",
        opcoes: [3],
      }),
    ),
    "opcao_invalida:400",
  );
  const third = await call(db.admin, "resposta", {
    telefone: PHONE,
    respostaId,
    perguntaId: "b",
    opcoes: [2],
  });
  assert.equal(third.pergunta.id, "c");
  const end = await call(db.admin, "resposta", {
    telefone: PHONE,
    respostaId,
    perguntaId: "c",
    pular: true,
  });
  assert.equal(end.fim, true);
  assert.deepEqual(end.faltando, []);

  assert.deepEqual(
    await handleCentral(db.admin, "concluir", { telefone: PHONE, respostaId }, ctx),
    { ok: true, jaEnviado: false },
  );
  assert.ok(draft["submitted_at"]);
  assert.deepEqual(draft["answers"], { a: "Um funcionário mentiu", b: "Irritado", c: "" });
  assert.equal(notices, 1);
  assert.equal(R(db, "journey_content_progress")["completed"], true);

  assert.deepEqual(
    await handleCentral(db.admin, "concluir", { telefone: PHONE, respostaId }, ctx),
    { ok: true, jaEnviado: true },
  );
  assert.equal(notices, 1);
  assert.equal(
    await code(
      handleCentral(db.admin, "resposta", {
        telefone: PHONE,
        respostaId,
        perguntaId: "a",
        texto: "mudei",
      }),
    ),
    "ja_concluido:409",
  );
  assert.equal((draft["answers"] as Record<string, string>)["a"], "Um funcionário mentiu");
  const after = await call(db.admin, "pendentes", { telefone: PHONE });
  assert.deepEqual(after.pendentes, []);
});

test("retoma de onde parou e não conclui com obrigatória faltando", async () => {
  const db = seed();
  const first = await call(db.admin, "proxima", { telefone: PHONE, kind: "q1" });
  await handleCentral(db.admin, "resposta", {
    telefone: PHONE,
    respostaId: first.respostaId,
    perguntaId: "a",
    texto: "x",
  });
  const again = await call(db.admin, "proxima", { telefone: PHONE, kind: "q1" });
  assert.equal(again.respostaId, first.respostaId);
  assert.equal(again.pergunta.id, "b");
  const pend = await call(db.admin, "pendentes", { telefone: PHONE });
  assert.equal(pend.pendentes[0]?.situacao, "em-andamento");
  assert.equal(pend.pendentes[0]?.respondidas, 1);
  const out = await call(db.admin, "concluir", {
    telefone: PHONE,
    respostaId: first.respostaId,
  });
  assert.equal(out.ok, false);
  assert.deepEqual(
    out.faltando.map((f) => f.id),
    ["b"],
  );
});

test("pergunta específica, desatualizada, obrigatória e resposta de outra pessoa", async () => {
  const db = seed();
  const first = await call(db.admin, "proxima", { telefone: PHONE, kind: "q1" });
  const asked = await call(db.admin, "proxima", {
    telefone: PHONE,
    respostaId: first.respostaId,
    perguntaId: "c",
  });
  assert.equal(asked.pergunta.numero, 3);
  assert.equal(
    await code(
      handleCentral(db.admin, "resposta", {
        telefone: PHONE,
        respostaId: first.respostaId,
        perguntaId: "zz",
        texto: "x",
      }),
    ),
    "pergunta_desatualizada:409",
  );
  assert.equal(
    await code(
      handleCentral(db.admin, "resposta", {
        telefone: PHONE,
        respostaId: first.respostaId,
        perguntaId: "a",
        pular: true,
      }),
    ),
    "obrigatoria:400",
  );
  T(db, "journey_stage_questionnaire_responses").push({
    id: "alheia",
    content_id: "q1",
    enrollment_id: "e2",
    user_id: "u2",
    answers: {},
    submitted_at: null,
  });
  assert.equal(
    await code(handleCentral(db.admin, "proxima", { telefone: PHONE, respostaId: "alheia" })),
    "resposta_nao_encontrada:404",
  );
});

test("questionário bloqueado não começa pelo WhatsApp", async () => {
  const db = seed();
  assert.equal(
    await code(handleCentral(db.admin, "proxima", { telefone: PHONE, kind: "q2" })),
    "etapa_bloqueada:403",
  );
});

test("começou pelo site? O WhatsApp continua do rascunho; enviado pelo site fica travado", async () => {
  const db = seed();
  T(db, "journey_stage_questionnaire_responses").push({
    id: "r-site",
    content_id: "q1",
    enrollment_id: "e1",
    user_id: "u1",
    answers: { a: "pelo site" },
    submitted_at: null,
  });
  const next = await call(db.admin, "proxima", { telefone: PHONE, kind: "q1" });
  assert.equal(next.respostaId, "r-site");
  assert.equal(next.pergunta.id, "b");
  R(db, "journey_stage_questionnaire_responses")["submitted_at"] = "2026-12-20T10:00:00Z";
  assert.equal(
    await code(handleCentral(db.admin, "proxima", { telefone: PHONE, kind: "q1" })),
    "ja_concluido:409",
  );
});

test("convites: só quem tem aceite, sem número em duas contas, e ainda não começou", async () => {
  const db = seed();
  const out = await call(db.admin, "convites", {});
  assert.deepEqual(out.convites, [
    { telefone: PHONE, primeiroNome: "Diogo", kind: "q1", titulo: "Forward Reflection" },
  ]);
  await handleCentral(db.admin, "proxima", { telefone: PHONE, kind: "q1" });
  const later = await call(db.admin, "convites", {});
  assert.deepEqual(later.convites, []);
});

test("site: reenviar um questionário já enviado é recusado (Ana, 23/12)", async () => {
  const db = seed();
  const row = { ...R(db, "journey_stage_contents"), step: { resource_type: "questionnaire" } };
  const answers = cleanSubmission(questionsOf(row), { a: "x", b: "Calmo" });
  const args = {
    rows: [row],
    row,
    enrollmentId: "e1",
    userId: "u1",
    answers,
    onStepCompleted: async () => {},
  };
  assert.deepEqual(await submitStageResponse(db.admin, args), {
    ok: true,
    submitted: true,
    stepCompleted: true,
  });
  assert.equal(await code(submitStageResponse(db.admin, args)), "ja_concluido:409");
});

test("site: mesmas mensagens de validação de antes", () => {
  const questions = questionsOf(R(seed(), "journey_stage_contents"));
  assert.throws(
    () => cleanSubmission(questions, { b: "Calmo" }),
    /Responda todas as perguntas obrigatórias/,
  );
  assert.throws(
    () => cleanSubmission(questions, { a: "x", b: "Outro" }),
    /respostas selecionadas é inválida/,
  );
  const long = cleanSubmission(questions, { a: "x".repeat(20000), b: "Calmo" }) as Record<
    string,
    string
  >;
  assert.equal(long["a"]?.length, 10000);
});

test("escolha também aceita o texto exato da opção", () => {
  const question = {
    id: "b",
    prompt: "?",
    type: "single_choice",
    required: true,
    options: ["Calmo", "Irritado"],
  };
  assert.equal(interpretReply(question, { texto: "irritado" }), "Irritado");
  assert.throws(
    () => interpretReply(question, { opcoes: [1, 2] }),
    (e: unknown) => (e as { code?: string }).code === "uma_opcao_so",
  );
  assert.throws(
    () => interpretReply(question, { texto: "talvez" }),
    (e: unknown) => (e as { code?: string }).code === "formato_invalido",
  );
});

test("enviado com a etapa parada no meio: a nova tentativa conclui a etapa e avisa uma vez", async () => {
  const db = seed();
  const row = { ...R(db, "journey_stage_contents"), step: { resource_type: "questionnaire" } };
  const answers = cleanSubmission(questionsOf(row), { a: "x", b: "Calmo" });
  let notices = 0;
  let progressFails = true;
  const realFrom = db.admin.from;
  const admin = {
    ...db.admin,
    from: (table: string) => {
      const chain = realFrom(table) as Record<string, unknown>;
      if (table === "journey_content_progress" && progressFails) {
        progressFails = false;
        return {
          ...chain,
          select: () => ({
            eq: () => ({
              eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: "x" } }) }),
            }),
          }),
        };
      }
      return chain;
    },
  };
  const args = {
    rows: [row],
    row,
    enrollmentId: "e1",
    userId: "u1",
    answers,
    onStepCompleted: async () => {
      notices += 1;
    },
  };
  await assert.rejects(submitStageResponse(admin, args), /não foi possível atualizar o progresso/);
  assert.ok(R(db, "journey_stage_questionnaire_responses")["submitted_at"]);
  // A nova tentativa recusa a troca de respostas, mas termina a etapa antes.
  assert.equal(
    await code(submitStageResponse(admin, { ...args, answers: { a: "outra", b: "Irritado" } })),
    "ja_concluido:409",
  );
  assert.deepEqual(R(db, "journey_stage_questionnaire_responses")["answers"], answers);
  assert.ok(db.rpcCalls.includes("complete_automatic_journey_step"));
  assert.equal(notices, 1);
});

test("dois envios ao mesmo tempo: só o primeiro grava", async () => {
  const db = seed();
  T(db, "journey_stage_questionnaire_responses").push({
    id: "r1",
    content_id: "q1",
    enrollment_id: "e1",
    user_id: "u1",
    answers: {},
    submitted_at: null,
  });
  const row = { ...R(db, "journey_stage_contents"), step: { resource_type: "questionnaire" } };
  const base = {
    rows: [row],
    row,
    enrollmentId: "e1",
    userId: "u1",
    onStepCompleted: async () => {},
  };
  const first = cleanSubmission(questionsOf(row), { a: "primeiro", b: "Calmo" });
  const second = cleanSubmission(questionsOf(row), { a: "segundo", b: "Irritado" });
  const results = await Promise.all([
    code(submitStageResponse(db.admin, { ...base, answers: first })),
    code(submitStageResponse(db.admin, { ...base, answers: second })),
  ]);
  assert.deepEqual(results.sort(), ["ja_concluido:409", "ok"]);
  assert.equal(T(db, "journey_stage_questionnaire_responses").length, 1);
});

test("site: questionário enviado aparece travado, sem botão de reenviar", () => {
  const form = readFileSync("src/components/journey-content.tsx", "utf8");
  assert.doesNotMatch(form, /Atualizar respostas/);
  assert.match(form, /const locked = Boolean\(query\.data\?\.submitted\)/);
  assert.match(form, /Depois do envio, elas não podem ser alteradas/);
});
