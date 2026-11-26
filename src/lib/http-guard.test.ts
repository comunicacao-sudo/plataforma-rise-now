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
