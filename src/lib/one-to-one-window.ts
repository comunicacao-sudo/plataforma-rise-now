/**
 * Período do 1:1 (Ana, 21/12, mesmo modelo do Clube): quando a participante conclui a
 * etapa anterior, abre um prazo de 14 dias para marcar o 1:1. A data vem do banco
 * (one_to_one_windows) como "AAAA-MM-DD". Prazo vence a previsão escrita à mão.
 */
export type OneToOneWindow = { opensOn: string; closesOn: string };

/** Hoje no fuso de Brasília, como "AAAA-MM-DD". */
export function todayInBrasilia(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function dayMonth(isoDate: string): string {
  const [, month, day] = isoDate.split("-");
  return `${day}/${month}`;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/**
 * Texto do prazo, ou null quando não há período válido:
 * - aberto:   "Marque até 04/01" (ou "Marque até hoje, 04/01" no último dia);
 * - encerrado: "Prazo para marcar encerrou em 04/01".
 */
export function bookingWindowText(
  window: OneToOneWindow | null | undefined,
  today = todayInBrasilia(),
): string | null {
  if (!window || !isIsoDate(window.opensOn) || !isIsoDate(window.closesOn)) return null;
  if (today < window.opensOn) return null;
  const until = dayMonth(window.closesOn);
  const left = daysBetween(today, window.closesOn);
  if (left < 0) return `Prazo para marcar encerrou em ${until}`;
  if (left === 0) return `Marque até hoje, ${until}`;
  return `Marque até ${until}`;
}
