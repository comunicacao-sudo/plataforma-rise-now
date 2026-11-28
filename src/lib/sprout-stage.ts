/**
 * Fase da semente dourada (Onda 4, decisão da Ana 28/11: "cada pilar é uma fase da planta").
 * 1 a semente brota · 2 as folhas se abrem · 3 o caule se firma · 4 a estrela acende.
 *
 * A planta cresce pelo MÊS da jornada de 6 meses (1 → 1, 2 → 2, 3–4 → 3, 5–6 → 4):
 * no programa atual os meses 3 a 6 são todos "Evolução", e a estrela só pode acender
 * no fim. O nome do pilar é usado apenas quando o mês não é conhecido.
 */
export type SproutStage = 1 | 2 | 3 | 4;

const BY_PILLAR: Array<[RegExp, SproutStage]> = [
  [/evolu/i, 4],
  [/seguran/i, 3],
  [/identidade/i, 2],
  [/reflex/i, 1],
];

export function sproutStage(pillar: string | null | undefined, month?: number | null): SproutStage {
  if (month && month > 0) {
    if (month <= 1) return 1;
    if (month === 2) return 2;
    if (month <= 4) return 3;
    return 4;
  }
  for (const [pattern, stage] of BY_PILLAR) if (pattern.test(pillar ?? "")) return stage;
  return 1;
}

export const SPROUT_PHASE_LABEL: Record<SproutStage, string> = {
  1: "A semente brota",
  2: "As folhas se abrem",
  3: "O caule se firma",
  4: "A estrela acende",
};
