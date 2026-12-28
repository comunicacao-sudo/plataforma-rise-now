// @ts-nocheck
/**
 * Núcleo do 1:1: horários livres, marcar e cancelar. O site (rise-backend) e a central do
 * WhatsApp (rise-central) usam este mesmo código, então as regras são as mesmas por
 * construção (Ana, 28/12: "usando as mesmas regras do bookOneToOne").
 *
 * O aviso à mentora NÃO sai daqui: a automação "Mentora: 1:1 agendado com ela" (cron
 * booking_confirmed) lê toda reserva confirmada por confirm_booking.
 *
 * `deps`: { admin, googleFetch, googleBusy, reconcile? }.
 */
import { computeBookingSlots } from "./booking-slots.ts";
import { bookingEmptyReason } from "./booking-empty-reason.ts";
import { reconcileGoogleCancellations } from "./google-cancellations.ts";

export class BookingError extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Fila de cancelamentos do Google. Falha aqui vira aviso, nunca esconde o resultado. */
const reconcileWith = (deps) => async (admin) => {
  try {
    return await (deps.reconcile ?? ((db) => reconcileGoogleCancellations(db, deps.googleFetch)))(
      admin,
    );
  } catch (error) {
    console.error("google_reconcile_failed", error?.message ?? "erro");
    return false;
  }
};

const GOOGLE_FAILED = "O Google não conseguiu criar o encontro. Tente novamente.";

export const OFFERING_FIELDS =
  "id, mentor_id, title, description, duration_minutes, buffer_minutes, booking_notice_hours, cancellation_notice_hours, timezone, audience, status, mentor:profiles!booking_offerings_mentor_id_fkey(full_name, display_name, email), cohorts:booking_offering_cohorts(cohort_id), rules:booking_availability_rules(id, weekday, start_time, end_time, valid_from, valid_until, slot_interval_minutes, active)";

