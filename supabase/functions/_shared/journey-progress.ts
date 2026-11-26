/**
 * Avanço de cada participante na jornada NOVA (etapas publicadas), para o painel da
 * equipe. O campo antigo `enrollments.progress_pct` só é atualizado pelo modelo de
 * aulas antigo e ficava em 0% para todo mundo.
 *
 * Regra (a mesma que a jornada da participante usa para decidir o que ela vê):
 * - versão de cada pilar = a atribuída à matrícula ou a publicada do pilar;
 * - etapa visível = geral, da turma dela ou só dela;
 * - conta só etapas obrigatórias até o mês atual da matrícula (o que já foi liberado).
 */
export type ProgressEnrollment = {
  id: string;
  menteeId: string | null;
  cohortId: string | null;
  currentMonth: number | null;
};
export type ProgressPillar = { id: string; currentPublishedVersionId: string | null };
export type ProgressAssignment = { enrollmentId: string; pillarId: string; versionId: string };
export type ProgressStep = {
  versionId: string;
  pillarId?: string;
  stableKey: string;
  required: boolean;
  monthNumber: number | null;
  accessScope: string | null;
  cohortId: string | null;
  menteeId: string | null;
};

export function journeyProgressByEnrollment(
  enrollments: ProgressEnrollment[],
  pillars: ProgressPillar[],
  assignments: ProgressAssignment[],
  steps: ProgressStep[],
  completed: Array<{ enrollmentId: string; stepKey: string }>,
): Map<string, { done: number; total: number; pct: number }> {
  const done = new Map<string, Set<string>>();
  for (const row of completed) {
    const set = done.get(row.enrollmentId) ?? new Set<string>();
    set.add(row.stepKey);
    done.set(row.enrollmentId, set);
  }
  const result = new Map<string, { done: number; total: number; pct: number }>();
  for (const enrollment of enrollments) {
    const versionByPillar = new Map<string, string>();
    for (const pillar of pillars)
      if (pillar.currentPublishedVersionId)
        versionByPillar.set(pillar.id, pillar.currentPublishedVersionId);
    for (const a of assignments)
      if (a.enrollmentId === enrollment.id) versionByPillar.set(a.pillarId, a.versionId);
    const versions = new Set(versionByPillar.values());
    const month = enrollment.currentMonth ?? 1;
    const keys = new Set(
      steps
        .filter(
          (s) =>
            versions.has(s.versionId) &&
            s.required &&
            (s.monthNumber ?? 1) <= month &&
            (s.accessScope === "general" ||
              (s.accessScope === "cohort" && !!s.cohortId && s.cohortId === enrollment.cohortId) ||
              (s.accessScope === "mentee" && !!s.menteeId && s.menteeId === enrollment.menteeId)),
        )
        .map((s) => s.stableKey),
    );
    const finished = done.get(enrollment.id) ?? new Set<string>();
    const count = [...keys].filter((key) => finished.has(key)).length;
    result.set(enrollment.id, {
      done: count,
      total: keys.size,
      pct: keys.size ? Math.round((count * 100) / keys.size) : 0,
    });
  }
  return result;
}
