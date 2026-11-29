/**
 * RISE 90: regras puras do ciclo de 90 dias, usadas na página RISE 90, no quadro
 * "Seu RISE 90" da tela Hoje e no check-in semanal.
 */
export const RISE90_DAYS = 90;
/** Check-in semanal: pede de novo quando o último tem 7 dias ou mais. */
export const RISE90_CHECKIN_INTERVAL_DAYS = 7;
export const RISE90_NEXT_STEP_MAX_LENGTH = 280;

const DAY_MS = 86_400_000;

export type Rise90CheckinMood = "advanced" | "stalled" | "blocked";

export const RISE90_MOOD_LABELS: Record<Rise90CheckinMood, string> = {
  advanced: "Avancei",
  stalled: "Fiquei parada",
  blocked: "Tive um obstáculo",
};

export type Rise90GoalLike = { created_at: string; progress_pct: number };

/**
 * O ciclo começa na primeira meta. Dia 1 no dia da criação, até o dia 90.
 * Progresso geral = média do progresso das metas (mesma regra da página RISE 90).
 */
export function rise90Cycle(goals: Rise90GoalLike[], now = Date.now()) {
  const starts = goals.map((g) => Date.parse(g.created_at)).filter((t) => Number.isFinite(t));
  if (!goals.length || !starts.length) return { day: 0, left: RISE90_DAYS, pct: 0 };
  const start = Math.min(...starts);
  const day = Math.min(RISE90_DAYS, Math.max(1, Math.floor((now - start) / DAY_MS) + 1));
  const pct = Math.round(goals.reduce((s, g) => s + (g.progress_pct ?? 0), 0) / goals.length);
  return { day, left: RISE90_DAYS - day, pct };
}

/** Check-in pendente: há meta e nenhum check-in nos últimos 7 dias. */
export function rise90CheckinDue(
  hasGoal: boolean,
  lastCheckinAt: string | null | undefined,
  now = Date.now(),
) {
  if (!hasGoal) return false;
  if (!lastCheckinAt) return true;
  const last = Date.parse(lastCheckinAt);
  if (!Number.isFinite(last)) return true;
  return now - last >= RISE90_CHECKIN_INTERVAL_DAYS * DAY_MS;
}

/** Arredonda para o passo do controle deslizante (0 a 100, de 5 em 5). */
export function snapProgress(value: number) {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value / 5) * 5));
}

/** Progresso registrado no check-in: média das metas depois da atualização. */
export function checkinProgress(values: number[]) {
  if (!values.length) return 0;
  return snapProgress(values.reduce((s, v) => s + v, 0) / values.length);
}

/** "28/11" */
export function shortDayMonth(iso: string) {
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
}
