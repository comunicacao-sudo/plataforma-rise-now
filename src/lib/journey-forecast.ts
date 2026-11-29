/**
 * "Previsão" de uma etapa da jornada (Ana, 29/11): a mentora escreve o período previsto
 * no editor da Jornada (ex.: "14 a 23/12") e a plataforma mostra "Previsto: 14 a 23/12"
 * enquanto não houver encontro marcado. Data real sempre vence a previsão.
 */
export const FORECAST_LABEL_MAX_LENGTH = 60;

/** Texto limpo como fica salvo: sem espaços sobrando e sem o prefixo "Previsto:". */
export function cleanForecastLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^previst[oa]\s*:?\s*/i, "")
    .trim();
  if (!clean) return null;
  return clean.slice(0, FORECAST_LABEL_MAX_LENGTH).trim() || null;
}

/** "Previsto: 14 a 23/12", ou null quando não há previsão. */
export function forecastText(value: unknown): string | null {
  const label = cleanForecastLabel(value);
  return label ? `Previsto: ${label}` : null;
}

/**
 * Regra única de exibição da data de uma etapa:
 * 1) data real (encontro marcado / data da etapa), já formatada por quem chama;
 * 2) senão, a previsão escrita pela mentora;
 * 3) senão, o texto padrão da tela ("Data a definir" / "Data a confirmar").
 */
export function stepDateLabel(
  dateText: string | null | undefined,
  forecastLabel: unknown,
  fallback = "Data a definir",
): string {
  const date = typeof dateText === "string" ? dateText.trim() : "";
  if (date) return date;
  return forecastText(forecastLabel) ?? fallback;
}
