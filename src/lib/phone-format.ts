/**
 * Telefone brasileiro legível: "5511963966358" → "(11) 96396-6358".
 * Número que não reconhece volta como veio (nunca esconde o contato).
 */
export function formatBrazilPhone(raw: string | null | undefined): string {
  if (!raw) return "";
  if (/^\s*\+(?!\s*55)/.test(raw)) return raw.trim(); // estrangeiro: como veio
  let digits = raw.replace(/\D/g, "");
  if (digits.length >= 12 && digits.startsWith("55")) digits = digits.slice(2);
  if (digits.length === 11)
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  if (digits.length === 10)
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  return raw.trim();
}
