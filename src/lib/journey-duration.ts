/** Soma as durações das aulas de uma etapa. `null` quando nenhuma aula tem duração. */
export function totalMinutes(videos: Array<{ durationMinutes?: number | null }> | undefined) {
  const known = (videos ?? []).filter((v) => typeof v.durationMinutes === "number");
  if (!known.length) return null;
  return known.reduce((sum, v) => sum + (v.durationMinutes ?? 0), 0);
}

/** "45 min", "1 h", "1 h 20". */
export function formatMinutes(minutes: number | null | undefined) {
  if (!minutes || minutes <= 0) return null;
  const rounded = Math.round(minutes);
  if (rounded < 60) return `${rounded} min`;
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return m ? `${h} h ${String(m).padStart(2, "0")}` : `${h} h`;
}

/**
 * Rótulo do cartão da etapa. Com várias aulas, a duração é a soma de todas — nunca a
 * da aula aberta (antes aparecia "13 aulas · 3 min" numa etapa de mais de uma hora).
 */
export function stageMetaLabel(
  videos: Array<{ durationMinutes?: number | null }> | undefined,
  singleMinutes: number | null | undefined,
  singleLabel: string,
) {
  const count = videos?.length ?? 0;
  if (count > 1) {
    const total = formatMinutes(totalMinutes(videos));
    return `${count} aulas${total ? ` · ${total}` : ""}`;
  }
  const single = formatMinutes(singleMinutes);
  return `${singleLabel}${single ? ` · ${single}` : ""}`;
}
