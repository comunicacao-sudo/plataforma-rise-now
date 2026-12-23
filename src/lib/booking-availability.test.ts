import assert from "node:assert/strict";
import test from "node:test";
import { computeBookingSlots } from "../../supabase/functions/_shared/booking-slots.ts";
import { bookingEmptyReason } from "../../supabase/functions/_shared/booking-empty-reason.ts";
import { emptyReasonText, extendedUntil, ruleValidity } from "./booking-validity";

// Caso real de 22/12: 1:1 da Camila Um, seg a sex 9h–16h, 90 min + 15 de intervalo.
const rule = (weekday: number, validUntil: string | null) => ({
  weekday,
  start_time: "09:00:00",
  end_time: "16:00:00",
  valid_from: "2026-11-30",
  valid_until: validUntil,
  slot_interval_minutes: 105,
  active: true,
});
const offering = (validUntil: string | null) => ({
  duration_minutes: 90,
  buffer_minutes: 15,
  booking_notice_hours: 0,
  rules: [1, 2, 3, 4, 5].map((weekday) => rule(weekday, validUntil)),
});
const start = "2026-12-23T03:00:00Z";
const end = "2026-12-31T03:00:00Z";
const now = Date.parse("2026-12-22T12:00:00Z");
const none = { reservas: [], bloqueios: [], google: [] };

test("regra vencida não gera nenhum horário", () => {
  assert.equal(computeBookingSlots(offering("2026-12-10"), start, end, [], now).length, 0);
});

test("regra que vence no meio do período só gera horários até o último dia válido", () => {
  const slots = computeBookingSlots(offering("2026-12-24"), start, end, [], now);
  // 23 e 24/12 (qua e qui), 4 horários por dia.
  assert.equal(slots.length, 8);
  assert.ok(slots.every((slot) => slot.startsAt < "2026-12-25T03:00:00Z"));
  // Estendida até 31/12, volta a ter horários nos outros dias úteis.
  assert.ok(computeBookingSlots(offering("2026-12-31"), start, end, [], now).length > 8);
});

test("motivo do dia vazio: regra vencida e sem regra", () => {
  assert.equal(bookingEmptyReason(offering("2026-12-10"), start, end, none, now), "regra_vencida");
  assert.equal(
    bookingEmptyReason({ ...offering(null), rules: [] }, start, end, none, now),
    "sem_regra",
  );
});

test("motivo do dia vazio: a fonte que sozinha mais tira horários", () => {
  const wholeWindow = [{ startsAt: start, endsAt: end }];
  const oneDay = [{ startsAt: "2026-12-23T03:00:00Z", endsAt: "2026-12-24T03:00:00Z" }];
  assert.equal(
    bookingEmptyReason(
      offering(null),
      start,
      end,
      { reservas: oneDay, bloqueios: [], google: wholeWindow },
      now,
    ),
    "google_ocupado",
  );
  assert.equal(
    bookingEmptyReason(
      offering(null),
      start,
      end,
      { reservas: [], bloqueios: wholeWindow, google: oneDay },
      now,
    ),
    "bloqueado",
  );
  assert.equal(
    bookingEmptyReason(offering(null), start, end, { ...none, reservas: wholeWindow }, now),
    "reservado",
  );
});

test("validade visível: até dd/mm, vencida e vence em N dias", () => {
  assert.deepEqual(ruleValidity(null, "2026-12-22"), {
    label: null,
    status: "sem_fim",
    daysLeft: null,
    badge: null,
  });
  assert.equal(ruleValidity("2026-12-10", "2026-12-22").badge, "vencida");
  assert.equal(ruleValidity("2026-12-10", "2026-12-22").label, "até 10/12");
  assert.equal(ruleValidity("2026-12-22", "2026-12-22").badge, "vence hoje");
  assert.equal(ruleValidity("2026-12-23", "2026-12-22").badge, "vence em 1 dia");
  assert.equal(ruleValidity("2026-12-29", "2026-12-22").badge, "vence em 7 dias");
  assert.equal(ruleValidity("2026-12-31", "2026-12-22").badge, null);
  assert.equal(ruleValidity("2026-12-31", "2026-12-22").status, "ok");
});

test("estender validade soma a partir do fim atual ou de hoje", () => {
  assert.equal(extendedUntil([{ validUntil: "2026-12-10" }], 30, "2026-12-22"), "2027-01-21");
  assert.equal(extendedUntil([{ validUntil: "2026-12-31" }], 30, "2026-12-22"), "2027-01-30");
  assert.equal(extendedUntil([{ validUntil: null }], 30, "2026-12-22"), "2027-01-21");
});

test("frase do dia vazio mostra a conta Google só para a equipe", () => {
  const staff = emptyReasonText("google_ocupado", {
    staff: true,
    mentorGoogleAccount: "mentora@exemplo.com",
  });
  assert.match(staff, /mentora@exemplo\.com/);
  assert.doesNotMatch(emptyReasonText("google_ocupado"), /@/);
  assert.match(emptyReasonText(undefined), /Nenhum horário livre/);
});
