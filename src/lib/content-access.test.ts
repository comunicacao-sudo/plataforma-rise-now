import assert from "node:assert/strict";
import test from "node:test";
import { contentRequestAllowed } from "../../supabase/functions/_shared/content-access";

const video = "11111111-1111-4111-8111-111111111111";
const questionnaire = "22222222-2222-4222-8222-222222222222";
const other = "33333333-3333-4333-8333-333333333333";

test("questionário da sequência da etapa é liberado (vídeo da etapa fica vazio)", () => {
  assert.equal(
    contentRequestAllowed(
      { availability: "available", selectedContentId: questionnaire, videoContentId: null },
      questionnaire,
    ),
    true,
  );
});

test("aula em vídeo selecionada continua liberada", () => {
  assert.equal(
    contentRequestAllowed(
      { availability: "available", selectedContentId: video, videoContentId: video },
      video,
    ),
    true,
  );
});

test("conteúdo que não está selecionado nesta etapa é recusado", () => {
  assert.equal(
    contentRequestAllowed(
      { availability: "available", selectedContentId: video, videoContentId: video },
      other,
    ),
    false,
  );
});

test("etapa em breve é recusada, com ou sem conteúdo pedido", () => {
  const item = { availability: "coming_soon", selectedContentId: video, videoContentId: video };
  assert.equal(contentRequestAllowed(item, video), false);
  assert.equal(contentRequestAllowed(item), false);
});

test("sem conteúdo pedido, basta a etapa existir e estar disponível", () => {
  assert.equal(contentRequestAllowed({ availability: "available" }), true);
  assert.equal(contentRequestAllowed(undefined), false);
});
