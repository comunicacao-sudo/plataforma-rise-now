import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { auditRow, writeAudit } from "../../supabase/functions/_shared/audit-entry.ts";

const ENROLLMENT = "11111111-2222-4333-8444-555555555555";

function fakeAdmin(errors: Array<string | null>) {
  const inserted: Array<Record<string, unknown>> = [];
  return {
    inserted,
    from: () => ({
      insert: async (row: Record<string, unknown>) => {
        inserted.push(row);
        const message = errors.shift() ?? null;
        return { error: message ? { message } : null };
      },
    }),
  };
}

test("o registro leva o canal e a participante lida do payload", () => {
  const row = auditRow(
    "one_to_one_via_central",
    "r1",
    "m1",
    { enrollmentId: ENROLLMENT },
    "whatsapp",
  );
  assert.equal(row.channel, "whatsapp");
  assert.equal(row.subject_enrollment_id, ENROLLMENT);
  assert.equal(
    auditRow("x", "t", null, { enrollmentId: "nao-e-uuid" }, "plataforma").subject_enrollment_id,
    null,
  );
  assert.equal(auditRow("x", "t", null, null, "plataforma").subject_enrollment_id, null);
});

test("falha uma vez: tenta de novo e grava", async () => {
  const admin = fakeAdmin(["timeout", null]);
  assert.equal(await writeAudit(admin, auditRow("a", "t", null, null, "equipe")), true);
  assert.equal(admin.inserted.length, 2);
});

test("sem as colunas novas no banco: grava sem elas", async () => {
  const admin = fakeAdmin(['column "channel" of relation "audit_log" does not exist', null]);
  assert.equal(
    await writeAudit(admin, auditRow("a", "t", null, { enrollmentId: ENROLLMENT }, "whatsapp")),
    true,
  );
  assert.equal("channel" in (admin.inserted[1] ?? {}), false);
  assert.equal("subject_enrollment_id" in (admin.inserted[1] ?? {}), false);
});

test("falhou duas vezes: avisa sem lançar (a ação principal já aconteceu)", async () => {
  const admin = fakeAdmin(["erro", "erro"]);
  assert.equal(await writeAudit(admin, auditRow("a", "t", null, null, "equipe")), false);
});

test("a central grava pelo canal WhatsApp, com a matrícula em cada 1:1", () => {
  const central = readFileSync("supabase/functions/rise-central/index.ts", "utf8");
  assert.match(central, /auditRow\(action, target, actorId, payload, "whatsapp"\)/);
  const agenda = readFileSync("supabase/functions/_shared/central-agenda.ts", "utf8");
  assert.equal((agenda.match(/enrollmentId: enrollment\.id,/g) ?? []).length, 3);
});