export async function offeringById(admin, id) {
  const { data, error } = await admin
    .from("booking_offerings")
    .select(OFFERING_FIELDS)
    .is("deleted_at", null)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

export function isEligibleForOffering(offering, enrollment) {
  if (!offering || offering.status !== "active" || !enrollment) return false;
  if (offering.audience === "all") return true;
  return (offering.cohorts ?? []).some((row) => row.cohort_id === enrollment.cohort_id);
}

export function mentorNameOf(offering) {
  return offering?.mentor?.display_name || offering?.mentor?.full_name || "Mentora RISE";
}

/**
 * Horários livres da oferta para a matrícula: regras semanais, antecedência, reservas da
 * mentora e da mentorada, bloqueios e Google das duas. `ignoreReservationId` tira da conta
 * a reserva que está sendo remarcada.
 */
export async function availableSlots(deps, offering, enrollment, startsAt, endsAt, opts = {}) {
  const { admin, googleBusy } = deps;
  if (!isEligibleForOffering(offering, enrollment))
    throw new BookingError("fora_da_turma", "Horário indisponível para a sua turma.");
  const windowStart = new Date(startsAt);
  const windowEnd = new Date(endsAt);
  if (
    !Number.isFinite(windowStart.getTime()) ||
    !Number.isFinite(windowEnd.getTime()) ||
    windowEnd <= windowStart
  )
    throw new BookingError("periodo_invalido", "Período inválido.");
  const maxEnd = new Date(windowStart.getTime() + 45 * 86400000);
  if (windowEnd > maxEnd)
    throw new BookingError("periodo_invalido", "Consulte no máximo 45 dias por vez.");

  const [
    { data: reservations, error: reservationsError },
    { data: exceptions, error: exceptionsError },
    mentorGoogle,
    menteeGoogle,
  ] = await Promise.all([
    admin
      .from("booking_reservations")
      .select("id, starts_at, ends_at")
      .in("status", ["pending", "confirmed"])
      .or(`mentor_id.eq.${offering.mentor_id},enrollment_id.eq.${enrollment.id}`)
      .lt("starts_at", windowEnd.toISOString())
      .gt("ends_at", windowStart.toISOString()),
    admin
      .from("booking_availability_exceptions")
      .select("starts_at, ends_at, is_available")
      .eq("offering_id", offering.id)
      .lt("starts_at", windowEnd.toISOString())
      .gt("ends_at", windowStart.toISOString()),
    googleBusy(offering.mentor_id, windowStart.toISOString(), windowEnd.toISOString()),
    googleBusy(
      enrollment.mentee_id ?? opts.fallbackUserId,
      windowStart.toISOString(),
      windowEnd.toISOString(),
    ),
  ]);

  if (reservationsError || exceptionsError)
    throw new BookingError("erro_reservas", "Não foi possível conferir os horários reservados.");
  if (!mentorGoogle.connected)
    throw new BookingError(
      "google_mentora",
      "A mentora precisa reconectar o Google Agenda antes de liberar reservas.",
    );
  const reservas = (reservations ?? [])
    .filter((r) => !opts.ignoreReservationId || r.id !== opts.ignoreReservationId)
    .map((r) => ({ startsAt: r.starts_at, endsAt: r.ends_at }));
  const bloqueios = (exceptions ?? [])
    .filter((item) => !item.is_available)
    .map((item) => ({ startsAt: item.starts_at, endsAt: item.ends_at }));
  const google = [...mentorGoogle.busy, ...menteeGoogle.busy];
  const busy = [...reservas, ...google, ...bloqueios];
  const result = computeBookingSlots(
    offering,
    windowStart.toISOString(),
    windowEnd.toISOString(),
    busy,
    opts.now,
  );
  const emptyReason = result.length
    ? null
    : bookingEmptyReason(offering, windowStart.toISOString(), windowEnd.toISOString(), {
        reservas,
        bloqueios,
        google,
      });
  return { slots: result, googleConnected: menteeGoogle.connected, emptyReason };
}

/**
 * Marca o 1:1: reserva pendente → evento no Google da mentora (Meet + convite) →
 * confirm_booking. Qualquer falha desfaz a reserva (compensação), como no site.
 */
export async function bookSlot(deps, input) {
  const { admin, googleFetch } = deps;
  const { offering, enrollment, startsAt, windowStart, windowEnd, actorId } = input;
  const availability = await availableSlots(
    deps,
    offering,
    enrollment,
    windowStart ?? startsAt,
    windowEnd,
    { ignoreReservationId: input.ignoreReservationId, fallbackUserId: actorId, now: input.now },
  );
  // O Google de quem participa é opcional: quando conectado, os horários em conflito já
  // saem da lista; sem ele, a reserva segue e o convite chega pelo e-mail.
  const wanted = new Date(startsAt).toISOString();
  const slot = availability.slots.find((item) => item.startsAt === wanted);
  if (!slot)
    throw new BookingError(
      "horario_indisponivel",
      "Esse horário não está mais disponível. Escolha outro.",
    );
  const { data: reservation, error: reserveError } = await admin
    .from("booking_reservations")
    .insert({
      offering_id: offering.id,
      mentor_id: offering.mentor_id,
      enrollment_id: enrollment.id,
      starts_at: slot.startsAt,
      ends_at: slot.endsAt,
      status: "pending",
      booked_by: actorId,
    })
    .select("id")
    .single();
  if (reserveError)
    throw new BookingError(
      "horario_ocupado",
      "Esse horário acabou de ser reservado. Escolha outro.",
    );
  // ID determinístico permite cancelar também se a resposta do Google se perder.
  let googleEventId = reservation.id.replaceAll("-", "");
  try {
    const mentee = enrollment.mentee;
    const response = await guardedGoogle(googleFetch)(
      offering.mentor_id,
      "/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: googleEventId,
          summary: `RISE NOW · ${offering.title}`,
          description: offering.description ?? "Encontro individual da mentoria RISE NOW.",
          start: { dateTime: slot.startsAt, timeZone: offering.timezone },
          end: { dateTime: slot.endsAt, timeZone: offering.timezone },
          attendees: [{ email: mentee?.email }].filter((item) => item.email),
          conferenceData: {
            createRequest: {
              requestId: reservation.id,
              conferenceSolutionKey: { type: "hangoutsMeet" },
            },
          },
        }),
      },
    );
    if (!response.ok) throw new BookingError("google_falhou", GOOGLE_FAILED);
    const event = await response.json();
    googleEventId = event.id;
    const { data: meetingId, error: confirmError } = await admin.rpc("confirm_booking", {
      p_reservation_id: reservation.id,
      p_google_event_id: googleEventId,
      p_join_url: event.hangoutLink ?? null,
    });
    if (confirmError) throw new Error(confirmError.message);
    return {
      reservationId: reservation.id,
      meetingId,
      startsAt: slot.startsAt,
      endsAt: slot.endsAt,
      joinUrl: event.hangoutLink ?? null,
    };
  } catch (error) {
    const compensation = await admin.rpc("cancel_booking_atomic", {
      p_reservation_id: reservation.id,
      p_actor_id: actorId,
      p_google_event_id: googleEventId,
      p_google_user_id: offering.mentor_id,
    });
    if (compensation.error)
      console.error("booking_compensation_failed", reservation.id, compensation.error.message);
    // A fila mantém novas tentativas se o Google estiver fora do ar.
    await reconcileWith(deps)(admin);
    throw error;
  }
}

