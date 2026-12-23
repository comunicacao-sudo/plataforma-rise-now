import { computeBookingSlots } from "./booking-slots.ts";

type Busy = { startsAt: string; endsAt: string };

export type BookingEmptyReason =
  "regra_vencida" | "google_ocupado" | "reservado" | "bloqueado" | "sem_regra";

/**
 * Explica por que um período ficou sem nenhum horário livre.
 * Conta os horários sem cada fonte de ocupação (como o diagnóstico da agenda)
 * e devolve a causa que, sozinha, mais tira horários.
 */
export function bookingEmptyReason(
  offering: any,
  startsAt: string,
  endsAt: string,
  sources: { reservas: Busy[]; bloqueios: Busy[]; google: Busy[] },
  now = Date.now(),
): BookingEmptyReason {
  const count = (o: any, busy: Busy[]) =>
    computeBookingSlots(o, startsAt, endsAt, busy, now).length;
  const free = count(offering, []);
  if (free === 0) {
    const semValidade = {
      ...offering,
      rules: (offering.rules ?? []).map((rule: any) => ({ ...rule, valid_until: null })),
    };
    return count(semValidade, []) > 0 ? "regra_vencida" : "sem_regra";
  }
  const candidates: [BookingEmptyReason, Busy[]][] = [
    ["bloqueado", sources.bloqueios],
    ["reservado", sources.reservas],
    ["google_ocupado", sources.google],
  ];
  let best: BookingEmptyReason = "google_ocupado";
  let bestLeft = Infinity;
  for (const [reason, busy] of candidates) {
    if (!busy.length) continue;
    const left = count(offering, busy);
    if (left < bestLeft) {
      best = reason;
      bestLeft = left;
    }
  }
  return best;
}
