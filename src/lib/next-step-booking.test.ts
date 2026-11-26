import assert from "node:assert/strict";
import test from "node:test";

import { BOOKED_ONE_TO_ONE_LABEL, withBookedOneToOne } from "./next-step-booking";
import type { NextJourneyStep } from "./journey.functions";

const step = {
  state: "ready",
  format: "individual_1_1",
  stepKey: "s1",
  actionLabel: "Agendar meu encontro",
} as NextJourneyStep;
const now = Date.parse("2026-11-26T12:00:00Z");

test("com reserva futura, o Início mostra a data e leva à agenda", () => {
  const result = withBookedOneToOne(
    step,
    [
      { startsAt: "2026-12-03T14:00:00Z", endsAt: "2026-12-03T15:00:00Z" },
      { startsAt: "2026-11-30T14:15:00Z", endsAt: "2026-11-30T15:15:00Z", mentorName: "Camila Um" },
    ],
    now,
  );
  assert.equal(result.actionLabel, BOOKED_ONE_TO_ONE_LABEL);
  assert.equal(result.scheduledAt, "2026-11-30T14:15:00Z");
  assert.equal(result.responsibleName, "Camila Um");
});

test("sem reserva ou com reserva já passada, continua pedindo para agendar", () => {
  assert.equal(withBookedOneToOne(step, [], now).actionLabel, "Agendar meu encontro");
  assert.equal(
    withBookedOneToOne(
      step,
      [{ startsAt: "2026-11-20T14:00:00Z", endsAt: "2026-11-20T15:00:00Z" }],
      now,
    ).actionLabel,
    "Agendar meu encontro",
  );
});

test("outros próximos passos não mudam", () => {
  const lesson = {
    ...step,
    format: "recorded_class",
    actionLabel: "Assistir à aula",
  } as NextJourneyStep;
  assert.equal(
    withBookedOneToOne(
      lesson,
      [{ startsAt: "2026-11-30T14:00:00Z", endsAt: "2026-11-30T15:00:00Z" }],
      now,
    ),
    lesson,
  );
});
