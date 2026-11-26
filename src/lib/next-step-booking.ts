import type { NextJourneyStep } from "@/lib/journey.functions";

export const BOOKED_ONE_TO_ONE_LABEL = "Ver meu encontro na agenda";

type Booking = { startsAt: string; endsAt: string; mentorName?: string | null };

/** O Início só precisa consultar as reservas quando o próximo passo é marcar o 1:1. */
export function needsBookingLookup(step: NextJourneyStep | undefined): boolean {
  return step?.format === "individual_1_1" && step.actionLabel === "Agendar meu encontro";
}

/**
 * A reserva de 1:1 fica em `booking_reservations`, separada da etapa da jornada. Sem esta
 * ligação, o Início continuava pedindo "Agendar meu encontro" depois da reserva feita.
 * Com uma reserva futura, o próximo passo mostra a data marcada e leva para a Agenda.
 */
export function withBookedOneToOne(
  step: NextJourneyStep,
  bookings: Booking[] | undefined,
  now = Date.now(),
): NextJourneyStep {
  if (!needsBookingLookup(step) || !bookings?.length) return step;
  const next = [...bookings]
    .filter((booking) => Date.parse(booking.endsAt) >= now)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))[0];
  if (!next) return step;
  return {
    ...step,
    scheduledAt: next.startsAt,
    actionLabel: BOOKED_ONE_TO_ONE_LABEL,
    ...(next.mentorName && !step.responsibleName ? { responsibleName: next.mentorName } : {}),
  };
}
