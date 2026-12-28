import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { handleAgenda, slotLabel } from "../../supabase/functions/_shared/central-agenda.ts";
import { CentralError } from "../../supabase/functions/_shared/central-questionnaire.ts";

type Row = Record<string, unknown>;
type Slot = { inicio: string; rotulo: string };
type Out = {
  ok?: boolean;
  nome?: string;
  jaMarcado?: boolean;
  jaCancelado?: boolean;
  antigoCancelado?: boolean;
  reservaId?: string;
  rotulo?: string;
  linkMeet?: string | null;
  mentora?: string;
  horarios: Slot[];
  totalLivres: number;
  oferta: { titulo: string; mentora: string };
  reservas: Array<{ reservaId: string; podeMudar: boolean }>;
};

const NOW = Date.parse("2026-12-28T12:00:00Z"); // segunda, 9h em Brasília
const PHONE = "5511988887777";
const AT_9 = "2026-12-29T12:00:00.000Z"; // terça 9h
const AT_1045 = "2026-12-29T13:45:00.000Z"; // terça 10h45
const AT_1230 = "2026-12-29T15:30:00.000Z"; // terça 12h30

/** Banco em memória: o pedaço do supabase-js que o núcleo usa, com as regras do banco. */
function fakeDb(seed: Record<string, Row[]>) {
  const tables: Record<string, Row[]> = {};
  for (const [name, rows] of Object.entries(seed)) tables[name] = rows.map((r) => ({ ...r }));
  const inserted: string[] = [];
  let seq = 0;
  const get = (name: string) => (tables[name] ??= []);
  const byId = (name: string, id: unknown) => get(name).find((r) => r["id"] === id);

  /** Relações que o select pede, montadas na leitura. */
  function decorate(table: string, row: Row): Row {
    if (table === "booking_reservations") {
      const offering = byId("booking_offerings", row["offering_id"]);
      return {
        ...row,
        offering,
        enrollment: { mentee_id: byId("enrollments", row["enrollment_id"])?.["mentee_id"] },
        meeting: byId("meetings", row["meeting_id"]) ?? null,
      };
    }
    if (table === "enrollments")
      return { ...row, mentee: byId("profiles", row["mentee_id"]) ?? null };
    return row;
  }

  const active = (r: Row) => ["pending", "confirmed"].includes(String(r["status"]));
  const overlap = (a: Row, b: Row) =>
    Date.parse(String(a["starts_at"])) < Date.parse(String(b["ends_at"])) &&
    Date.parse(String(a["ends_at"])) > Date.parse(String(b["starts_at"]));

  function from(table: string) {
    const filters: Array<(row: Row) => boolean> = [];
    let op: "select" | "insert" | "update" = "select";
    let payload: Row = {};
    const chain: Record<string, unknown> = {};
    function run(): { data: Row[]; error: { message: string } | null } {
      if (op === "insert") {
        inserted.push(table);
        if (table === "booking_reservations") {
          const clash = get(table).some(
            (r) =>
              active(r) &&
              overlap(r, payload) &&
              (r["mentor_id"] === payload["mentor_id"] ||
                r["enrollment_id"] === payload["enrollment_id"]),
          );
          if (clash) return { data: [], error: { message: "no_overlap" } };
        }
        const created = {
          id: `00000000-0000-0000-0000-${String(++seq).padStart(12, "0")}`,
          ...payload,
        };
        get(table).push(created);
        return { data: [created], error: null };
      }
      const matched = get(table).filter((r) => filters.every((f) => f(r)));
      if (op === "update") {
        for (const r of matched) Object.assign(r, payload);
        return { data: matched, error: null };
      }
      return { data: matched.map((r) => decorate(table, r)), error: null };
    }
    Object.assign(chain, {
      select: () => chain,
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), chain),
      neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), chain),
      in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), chain),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), chain),
      lt: (k: string, v: string) => (filters.push((r) => String(r[k]) < v), chain),
      gt: (k: string, v: string) => (filters.push((r) => String(r[k]) > v), chain),
      gte: (k: string, v: string) => (filters.push((r) => String(r[k]) >= v), chain),
      or: (expr: string) => {
        const parts = expr.split(",").map((p) => p.split(".eq."));
        filters.push((r) => parts.some(([k, v]) => r[k!] === v));
        return chain;
      },
      order: () => chain,
      limit: () => chain,
      insert: (p: Row) => ((op = "insert"), (payload = p), chain),
      update: (p: Row) => ((op = "update"), (payload = p), chain),
      maybeSingle: async () => {
        const out = run();
        return { data: out.data[0] ?? null, error: out.error };
      },
      single: async () => {
        const out = run();
        if (out.error) return { data: null, error: out.error };
        return out.data[0]
          ? { data: out.data[0], error: null }
          : { data: null, error: { message: "not found" } };
      },
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve(run()).then(resolve, reject),
    });
    return chain;
  }

  const rpcCalls: string[] = [];
  async function rpc(name: string, args: Record<string, string | null>) {
    rpcCalls.push(name);
    const reservation = byId("booking_reservations", args["p_reservation_id"]);
    if (!reservation) return { data: null, error: { message: "Reserva indisponível." } };
    if (name === "confirm_booking") {
      if (reservation["status"] === "confirmed")
        return { data: reservation["meeting_id"], error: null };
      const meeting = {
        id: `m-${++seq}`,
        google_event_id: args["p_google_event_id"],
        created_by: reservation["mentor_id"],
        join_url: args["p_join_url"],
      };
      get("meetings").push(meeting);
      Object.assign(reservation, { status: "confirmed", meeting_id: meeting.id });
      return { data: meeting.id, error: null };
    }
    if (name === "cancel_booking_atomic") {
      Object.assign(reservation, { status: "cancelled", cancelled_by: args["p_actor_id"] });
      tables["meetings"] = get("meetings").filter((m) => m["id"] !== reservation["meeting_id"]);
      get("google_event_cancellations").push({ google_event_id: args["p_google_event_id"] });
      return { data: null, error: null };
    }
    return { data: null, error: { message: "rpc desconhecida" } };
  }

  return { tables, inserted, rpcCalls, admin: { from, rpc } };
}

