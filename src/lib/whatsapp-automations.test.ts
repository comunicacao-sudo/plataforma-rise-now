import assert from "node:assert/strict";
import test from "node:test";

import {
  AGENDA_LINK_SENTENCE,
  DEFAULT_AUTOMATIONS,
  SELECTABLE_TRIGGERS,
  TRIGGER_DEFINITIONS,
  automationRetiredReason,
  describeAutomation,
  formatScheduleLines,
  groupLinkArrives,
  meetingLinkPromise,
  nextWeekRange,
  oneOnOneReminder,
  renderAutomation,
  sanitizeAutomation,
  slotsNoticeAllowed,
  unknownAutomationVariables,
  weeklyIsDue,
  weeklyLinkPromise,
} from "../../supabase/functions/_shared/whatsapp-automations.ts";

test("automações padrão são válidas, usam só variáveis conhecidas e começam desligadas", () => {
  assert.equal(DEFAULT_AUTOMATIONS.length, 11);
  for (const item of DEFAULT_AUTOMATIONS) {
    assert.equal(item.enabled, false);
    assert.deepEqual(unknownAutomationVariables(item.trigger, item.template), [], item.key);
    assert.doesNotThrow(() => sanitizeAutomation(item), item.key);
    assert.ok(TRIGGER_DEFINITIONS[item.trigger].audiences.includes(item.audience), item.key);
  }
});

test("descreve quando e para quem", () => {
  const byKey = Object.fromEntries(DEFAULT_AUTOMATIONS.map((item) => [item.key, item]));
  assert.equal(
    describeAutomation(byKey["weekly_schedule"]!),
    "Toda sexta-feira às 16:00 → Grupo da RISE no WhatsApp",
  );
  assert.match(describeAutomation(byKey["group_meeting_2h"]!), /^2 horas antes de cada encontro/);
  assert.match(describeAutomation(byKey["group_meeting_now"]!), /^na hora de cada encontro/);
  assert.match(describeAutomation(byKey["booking_1day"]!), /^1 dia antes de cada 1:1/);
});

test("valida o que vem do painel", () => {
  const base = DEFAULT_AUTOMATIONS[1]!;
  assert.throws(() => sanitizeAutomation({ ...base, name: "x" }), /nome/);
  assert.throws(() => sanitizeAutomation({ ...base, trigger: "inventado" }), /quando/);
  assert.throws(() => sanitizeAutomation({ ...base, audience: "member" }), /público/);
  assert.throws(() => sanitizeAutomation({ ...base, template: "  " }), /texto/);
  assert.throws(() => sanitizeAutomation({ ...base, offsetMinutes: -5 }), /antecedência/);
  assert.throws(
    () => sanitizeAutomation({ ...DEFAULT_AUTOMATIONS[0]!, sendTime: "25:00" }),
    /horário/,
  );
  const clean = sanitizeAutomation({ ...base, name: "  Aviso   2h  ", enabled: "sim" });
  assert.equal(clean.name, "Aviso 2h");
  assert.equal(clean.enabled, false);
  assert.equal(clean.weekday, null);
});

test("monta a mensagem com as variáveis e limpa a saudação sem nome", () => {
  const text = renderAutomation("booking_before", "Olá, {nome}! {mentora} às {hora}. {xyz}", {
    nome: "",
    mentora: "Camila  Mariano",
    hora: "15:00",
  });
  assert.equal(text, "Olá! Camila Mariano às 15:00. {xyz}");
});

test("cronograma da semana seguinte em São Paulo", () => {
  // Sexta, 06/11/2026 às 17:00 em São Paulo (20:00 UTC).
  const friday = new Date("2026-11-06T20:00:00.000Z");
  const range = nextWeekRange(friday);
  assert.equal(range.start.toISOString(), "2026-11-09T03:00:00.000Z");
  assert.equal(range.end.toISOString(), "2026-11-16T03:00:00.000Z");
  assert.equal(range.label, "09/11 a 15/11");
  assert.equal(
    formatScheduleLines([
      { title: "Aula B", scheduled_at: "2026-11-12T23:00:00.000Z", mentor_name: "Gabriela" },
      { title: "Encontro A", scheduled_at: "2026-11-09T22:00:00.000Z" },
    ]),
    "• Seg 09/11 às 19:00 — Encontro A\n• Qui 12/11 às 20:00 — Aula B (Gabriela)",
  );
  assert.match(formatScheduleLines([]), /Sem encontros/);
});

