/**
 * "Previsão" de uma etapa da jornada (Ana, 29/11): a mentora escreve o período previsto
 * no editor da Jornada (ex.: "14 a 23/12") e a plataforma mostra "Previsto: 14 a 23/12"
 * enquanto não houver encontro marcado. Data real sempre vence a previsão.
 */
import { bookingWindowText, type OneToOneWindow } from "./one-to-one-window";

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
 * Sem data marcada: o prazo do período do 1:1 ("Marque até 04/01") vence a previsão
 * escrita pela mentora ("Previsto: 14 a 23/12"). Null quando não há nenhum dos dois.
 */
export function stepWhenText(
  forecastLabel: unknown,
  bookingWindow?: OneToOneWindow | null,
): string | null {
  return bookingWindowText(bookingWindow) ?? forecastText(forecastLabel);
}

/**
 * Regra única de exibição da data de uma etapa:
 * 1) data real (encontro marcado / data da etapa), já formatada por quem chama;
 * 2) senão, o prazo do período do 1:1 ("Marque até 04/01");
 * 3) senão, a previsão escrita pela mentora;
 * 4) senão, o texto padrão da tela ("Data a definir" / "Data a confirmar").
 */
export function stepDateLabel(
  dateText: string | null | undefined,
  forecastLabel: unknown,
  fallback = "Data a definir",
  bookingWindow?: OneToOneWindow | null,
): string {
  const date = typeof dateText === "string" ? dateText.trim() : "";
  if (date) return date;
  return stepWhenText(forecastLabel, bookingWindow) ?? fallback;
}