const OFFERING = {
  id: "o1",
  mentor_id: "mentora",
  title: "Encontro individual 1:1",
  description: null,
  duration_minutes: 90,
  buffer_minutes: 15,
  booking_notice_hours: 24,
  cancellation_notice_hours: 24,
  timezone: "America/Sao_Paulo",
  audience: "all",
  status: "active",
  deleted_at: null,
  mentor: { full_name: "Camila Um", display_name: "Camila Um" },
  cohorts: [],
  rules: [1, 2, 3, 4, 5].map((weekday) => ({
    weekday,
    start_time: "09:00",
    end_time: "16:00",
    valid_from: "2026-12-01",
    valid_until: null,
    slot_interval_minutes: null,
    active: true,
  })),
};

function setup(extra: Record<string, Row[]> = {}) {
  const db = fakeDb({
    enrollments: [
      { id: "e1", cohort_id: null, mentee_id: "u1", status: "ativa", created_at: "2026-10-01" },
      { id: "e2", cohort_id: null, mentee_id: "u2", status: "ativa", created_at: "2026-10-01" },
    ],
    profiles: [
      { id: "u1", full_name: "Gabriela Teste", email: "gabi@exemplo.com", phone: "11988887777" },
      { id: "u2", full_name: "Outra Pessoa", email: "outra@exemplo.com", phone: "11977776666" },
    ],
    whatsapp_contact_permissions: [
      { user_id: "u1", authorized: true, phone: PHONE },
      { user_id: "u2", authorized: true, phone: "5511977776666" },
    ],
    booking_offerings: [OFFERING],
    booking_reservations: [],
    booking_availability_exceptions: [],
    meetings: [],
    ...extra,
  });
  const google: Array<{ user: string; path: string; body: Row }> = [];
  const audits: string[] = [];
  let googleOk = true;
  const deps = {
    admin: db.admin,
    now: NOW,
    googleBusy: async () => ({ connected: true, busy: [] }),
    googleFetch: async (user: string, path: string, init: { body?: string } = {}) => {
      const body = init.body ? (JSON.parse(init.body) as Row) : {};
      google.push({ user, path, body });
      return {
        ok: googleOk,
        json: async () => ({ id: body["id"], hangoutLink: "https://meet.google.com/abc" }),
      };
    },
    reconcile: async () => true,
    audit: async (action: string) => {
      audits.push(action);
    },
  };
  const call = (acao: string, body: Row) => handleAgenda(deps, acao, body) as Promise<Out>;
  return {
    db,
    google,
    audits,
    call,
    failGoogle: () => {
      googleOk = false;
    },
  };
}