test("envio semanal só a partir do dia e horário escolhidos", () => {
  const friday1659 = new Date("2026-11-06T19:59:00.000Z");
  const friday1700 = new Date("2026-11-06T20:00:00.000Z");
  const thursday = new Date("2026-11-05T21:00:00.000Z");
  assert.equal(weeklyIsDue(friday1659, 5, "17:00"), false);
  assert.equal(weeklyIsDue(friday1700, 5, "17:00"), true);
  assert.equal(weeklyIsDue(thursday, 5, "17:00"), false);
});

test("W3/W6: 'conta criada' e parabéns à participante por etapa estão desativados", () => {
  assert.ok(!DEFAULT_AUTOMATIONS.some((item) => item.trigger === "account_created"));
  assert.ok(!SELECTABLE_TRIGGERS.includes("account_created"));
  assert.match(automationRetiredReason("account_created", "member")!, /desativado/);
  assert.match(automationRetiredReason("stage_completed", "mentees")!, /desativado/);
  assert.equal(automationRetiredReason("stage_completed", "mentor"), null);
  assert.equal(automationRetiredReason("booking_before", "mentees"), null);
  const stage = DEFAULT_AUTOMATIONS.find((item) => item.key === "mentor_stage")!;
  assert.throws(() => sanitizeAutomation({ ...stage, audience: "mentees" }), /desativado/);
  assert.doesNotThrow(() => sanitizeAutomation(stage));
});

test("W4: 'horários liberados' no máximo 1 vez por participante a cada 7 dias", () => {
  const now = new Date("2026-11-29T12:00:00.000Z");
  assert.equal(slotsNoticeAllowed(null, now), true);
  assert.equal(slotsNoticeAllowed("2026-11-25T12:00:00.000Z", now), false);
  assert.equal(slotsNoticeAllowed("2026-11-22T12:00:01.000Z", now), false);
  assert.equal(slotsNoticeAllowed("2026-11-22T12:00:00.000Z", now), true);
  assert.equal(slotsNoticeAllowed(new Date("2026-11-01T12:00:00.000Z"), now), true);
});

test("W6: cronograma sai na sexta às 16h por padrão", () => {
  const weekly = DEFAULT_AUTOMATIONS.find((item) => item.key === "weekly_schedule")!;
  assert.equal(weekly.weekday, 5);
  assert.equal(weekly.sendTime, "16:00");
});

test("W6: encontro depois das 21h não promete o link no grupo", () => {
  const twoHours = DEFAULT_AUTOMATIONS.find((item) => item.key === "group_meeting_2h")!.template;
  // 20:00 e 21:00 em São Paulo: o link chega no grupo
  const at20 = new Date("2026-11-10T23:00:00.000Z");
  const at21 = new Date("2026-11-11T00:00:00.000Z");
  const at2130 = new Date("2026-11-11T00:30:00.000Z");
  assert.equal(groupLinkArrives(at20), true);
  assert.equal(groupLinkArrives(at21), true);
  assert.equal(groupLinkArrives(at2130), false);
  assert.equal(meetingLinkPromise(twoHours, at20), twoHours);
  const late = meetingLinkPromise(twoHours, at2130);
  assert.doesNotMatch(late, /chega aqui no grupo/);
  assert.ok(late.includes(AGENDA_LINK_SENTENCE));

  const weekly = DEFAULT_AUTOMATIONS.find((item) => item.key === "weekly_schedule")!.template;
  assert.equal(weeklyLinkPromise(weekly, [{ scheduled_at: at20.toISOString() }]), weekly);
  assert.match(
    weeklyLinkPromise(weekly, [{ scheduled_at: at2130.toISOString() }]),
    /depois das 21h, o link fica na Agenda/,
  );
});

test("Ana 11/12: cronograma do grupo lembra de agendar quando há 1:1 aberto", () => {
  const weekly = DEFAULT_AUTOMATIONS.find((item) => item.key === "weekly_schedule")!.template;
  const link = "https://board.mentoriarisenow.com.br/?view=agenda";
  assert.equal(oneOnOneReminder(weekly, [], link), weekly);
  const withOpen = oneOnOneReminder(
    weekly,
    [
      { title: "Mentoria individual de Direção", mentor: "Camila Mariano" },
      { title: "Mentoria individual de Direção", mentor: "Camila Mariano" },
      { title: "1:1 de Carreira", mentor: null },
    ],
    link,
  );
  assert.ok(withOpen.startsWith(weekly));
  assert.match(withOpen, /Tem 1:1 com horário aberto/);
  assert.match(withOpen, /agendou/);
  assert.equal(withOpen.match(/Mentoria individual de Direção \(Camila Mariano\)/g)?.length, 1);
  assert.match(withOpen, /• 1:1 de Carreira\n/);
  assert.ok(withOpen.endsWith(link));
});