/** Erro de rede ou de token no Google vira google_falhou (com compensação), não 500. */
function guardedGoogle(googleFetch) {
  return async (...args) => {
    try {
      return await googleFetch(...args);
    } catch (error) {
      console.error("google_create_failed", error?.message ?? "erro");
      throw new BookingError("google_falhou", GOOGLE_FAILED);
    }
  };
}

export const RESERVATION_FIELDS =
  "id, starts_at, ends_at, status, offering_id, enrollment_id, meeting_id, offering:booking_offerings(cancellation_notice_hours), enrollment:enrollments(mentee_id), meeting:meetings(google_event_id, created_by, join_url, journey_step_key)";

export async function reservationById(admin, id) {
  const { data, error } = await admin
    .from("booking_reservations")
    .select(RESERVATION_FIELDS)
    .eq("id", id)
    .maybeSingle();
  if (error) return null;
  return data;
}

/** Prazo de cancelamento da oferta (a equipe não tem prazo). */
export function cancellationDeadlinePassed(reservation, now = Date.now()) {
  return (
    Date.parse(reservation.starts_at) - now <
    Number(reservation.offering?.cancellation_notice_hours ?? 24) * 3600000
  );
}

/**
 * Cancela o 1:1. `staff` ignora prazo e dono; senão só a própria mentorada (`menteeId`)
 * cancela, e antes do prazo.
 */
export async function cancelReservation(deps, input) {
  const { admin } = deps;
  const reconcile = reconcileWith(deps);
  const reservation = input.reservation ?? (await reservationById(admin, input.reservationId));
  if (!reservation) throw new BookingError("reserva_nao_encontrada", "Reserva não encontrada.");
  if (!input.staff && reservation.enrollment?.mentee_id !== input.menteeId)
    throw new BookingError("acesso_negado", "Acesso negado.");
  if (reservation.status === "cancelled") {
    await reconcile(admin);
    return { ok: true, googleWarning: false, alreadyCancelled: true };
  }
  if (!input.staff && cancellationDeadlinePassed(reservation, input.now))
    throw new BookingError(
      "prazo_encerrado",
      "O prazo para cancelamento online encerrou. Fale com a equipe RISE.",
    );
  const { error: cancelError } = await admin.rpc("cancel_booking_atomic", {
    p_reservation_id: reservation.id,
    p_actor_id: input.actorId,
    p_google_event_id: reservation.meeting?.google_event_id ?? null,
    p_google_user_id: reservation.meeting?.created_by ?? null,
  });
  if (cancelError) throw new Error(cancelError.message);
  const googleWarning = !(await reconcile(admin));
  return { ok: true, googleWarning, alreadyCancelled: false };
}
