/**
 * "Continue sua jornada" no Início: o que a mentorada ainda tem para fazer.
 *
 * Mesma regra da Jornada: só etapas não concluídas, de meses já liberados
 * (até o mês atual), na ordem da trilha (mês, depois posição). Pendências de
 * meses anteriores vêm primeiro, porque são as mais antigas.
 */
export type ContinueCandidate = {
  stepKey: string;
  monthNumber: number;
  position: number;
  completed: boolean;
};

export function selectContinueItems<T extends ContinueCandidate>(
  items: readonly T[],
  currentMonth: number | null | undefined,
  limit = 4,
): T[] {
  const month = currentMonth && currentMonth > 0 ? currentMonth : 1;
  return items
    .filter((item) => !item.completed && item.monthNumber <= month)
    .slice()
    .sort((a, b) => a.monthNumber - b.monthNumber || a.position - b.position)
    .slice(0, limit);
}

/** Etiqueta do destaque quando a próxima pendência é de um mês que já passou. */
export function pendingMonthLabel(
  stepMonth: number | null | undefined,
  currentMonth: number | null | undefined,
): string | null {
  if (!stepMonth || !currentMonth || stepMonth >= currentMonth) return null;
  return `Pendente do Mês ${stepMonth}`;
}