async function code(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CentralError) return `${error.code}:${error.status}`;
    throw error;
  }
  return "ok";
}

const reservations = (db: ReturnType<typeof fakeDb>) => db.tables["booking_reservations"] ?? [];

function confirmedFor(enrollmentId: string, startsAt: string): Row {
  return {
    id: `r-${enrollmentId}-${startsAt}`,
    offering_id: "o1",
    mentor_id: "mentora",
    enrollment_id: enrollmentId,
    starts_at: startsAt,
    ends_at: new Date(Date.parse(startsAt) + 90 * 60000).toISOString(),
    status: "confirmed",
    meeting_id: null,
  };
}

test("rótulo do horário no fuso de Brasília", () => {
  assert.equal(slotLabel(AT_9), "ter, 29/12 às 9h");
  assert.equal(slotLabel(AT_1045), "ter, 29/12 às 10h45");
});

test("horários livres seguem as regras do site: antecedência e intervalo", async () => {
  const { call } = setup();
  const out = await call("horarios", { telefone: PHONE, limite: 3 });
  assert.equal(out.nome, "Gabriela");
  assert.equal(out.oferta.mentora, "Camila Um");
  // Segunda 9h + 24h de antecedência: o primeiro é terça 9h; depois 10h45 (90 min + 15).
  assert.deepEqual(
    out.horarios.map((s) => s.inicio),
    [AT_9, AT_1045, AT_1230],
  );
  assert.equal(out.horarios[1]?.rotulo, "ter, 29/12 às 10h45");
  assert.ok(out.totalLivres > 3);
});

test("horário já ocupado pela mentora não aparece e não pode ser marcado", async () => {
  const { call } = setup({ booking_reservations: [confirmedFor("e2", AT_1045)] });
  const out = await call("horarios", { telefone: PHONE, limite: 3 });
  assert.ok(!out.horarios.some((s) => s.inicio === AT_1045));
  assert.equal(
    await code(call("marcar", { telefone: PHONE, inicio: AT_1045 })),
    "horario_indisponivel:409",
  );
});

test("marcar cria o 1:1 confirmado com convite e Meet, sem avisar a mentora daqui", async () => {
  const { db, call, google, audits } = setup();
  const out = await call("marcar", { telefone: PHONE, inicio: AT_1045 });
  assert.equal(out.ok, true);
  assert.equal(out.jaMarcado, false);
  assert.equal(out.rotulo, "ter, 29/12 às 10h45");
  assert.equal(out.linkMeet, "https://meet.google.com/abc");
  assert.equal(out.mentora, "Camila Um");
  const [row] = reservations(db);
  assert.equal(row?.["status"], "confirmed");
  assert.equal(row?.["booked_by"], "u1");
  assert.equal(google.length, 1);
  assert.equal(google[0]?.user, "mentora");
  assert.deepEqual(google[0]?.body["attendees"], [{ email: "gabi@exemplo.com" }]);
  assert.deepEqual(audits, ["one_to_one_via_central"]);
  // O aviso à mentora sai da automação "Mentora: 1:1 agendado com ela" (cron).
  assert.ok(!db.inserted.includes("whatsapp_notifications"));
});

test("pedido repetido devolve a mesma reserva, sem duplicar", async () => {
  const { db, call, google } = setup();
  const first = await call("marcar", { telefone: PHONE, inicio: AT_1045 });
  const again = await call("marcar", { telefone: PHONE, inicio: AT_1045 });
  assert.equal(again.ok, true);
  assert.equal(again.jaMarcado, true);
  assert.equal(again.reservaId, first.reservaId);
  assert.equal(reservations(db).length, 1);
  assert.equal(google.length, 1);
});

