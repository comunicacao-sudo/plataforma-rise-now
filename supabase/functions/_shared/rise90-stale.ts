/**
 * Painel da mentora: "RISE 90 parado" (Ana, 29/11).
 * - Com objetivo: sem check-in e sem mudança em metas ou marcos há 14 dias ou mais.
 * - Sem objetivo: só entra a partir do mês 4 da jornada (quando o RISE 90 começa).
 * Usado pelo rise-backend e testado em src/lib/rise90-stale.test.ts.
 */
export const RISE90_STALE_DAYS = 14;
export const RISE90_EXPECTED_FROM_MONTH = 4;

const DAY_MS = 86_400_000;

export type Rise90Activity = {
  enrollmentId: string;
  name: string;
  /** Mês atual da jornada (1 a 6), quando conhecido. */
  month: number | null;
  hasGoal: boolean;
  /** Datas de criação/alteração de metas, marcos e check-ins. */
  activityDates: Array<string | null | undefined>;
};

export type Rise90Stale =
  | { enrollmentId: string; name: string; reason: "stale"; days: number }
  | { enrollmentId: string; name: string; reason: "no_goal"; days: null };

/** Data mais recente válida da lista (ISO), ou null. */
export function latestActivity(dates: Array<string | null | undefined>) {
  let latest: number | null = null;
  for (const value of dates) {
    if (!value) continue;
    const time = Date.parse(value);
    if (Number.isFinite(time) && (latest === null || time > latest)) latest = time;
  }
  return latest;
}

export function rise90Staleness(row: Rise90Activity, now = Date.now()): Rise90Stale | null {
  if (!row.hasGoal) {
    if (row.month !== null && row.month >= RISE90_EXPECTED_FROM_MONTH)
      return { enrollmentId: row.enrollmentId, name: row.name, reason: "no_goal", days: null };
    return null;
  }
  const latest = latestActivity(row.activityDates);
  if (latest === null) return null;
  const days = Math.floor((now - latest) / DAY_MS);
  if (days < RISE90_STALE_DAYS) return null;
  return { enrollmentId: row.enrollmentId, name: row.name, reason: "stale", days };
}

/** Lista do painel: parados há mais tempo primeiro; depois quem ainda não tem objetivo. */
export function listRise90Stale(rows: Rise90Activity[], now = Date.now()) {
  return rows
    .map((row) => rise90Staleness(row, now))
    .filter((row): row is Rise90Stale => row !== null)
    .sort((a, b) => {
      if (a.reason !== b.reason) return a.reason === "stale" ? -1 : 1;
      return (b.days ?? 0) - (a.days ?? 0) || a.name.localeCompare(b.name, "pt-BR");
    });
}
