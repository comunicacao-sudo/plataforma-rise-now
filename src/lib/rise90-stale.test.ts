import assert from "node:assert/strict";
import test from "node:test";

import {
  RISE90_STALE_DAYS,
  latestActivity,
  listRise90Stale,
  rise90Staleness,
} from "../../supabase/functions/_shared/rise90-stale";

const DAY = 86_400_000;
const now = Date.parse("2026-11-29T12:00:00Z");
const ago = (days: number) => new Date(now - days * DAY).toISOString();
const row = (over: Partial<Parameters<typeof rise90Staleness>[0]> = {}) => ({
  enrollmentId: "e1",
  name: "Ana",
  month: 2,
  hasGoal: true,
  activityDates: [ago(3)],
  ...over,
});

test("RISE 90 parado: atualização recente não entra na lista", () => {
  assert.equal(rise90Staleness(row(), now), null);
  assert.equal(rise90Staleness(row({ activityDates: [ago(RISE90_STALE_DAYS - 0.5)] }), now), null);
});

test("RISE 90 parado: 14 dias ou mais sem check-in nem mudança", () => {
  assert.deepEqual(rise90Staleness(row({ activityDates: [ago(20), ago(15)] }), now), {
    enrollmentId: "e1",
    name: "Ana",
    reason: "stale",
    days: 15,
  });
});

test("RISE 90 parado: a atividade mais recente (check-in, meta ou marco) conta", () => {
  assert.equal(rise90Staleness(row({ activityDates: [ago(40), null, ago(2)] }), now), null);
  assert.equal(latestActivity([null, undefined, "inválida"]), null);
});

test("RISE 90 parado: sem objetivo só aparece a partir do mês 4", () => {
  assert.equal(rise90Staleness(row({ hasGoal: false, month: 3, activityDates: [] }), now), null);
  assert.equal(rise90Staleness(row({ hasGoal: false, month: null, activityDates: [] }), now), null);
  assert.deepEqual(rise90Staleness(row({ hasGoal: false, month: 4, activityDates: [] }), now), {
    enrollmentId: "e1",
    name: "Ana",
    reason: "no_goal",
    days: null,
  });
});

test("RISE 90 parado: lista com os mais parados primeiro e sem objetivo no fim", () => {
  const list = listRise90Stale(
    [
      row({ enrollmentId: "a", name: "Bia", hasGoal: false, month: 5, activityDates: [] }),
      row({ enrollmentId: "b", name: "Carla", activityDates: [ago(16)] }),
      row({ enrollmentId: "c", name: "Dora", activityDates: [ago(30)] }),
      row({ enrollmentId: "d", name: "Eva", activityDates: [ago(1)] }),
    ],
    now,
  );
  assert.deepEqual(
    list.map((item) => item.enrollmentId),
    ["c", "b", "a"],
  );
});
