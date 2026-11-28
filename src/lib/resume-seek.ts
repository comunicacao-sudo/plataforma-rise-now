/**
 * Onde o vídeo deve começar para "continuar de onde parou".
 *
 * O ponto salvo pode chegar DEPOIS que o vídeo carregou (consulta separada).
 * Ele só é aplicado enquanto a mentorada ainda não deu play e o vídeo está no
 * início; depois disso, quem manda é ela. Perto do fim (últimos 3 s), recomeça.
 * Retorna o segundo para pular, ou null para não mexer.
 */
export function resumeSeekTarget({
  initialTime,
  currentTime,
  duration,
  userStarted,
}: {
  initialTime: number | null | undefined;
  currentTime: number;
  duration: number | null | undefined;
  userStarted: boolean;
}): number | null {
  if (userStarted) return null;
  if (!initialTime || !Number.isFinite(initialTime) || initialTime < 1) return null;
  if (currentTime >= 1) return null;
  if (duration && Number.isFinite(duration) && duration > 0) {
    if (initialTime >= duration - 3) return null;
    return Math.min(initialTime, duration);
  }
  return initialTime;
}
