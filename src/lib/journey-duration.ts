/** Soma as durações das aulas de uma etapa. `null` quando nenhuma aula tem duração. */
export function totalMinutes(videos: Array<{ durationMinutes?: number | null }> | undefined) {
  const known = (videos ?? []).filter((v) => typeof v.durationMinutes === "number");
  if (!known.length) return null;
  return known.reduce((sum, v) => sum + (v.durationMinutes ?? 0), 0);
}

/** "45 min", "1 h", "1 h 20". */
export function formatMinutes(minutes: number | null | undefined) {
  if (!minutes || minutes <= 0) return null;
  const rounded = Math.round(minutes);
  if (rounded < 60) return `${rounded} min`;
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return m ? `${h} h ${String(m).padStart(2, "0")}` : `${h} h`;
}

/**
 * Rótulo do cartão da etapa. Com várias aulas, a duração é a soma de todas — nunca a
 * da aula aberta (antes aparecia "13 aulas · 3 min" numa etapa de mais de uma hora).
 */
export function stageMetaLabel(
  videos: Array<{ durationMinutes?: number | null }> | undefined,
  singleMinutes: number | null | undefined,
  singleLabel: string,
) {
  const count = videos?.length ?? 0;
  if (count > 1) {
    const total = formatMinutes(totalMinutes(videos));
    return `${count} aulas${total ? ` · ${total}` : ""}`;
  }
  const single = formatMinutes(singleMinutes);
  return `${singleLabel}${single ? ` · ${single}` : ""}`;
}

/**
 * Minutos mostrados para uma aula. A duração real do vídeo (em segundos) manda;
 * a cadastrada é só o plano B. Arredonda para o minuto mais próximo, mínimo 1
 * (um vídeo de 2:01 é "2 min", não "3 min").
 */
export function lessonMinutes(
  realSeconds: number | null | undefined,
  registeredMinutes: number | null | undefined,
) {
  if (realSeconds && Number.isFinite(realSeconds) && realSeconds > 0)
    return Math.max(1, Math.round(realSeconds / 60));
  return registeredMinutes && registeredMinutes > 0 ? registeredMinutes : null;
}

/**
 * Posição na etapa com a mesma linguagem em todas as telas:
 * aula conta só aulas ("Aula 1 de 13"); questionário conta só questionários.
 */
export function sequencePosition(
  sequence: ReadonlyArray<{ id: string; kind: "video" | "questionnaire"; completed: boolean }>,
  currentId: string | null | undefined,
) {
  const current = sequence.find((entry) => entry.id === currentId);
  const kind = current?.kind ?? "video";
  const sameKind = sequence.filter((entry) => entry.kind === kind);
  const videos = sequence.filter((entry) => entry.kind === "video");
  const quizzes = sequence.filter((entry) => entry.kind === "questionnaire");
  return {
    kind,
    index: current ? sameKind.findIndex((entry) => entry.id === currentId) + 1 : 0,
    total: sameKind.length,
    videosDone: videos.filter((entry) => entry.completed).length,
    videosTotal: videos.length,
    quizzesDone: quizzes.filter((entry) => entry.completed).length,
    quizzesTotal: quizzes.length,
  };
}

/** "1 de 13 aulas concluídas" ou "1 de 13 aulas · 0 de 6 questionários concluídos". */
export function sequenceProgressLabel(p: ReturnType<typeof sequencePosition>) {
  const aulas = `${p.videosDone} de ${p.videosTotal} ${p.videosTotal === 1 ? "aula" : "aulas"}`;
  if (!p.quizzesTotal) return `${aulas} ${p.videosTotal === 1 ? "concluída" : "concluídas"}`;
  const quiz = `${p.quizzesDone} de ${p.quizzesTotal} ${p.quizzesTotal === 1 ? "questionário" : "questionários"}`;
  return `${aulas} · ${quiz} concluídos`;
}
