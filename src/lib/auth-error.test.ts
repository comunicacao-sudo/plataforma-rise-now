import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  LOGIN_MESSAGES,
  RESET_LINK_MESSAGES,
  isInviteLink,
  loginErrorMessage,
  resetLinkErrorMessage,
} from "./auth-error";

const authError = (code: string, status = 400, message = "erro") =>
  Object.assign(new Error(message), { name: "AuthApiError", code, status });

test("L1: senha errada continua com a mensagem de sempre", () => {
  assert.equal(
    loginErrorMessage(authError("invalid_credentials", 400, "Invalid login credentials")),
    LOGIN_MESSAGES.invalid,
  );
  assert.equal(loginErrorMessage(authError("algo_novo")), LOGIN_MESSAGES.invalid);
  assert.equal(loginErrorMessage(null), LOGIN_MESSAGES.invalid);
});

test("L1: acesso pausado não parece senha errada", () => {
  assert.equal(loginErrorMessage(authError("user_banned", 400)), LOGIN_MESSAGES.paused);
  assert.equal(loginErrorMessage({ message: "User is banned" }), LOGIN_MESSAGES.paused);
  assert.match(LOGIN_MESSAGES.paused, /pausado/);
});

test("L1: limite de tentativas pede para aguardar", () => {
  assert.equal(
    loginErrorMessage(authError("over_request_rate_limit", 429)),
    LOGIN_MESSAGES.rateLimited,
  );
  assert.equal(
    loginErrorMessage(authError("over_email_send_rate_limit", 429)),
    LOGIN_MESSAGES.rateLimited,
  );
  assert.equal(loginErrorMessage(authError("", 429)), LOGIN_MESSAGES.rateLimited);
});

test("L1: email não confirmado e falta de internet têm mensagem própria", () => {
  assert.equal(loginErrorMessage(authError("email_not_confirmed")), LOGIN_MESSAGES.notConfirmed);
  assert.equal(
    loginErrorMessage(
      Object.assign(new Error("Failed to fetch"), { name: "AuthRetryableFetchError", status: 0 }),
    ),
    LOGIN_MESSAGES.offline,
  );
  assert.equal(loginErrorMessage(new TypeError("Load failed")), LOGIN_MESSAGES.offline);
});

test("L1: 'Esqueci minha senha' trata limite e rede", () => {
  assert.equal(
    resetLinkErrorMessage(authError("over_email_send_rate_limit", 429)),
    RESET_LINK_MESSAGES.rateLimited,
  );
  assert.equal(
    resetLinkErrorMessage(new TypeError("Failed to fetch")),
    RESET_LINK_MESSAGES.offline,
  );
  assert.equal(
    resetLinkErrorMessage(authError("unexpected_failure", 500)),
    RESET_LINK_MESSAGES.failed,
  );
});

test("L1: as duas telas de login usam o mesmo tradutor e o botão nunca trava", () => {
  for (const file of ["src/components/rise-entry.tsx", "src/components/rise-platform.tsx"]) {
    const source = readFileSync(file, "utf8");
    assert.match(source, /loginErrorMessage\(authError\)/, file);
    assert.doesNotMatch(source, /setError\("Email ou senha incorretos\."\)/, file);
    const forgot = source.slice(source.indexOf("async function forgotPassword"));
    assert.match(forgot.slice(0, 900), /finally \{\s+setBusy\(false\);/, file);
  }
});

test("L2: a senha padrão antiga não existe mais no código", () => {
  const source = readFileSync("src/components/rise-platform.tsx", "utf8");
  assert.doesNotMatch(source, /rise@2026/);
  assert.doesNotMatch(source, /Não foi possível salvar a senha: \$\{/);
});

test("E2: link do convite mostra 'Primeiro acesso'", () => {
  assert.equal(isInviteLink("?invited=1", ""), true);
  assert.equal(isInviteLink("", "#access_token=x&type=invite"), true);
  assert.equal(isInviteLink("", "#access_token=x&type=recovery"), false);
  assert.equal(isInviteLink("", ""), false);
  const route = readFileSync("src/routes/reset-password.tsx", "utf8");
  assert.match(route, /recovery=\{!invited\}/);
  assert.match(route, /invited \? "Primeiro acesso" : "Recuperação de acesso"/);
});

test("E1/E3: e-mails de convite e senha na identidade RISE, com link reserva e validade", () => {
  for (const name of ["invite", "recovery"]) {
    const html = readFileSync(`supabase/templates/${name}.html`, "utf8");
    const text = readFileSync(`supabase/templates/${name}.txt`, "utf8");
    for (const wine of ["#120606", "#1b0909", "#8f713d", "#705328", "#d0ac5c"])
      assert.ok(!html.includes(wine), `${name}.html ainda usa ${wine}`);
    assert.match(html, /background: #0b2420/);
    assert.match(html, /bgcolor="#d7b07a"/);
    assert.match(html, /Se o botão não funcionar, copie e cole este endereço no navegador:/);
    assert.equal(html.match(/\{\{ \.ConfirmationURL \}\}/g)?.length, 3);
    assert.match(html + text, /24 horas/);
    assert.doesNotMatch(html + text, /RISE Now|Rise Now/);
    assert.doesNotMatch(html + text, /Recebemos uma solicitação|Se você não solicitou/);
  }
  assert.match(
    readFileSync("supabase/templates/invite.html", "utf8"),
    /O link vale por 24 horas; se expirar, peça um novo à equipe RISE/,
  );
  assert.match(
    readFileSync("supabase/templates/recovery.html", "utf8"),
    /Se você não esperava este e-mail, pode ignorá-lo com segurança/,
  );
});
