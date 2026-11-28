/** Nome do pilar a partir da letra guardada no banco ("R" → "Reflexão"). Nome completo passa direto. */
const PILLARS: Record<string, string> = {
  R: "Reflexão",
  I: "Identidade",
  S: "Segurança",
  E: "Evolução",
};
export function pillarName(value: string | null | undefined) {
  const v = (value ?? "").trim();
  return PILLARS[v.toUpperCase()] ?? v;
}

/** Só a primeira letra maiúscula: "quarta-feira, 17:00" → "Quarta-feira, 17:00". */
export function capitalizeFirst(text: string) {
  return text ? text.charAt(0).toLocaleUpperCase("pt-BR") + text.slice(1) : text;
}
