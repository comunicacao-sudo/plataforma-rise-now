/**
 * Título do documento durante a impressão. O navegador usa esse título como nome
 * sugerido do arquivo ao "Salvar como PDF", então ele não pode ter caracteres
 * inválidos em nomes de arquivo (Windows, macOS, Android).
 */
export function assessmentPdfTitle(name: string): string {
  const safe = name
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return safe ? `Mapeamento RISE - ${safe}` : "Mapeamento RISE";
}
