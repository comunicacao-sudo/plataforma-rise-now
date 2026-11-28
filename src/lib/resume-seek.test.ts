import assert from "node:assert/strict";
import test from "node:test";

import { resumeSeekTarget } from "./resume-seek";

const base = { initialTime: 32, currentTime: 0, duration: 121.6, userStarted: false };

test("ponto salvo que chega depois do carregamento ainda é aplicado", () => {
  assert.equal(resumeSeekTarget(base), 32);
});

test("depois que a mentorada deu play, o ponto salvo não puxa o vídeo", () => {
  assert.equal(resumeSeekTarget({ ...base, userStarted: true }), null);
  assert.equal(resumeSeekTarget({ ...base, currentTime: 5 }), null);
});

test("sem ponto salvo, ou quase no fim, começa do início", () => {
  assert.equal(resumeSeekTarget({ ...base, initialTime: 0 }), null);
  assert.equal(resumeSeekTarget({ ...base, initialTime: 0.4 }), null);
  assert.equal(resumeSeekTarget({ ...base, initialTime: 120 }), null);
});

test("duração ainda desconhecida: usa o ponto salvo", () => {
  assert.equal(resumeSeekTarget({ ...base, duration: null }), 32);
  assert.equal(resumeSeekTarget({ ...base, duration: Number.NaN }), 32);
});