test("antecedência: horário a menos de 24h não é marcado", async () => {
  const { call } = setup();
  assert.equal(
    await code(call("marcar", { telefone: PHONE, inicio: "2026-12-28T17:30:00.000Z" })),
    "horario_indisponivel:409",
  );
});

test("Google falhou: a reserva é desfeita e o erro volta com código", async () => {
  const { db, call, failGoogle } = setup();
  failGoogle();
  assert.equal(
    await code(call("marcar", { telefone: PHONE, inicio: AT_1045 })),
    "google_falhou:502",
  );
  assert.equal(reservations(db)[0]?.["status"], "cancelled");
  assert.ok(db.rpcCalls.includes("cancel_booking_atomic"));
});

test("remarcar marca o novo e só então cancela o antigo", async () => {
  const { db, call } = setup();
  const old = await call("marcar", { telefone: PHONE, inicio: AT_9 });
  const out = await call("remarcar", {
    telefone: PHONE,
    reservaId: old.reservaId,
    inicio: "2026-12-30T13:45:00.000Z",
  });
  assert.equal(out.ok, true);
  assert.equal(out.antigoCancelado, true);
  const rows = reservations(db);
  assert.equal(rows.find((r) => r["id"] === old.reservaId)?.["status"], "cancelled");
  assert.equal(rows.filter((r) => r["status"] === "confirmed").length, 1);
  // Repetido: devolve o novo sem marcar de novo.
  const again = await call("remarcar", {
    telefone: PHONE,
    reservaId: old.reservaId,
    inicio: "2026-12-30T13:45:00.000Z",
  });
  assert.equal(again.jaMarcado, true);
  assert.equal(reservations(db).length, 2);
});

test("remarcar para horário ocupado mantém o antigo de pé", async () => {
  const { db, call } = setup({ booking_reservations: [confirmedFor("e2", AT_1230)] });
  const old = await call("marcar", { telefone: PHONE, inicio: AT_9 });
  assert.equal(
    await code(call("remarcar", { telefone: PHONE, reservaId: old.reservaId, inicio: AT_1230 })),
    "horario_indisponivel:409",
  );
  assert.equal(reservations(db).find((r) => r["id"] === old.reservaId)?.["status"], "confirmed");
});

test("remarcar para horário que encosta no atual é recusado", async () => {
  const { call } = setup();
  const old = await call("marcar", { telefone: PHONE, inicio: AT_9 });
  assert.equal(
    await code(
      call("remarcar", {
        telefone: PHONE,
        reservaId: old.reservaId,
        inicio: "2026-12-29T13:00:00.000Z",
      }),
    ),
    "sobrepoe_atual:409",
  );
});

test("prazo de cancelamento vale para cancelar e remarcar pela central", async () => {
  const soon = confirmedFor("e1", "2026-12-28T18:00:00.000Z");
  const { db, call } = setup({ booking_reservations: [soon] });
  assert.equal(
    await code(call("cancelar", { telefone: PHONE, reservaId: soon["id"] })),
    "prazo_encerrado:409",
  );
  assert.equal(
    await code(call("remarcar", { telefone: PHONE, reservaId: soon["id"], inicio: AT_1045 })),
    "prazo_encerrado:409",
  );
  assert.equal(reservations(db)[0]?.["status"], "confirmed");
});

test("cancelar o próprio 1:1; o de outra pessoa não existe para ela", async () => {
  const mine = confirmedFor("e1", AT_1230);
  const other = confirmedFor("e2", AT_9);
  const { db, call } = setup({ booking_reservations: [mine, other] });
  assert.equal(
    await code(call("cancelar", { telefone: PHONE, reservaId: other["id"] })),
    "reserva_nao_encontrada:404",
  );
  const out = await call("cancelar", { telefone: PHONE, reservaId: mine["id"] });
  assert.equal(out.ok, true);
  assert.equal(out.jaCancelado, false);
  const again = await call("cancelar", { telefone: PHONE, reservaId: mine["id"] });
  assert.equal(again.jaCancelado, true);
  assert.equal(reservations(db).find((r) => r["id"] === other["id"])?.["status"], "confirmed");
});

