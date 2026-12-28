import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("onboarding content opens before progress registration can fail", () => {
  const source = readFileSync("src/components/rise-platform.tsx", "utf8");
  const openAt = source.indexOf("onOpenContent(highlightedStep.stepKey)");
  const progressAt = source.indexOf("void markHighlightedStepStarted()", openAt);

  assert.ok(openAt >= 0, "content navigation must exist");
  assert.ok(progressAt > openAt, "content must open before progress is registered");
  assert.match(source, /catch \(error\) \{\s+console\.error\("Não foi possível registrar/);
});

test("public entry defers the authenticated application bundle", () => {
  const route = readFileSync("src/routes/index.tsx", "utf8");
  const entry = readFileSync("src/components/rise-entry.tsx", "utf8");
  assert.match(route, /RiseEntry/);
  assert.doesNotMatch(route, /RisePlatform/);
  assert.match(entry, /lazy\(\(\) =>\s*import\("@\/components\/rise-platform"\)/);
});

test("RISE brand uses valid image semantics", () => {
  const platform = readFileSync("src/components/rise-platform.tsx", "utf8");
  const entry = readFileSync("src/components/rise-entry.tsx", "utf8");
  assert.match(platform, /role="img" aria-label="RISE NOW"/);
  assert.match(entry, /role="img" aria-label="RISE NOW"/);
});

test("custom dialogs share keyboard focus, Escape and focus restoration", () => {
  const accessibility = readFileSync("src/lib/dialog-accessibility.ts", "utf8");
  const platform = readFileSync("src/components/rise-platform.tsx", "utf8");
  assert.match(platform, /installDialogAccessibility/);
  assert.match(accessibility, /event\.key === "Escape"/);
  assert.match(accessibility, /event\.key !== "Tab"/);
  assert.match(accessibility, /trigger\.focus/);
  assert.match(accessibility, /aria-labelledby/);
});

test("mentor directory exposes only the four professional mentor profiles", () => {
  const backend = readFileSync("supabase/functions/rise-backend/index.ts", "utf8");
  const frontend = readFileSync("src/components/rise-platform.tsx", "utf8");

  for (const email of [
    "camilaum@pamarisdigital.com",
    "comunicacao@pamarisdigital.com",
    "ana@pamarisdigital.com",
    "camila@pamarisdigital.com",
  ]) {
    assert.match(backend, new RegExp(email.replace(".", "\\.")));
  }
  assert.match(backend, /profile\.contact_email \|\| profile\.email/);
  assert.match(backend, /phone: profile\.phone \?\? null/);
  assert.match(backend, /avatarUrl: profile\.avatar_url \?\? null/);
  assert.match(backend, /profile\.mentor_summary/);
  assert.match(backend, /String\(profile\.mentor_summary \?\? ""\)\.trim\(\) \|\| mentor\.summary/);
  assert.match(frontend, /\{ label: "Mentoras", view: "mentoras" \}/);
});

test("mentor profile owns the public summary shown in the directory", () => {
  const profile = readFileSync("src/components/rise-extras.tsx", "utf8");
  assert.match(profile, /O que abordamos/);
  assert.match(profile, /role === "mentee"[\s\S]*currentProfile\.mentor_summary/);
  assert.match(profile, /maxLength=\{600\}/);
});

test("profile photo upload uses the authenticated Storage path and supported formats", () => {
  const profile = readFileSync("src/components/rise-extras.tsx", "utf8");
  assert.match(profile, /new Set\(\["image\/jpeg", "image\/png", "image\/webp"\]\)/);
  assert.match(profile, /supabase\.auth\.getUser\(\)/);
  assert.match(profile, /`\$\{authData\.user\.id\}\/\$\{crypto\.randomUUID\(\)\}\.webp`/);
  assert.match(profile, /cacheControl: "31536000"/);
  assert.match(profile, /Foto atualizada e sincronizada na plataforma/);
});

test("Google Calendar OAuth uses the official production callback", () => {
  const backend = readFileSync("supabase/functions/rise-backend/index.ts", "utf8");
  const callback = readFileSync("src/routes/oauth/google/return.tsx", "utf8");
  assert.match(backend, /https:\/\/board\.mentoriarisenow\.com\.br/);
  assert.match(backend, /new URL\("\/oauth\/google\/return", appBase\)/);
  assert.match(callback, /riseGoogleOAuthFailed/);
  assert.match(callback, /failureMessage/);
});

test("agenda unifies Google events, collective meetings and named 1:1 booking", () => {
  const backend = readFileSync("supabase/functions/rise-backend/index.ts", "utf8");
  const calendar = readFileSync("src/components/rise-calendar.tsx", "utf8");
  const operations = readFileSync("src/components/rise-ops.tsx", "utf8");
  const platform = readFileSync("src/components/rise-platform.tsx", "utf8");
  const migration = readFileSync("drizzle/migrations/0038_calendar_booking.sql", "utf8");

  assert.match(backend, /calendar\.events\.freebusy/);
  const googleCalendar = readFileSync("supabase/functions/_shared/google-calendar.ts", "utf8");
  assert.match(googleCalendar, /\/calendar\/v3\/freeBusy/);
  assert.match(backend, /action === "getCalendarOverview"/);
  assert.match(backend, /action === "bookOneToOne"/);
  // Fase 1 do assistente: só a equipe marca o 1:1 por uma mentorada (enrollmentId),
  // e os conflitos de agenda são os da mentorada, não os de quem está logada.
  assert.match(
    backend,
    /if \(!d\?\.enrollmentId\) return activeEnrollment\(c\);\s+await requireStaff\(c\);/,
  );
  // As regras do 1:1 ficam no núcleo compartilhado com a central (booking-core.ts).
  const bookingCore = readFileSync("supabase/functions/_shared/booking-core.ts", "utf8");
  assert.match(bookingCore, /googleBusy\(\s*enrollment\.mentee_id \?\? opts\.fallbackUserId/);
  assert.match(backend, /fallbackUserId: c\.userId/);
  assert.match(backend, /"one_to_one_booked_for_mentee"/);
  assert.match(calendar, /Marcar por uma mentorada/);
  assert.match(backend, /d\.audience === "cohorts"/);
  assert.match(calendar, /"month", "week", "day"/);
  assert.match(calendar, /Cada participante escolhe o horário, sem escolher a mentora/);
  assert.match(migration, /booking_reservations_mentor_no_overlap/);
  assert.match(migration, /booking_reservations_mentee_no_overlap/);
  assert.doesNotMatch(operations, /Materiais da trilha/);
  assert.doesNotMatch(platform, /MenteeAgendaMaterials/);
});

test("staff can archive a 1:1 offering without deleting reservation history", () => {
  const calendar = readFileSync("src/components/rise-calendar.tsx", "utf8");
  const backend = readFileSync("supabase/functions/rise-backend/index.ts", "utf8");
  assert.match(calendar, /status: "archived"/);
  assert.match(calendar, /Encontros já realizados continuarão no histórico/);
  assert.match(backend, /\.neq\("status", "archived"\)/);
  assert.match(backend, /\["active", "paused", "archived"\]/);
});
