import assert from "node:assert/strict";
import test from "node:test";

import { originAllowed, publicErrorMessage } from "../../supabase/functions/_shared/http-guard";

test("CORS aceita só as origens da RISE", () => {
  for (const ok of [
    "https://board.mentoriarisenow.com.br",
    "https://mentoriarisenow.com.br",
    "https://plataforma-rise-now.lovable.app",
    "https://id-preview--8338b475-316e-4d97-83aa-16de6334c11e.lovable.app",
    "http://localhost:4321",
  ])
    assert.equal(originAllowed(ok), true, ok);
  for (const bad of [
    "https://evil.com",
    "https://mentoriarisenow.com.br.evil.com",
    "https://outro-projeto.lovable.app",
    "http://board.mentoriarisenow.com.br",
    null,
  ])
    assert.equal(originAllowed(bad), false, String(bad));
});

test("erro interno do banco não chega à tela; mensagem da RISE chega", () => {
  assert.equal(
    publicErrorMessage('duplicate key value violates unique constraint "x"'),
    "Não foi possível concluir agora. Tente novamente em instantes.",
  );
  assert.equal(
    publicErrorMessage("Você não tem permissão para acessar este conteúdo."),
    "Você não tem permissão para acessar este conteúdo.",
  );
});

test("LGPD: a participante retira sozinha a autorização de WhatsApp (F6)", async () => {
  const { readFileSync } = await import("node:fs");
  const backend = readFileSync("supabase/functions/rise-backend/index.ts", "utf8");
  const fn = backend.slice(backend.indexOf("async function myWhatsAppConsent"));
  const body = fn.slice(0, fn.indexOf("\nasync function ", 10));
  assert.match(body, /\.eq\("user_id", c\.userId\)/);
  assert.match(body, /authorized: false/);
  // Auditoria 3 (F15, decisão da Ana 27/11): ela pode voltar a receber, mas só aceitando o
  // texto versionado, com prova em `consents`, e só para o número que a equipe já registrou.
  const grant = body.slice(body.indexOf('action === "grantMyWhatsAppConsent"'));
  assert.match(grant, /d\?\.version !== WHATSAPP_CONSENT_VERSION/);
  assert.match(grant, /if \(!current\?\.phone\)/);
  assert.match(grant, /from\("consents"\)\.insert/);
  assert.ok(
    grant.indexOf('from("consents")') < grant.indexOf("authorized: true, recorded_by"),
    "a prova do consentimento é gravada antes da autorização",
  );
  const ui = readFileSync("src/components/rise-extras.tsx", "utf8");
  assert.match(ui, /role === "mentee" \? <WhatsAppConsentControl \/> : null/);
  assert.match(ui, /disabled=\{!agreed \|\| busy\}/); // sem marcar "Li e autorizo", não envia
});

test("F1: a equipe não define mais a senha de outra conta pelo servidor", async () => {
  const { readFileSync } = await import("node:fs");
  const backend = readFileSync("supabase/functions/rise-backend/index.ts", "utf8");
  const fn = backend.slice(backend.indexOf("async function resetMemberPassword"));
  const body = fn.slice(0, fn.indexOf("\n}\n"));
  assert.doesNotMatch(body, /updateUserById/);
  assert.match(body, /password_reset_blocked/);
});

test("auditoria 2: prévia do Lovable com sufixo _thr e PDF só com planos compartilhados", async () => {
  const { readFileSync } = await import("node:fs");
  assert.equal(
    originAllowed("https://live--8338b475-316e-4d97-83aa-16de6334c11e-thr_abc123.lovable.app"),
    true,
  );
  const pdf = readFileSync("src/components/assessment-print.tsx", "utf8");
  assert.match(pdf, /plans\.filter\(\(p\) => p\.shared_with_mentee\)/);
  const backend = readFileSync("supabase/functions/rise-backend/index.ts", "utf8");
  assert.match(backend, /\.range\(from, from \+ 999\)/);
  const notebook = readFileSync("src/components/journey-content.tsx", "utf8");
  assert.match(notebook, /queueNoteSave\(draftKey, \(\) => refetchStudy\(\)\)/);
  assert.match(notebook, /setQueriesData/);
});