test("meus lista só os 1:1 futuros confirmados e se ainda dá para mudar", async () => {
  const { call } = setup({
    booking_reservations: [
      confirmedFor("e1", "2026-12-28T18:00:00.000Z"),
      confirmedFor("e1", AT_1230),
      { ...confirmedFor("e1", AT_9), status: "cancelled" },
      confirmedFor("e1", "2026-12-20T12:00:00.000Z"),
    ],
  });
  const out = await call("meus", { telefone: PHONE });
  assert.deepEqual(
    out.reservas.map((r) => r.podeMudar),
    [false, true],
  );
});

test("sem aceite, sem oferta e mais de uma oferta", async () => {
  const noConsent = setup();
  (noConsent.db.tables["whatsapp_contact_permissions"] ?? [])[0]!["authorized"] = false;
  assert.equal(await code(noConsent.call("horarios", { telefone: PHONE })), "sem_aceite:404");

  const none = setup({ booking_offerings: [{ ...OFFERING, status: "paused" }] });
  assert.equal(await code(none.call("horarios", { telefone: PHONE })), "sem_oferta:404");

  const two = setup({ booking_offerings: [OFFERING, { ...OFFERING, id: "o2" }] });
  assert.equal(await code(two.call("horarios", { telefone: PHONE })), "escolher_oferta:409");
  const out = await two.call("horarios", { telefone: PHONE, ofertaId: "o2" });
  assert.ok(out.horarios.length > 0);
});

test("rota e corpo inválidos", async () => {
  const { call } = setup();
  assert.equal(await code(call("apagar", { telefone: PHONE })), "rota_desconhecida:404");
  assert.equal(await code(call("marcar", { telefone: PHONE })), "dados_invalidos:400");
  assert.equal(await code(call("horarios", { telefone: PHONE, dias: 60 })), "dados_invalidos:400");
});

test("site e central usam o mesmo núcleo de agendamento", () => {
  const backend = readFileSync("supabase/functions/rise-backend/index.ts", "utf8");
  const central = readFileSync("supabase/functions/rise-central/index.ts", "utf8");
  assert.match(backend, /from "\.\.\/_shared\/booking-core\.ts"/);
  assert.match(backend, /bookSlot\(bookingDeps\(c\)/);
  assert.match(backend, /cancelReservation\(bookingDeps\(c\)/);
  assert.match(central, /handleAgenda\(agendaDeps\(\)/);
});

test("remarcar mantém o novo 1:1 na mesma etapa da jornada do antigo", async () => {
  const { db, call } = setup();
  const old = await call("marcar", { telefone: PHONE, inicio: AT_9 });
  const oldRow = reservations(db).find((r) => r["id"] === old.reservaId);
  const oldMeeting = (db.tables["meetings"] ?? []).find((m) => m["id"] === oldRow?.["meeting_id"]);
  oldMeeting!["journey_step_key"] = "etapa-1a1-1";
  await call("remarcar", {
    telefone: PHONE,
    reservaId: old.reservaId,
    inicio: "2026-12-30T13:45:00.000Z",
  });
  const fresh = reservations(db).find((r) => r["status"] === "confirmed");
  const meeting = (db.tables["meetings"] ?? []).find((m) => m["id"] === fresh?.["meeting_id"]);
  assert.equal(meeting?.["journey_step_key"], "etapa-1a1-1");
});

test("pedido repetido enquanto o primeiro ainda marca: em_andamento, não horário ocupado", async () => {
  const pending = { ...confirmedFor("e1", AT_1045), status: "pending" };
  const { call } = setup({ booking_reservations: [pending] });
  assert.equal(
    await code(call("marcar", { telefone: PHONE, inicio: AT_1045 })),
    "em_andamento:409",
  );
});

test("Google fora do ar (erro de rede) vira google_falhou e desfaz a reserva", async () => {
  const { db, call } = setup();
  const deps = {
    admin: db.admin,
    now: NOW,
    googleBusy: async () => ({ connected: true, busy: [] }),
    googleFetch: async () => {
      throw new Error("network down");
    },
    reconcile: async () => {
      throw new Error("fila fora do ar");
    },
  };
  assert.equal(
    await code(handleAgenda(deps, "marcar", { telefone: PHONE, inicio: AT_1045 })),
    "google_falhou:502",
  );
  assert.equal(reservations(db)[0]?.["status"], "cancelled");
  void call;
});
