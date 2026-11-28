/**
 * Título do período da agenda em português correto: só a primeira letra maiúscula
 * ("22 a 28 de nov. de 2026", "Novembro de 2026", "Sexta-feira, 28 de novembro").
 * Antes o CSS capitalizava cada palavra: "22 De Nov. A 28 De Nov. De 2026".
 */
const cap = (s: string) => s.charAt(0).toLocaleUpperCase("pt-BR") + s.slice(1);

export function calendarPeriodTitle(mode: "day" | "week" | "month", start: Date, end?: Date) {
  if (mode === "day")
    return cap(
      start.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" }),
    );
  if (mode === "month")
    return cap(start.toLocaleDateString("pt-BR", { month: "long", year: "numeric" }));
  const last = end ?? start;
  const month = (d: Date) => d.toLocaleDateString("pt-BR", { month: "short" });
  const sameMonth =
    start.getMonth() === last.getMonth() && start.getFullYear() === last.getFullYear();
  const sameYear = start.getFullYear() === last.getFullYear();
  const left = sameMonth
    ? `${start.getDate()}`
    : `${start.getDate()} de ${month(start)}${sameYear ? "" : ` de ${start.getFullYear()}`}`;
  return `${left} a ${last.getDate()} de ${month(last)} de ${last.getFullYear()}`;
}
