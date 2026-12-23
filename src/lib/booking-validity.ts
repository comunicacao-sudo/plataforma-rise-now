/** Validade das regras de disponibilidade 1:1, mostrada para a equipe na agenda. */

const DAY = 86400000;
const toUtc = (date: string) => Date.parse(`${date}T00:00:00Z`);

export type RuleValidity = {
  /** "até 31/12" ou null quando a regra não tem fim. */
  label: string | null;
  status: "sem_fim" | "ok" | "vencendo" | "vencida";
  /** Dias até vencer (0 = vence hoje). Só quando há data de fim. */
  daysLeft: number | null;
  /** Selo curto: "vencida", "vence hoje", "vence em 3 dias". */
  badge: string | null;
};

export function ruleValidity(validUntil: string | null | undefined, today: string): RuleValidity {
  if (!validUntil) return { label: null, status: "sem_fim", daysLeft: null, badge: null };
  const [, month, day] = validUntil.split("-");
  const label = `até ${day}/${month}`;
  const daysLeft = Math.round((toUtc(validUntil) - toUtc(today)) / DAY);
  if (daysLeft < 0) return { label, status: "vencida", daysLeft, badge: "vencida" };
  if (daysLeft <= 7)
    return {
      label,
      status: "vencendo",
      daysLeft,
      badge:
        daysLeft === 0 ? "vence hoje" : `vence em ${daysLeft} ${daysLeft === 1 ? "dia" : "dias"}`,
    };
  return { label, status: "ok", daysLeft, badge: null };
}

/** Nova data de fim ao estender: soma dias a partir do fim atual ou de hoje, o que for maior. */
export function extendedUntil(
  rules: Array<{ validUntil: string | null }>,
  days: number,
  today: string,
): string {
  const ends = rules.map((rule) => rule.validUntil).filter(Boolean) as string[];
  const base = [today, ...ends].sort().at(-1) as string;
  return new Date(toUtc(base) + days * DAY).toISOString().slice(0, 10);
}

/** Frase para o dia vazio, conforme o motivo calculado no servidor. */
export function emptyReasonText(
  reason: string | null | undefined,
  options: { staff?: boolean; mentorGoogleAccount?: string | null | undefined } = {},
): string {
  switch (reason) {
    case "regra_vencida":
      return options.staff
        ? "Os horários desta disponibilidade venceram. Use “Estender validade” para liberar de novo."
        : "Os horários deste encontro estão sendo renovados. Tente de novo em breve ou fale com a equipe RISE.";
    case "google_ocupado":
      return options.staff
        ? `A agenda Google da mentora está ocupada nesse período${
            options.mentorGoogleAccount ? ` (conta conectada: ${options.mentorGoogleAccount})` : ""
          }. Confira se é a conta certa e se não há evento de dia inteiro marcado como ocupado.`
        : "A agenda da mentora está cheia nesse período. Tente outro mês ou fale com a equipe RISE.";
    case "reservado":
      return "Todos os horários desse período já foram reservados.";
    case "bloqueado":
      return "A equipe bloqueou as datas desse período.";
    case "sem_regra":
      return options.staff
        ? "Esta disponibilidade não tem horários semanais nesse período. Use “Editar” para incluir dias e horários."
        : "Ainda não há horários abertos para este encontro.";
    default:
      return "Nenhum horário livre nos próximos 30 dias.";
  }
}
