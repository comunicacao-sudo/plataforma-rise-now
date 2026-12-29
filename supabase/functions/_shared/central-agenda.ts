// @ts-nocheck
/**
 * 1:1 combinado pelo WhatsApp e marcado sozinho na plataforma (Ana, 28/12).
 * A central do hub conversa; aqui ficam só as regras, pelo mesmo núcleo do site
 * (booking-core.ts). Contrato: docs/central/agenda-whatsapp.md.
 *
 * A central só confirma ao mentorado quando a resposta é `ok: true`. Erro vai para a Ana.
 * O aviso à mentora sai da automação "Mentora: 1:1 agendado com ela"; nada é enviado daqui.
 * Nunca registrar telefone em log.
 */
import {
  BookingError,
  OFFERING_FIELDS,
  bookSlot,
  cancelReservation,
  cancellationDeadlinePassed,
  isEligibleForOffering,
  mentorNameOf,
  reservationById,
  availableSlots,
} from "./booking-core.ts";
import { CentralError, menteeByPhone } from "./central-questionnaire.ts";

export const AGENDA_ROUTES = ["horarios", "marcar", "remarcar", "cancelar", "meus"];

const TEAM = "Vou pedir para a equipe da RISE NOW verificar.";
const DAY_MS = 86400000;

/** Erros do núcleo viram códigos da central. A explicação é a mesma do site. */
const BOOKING_STATUS = {
  fora_da_turma: 409,
  periodo_invalido: 400,
  erro_reservas: 503,
  google_mentora: 503,
  horario_indisponivel: 409,
  horario_ocupado: 409,
  google_falhou: 502,
  reserva_nao_encontrada: 404,
  acesso_negado: 404,
  prazo_encerrado: 409,
};
function asCentral(error) {
  if (error instanceof BookingError)
    return new CentralError(error.code, BOOKING_STATUS[error.code] ?? 409, error.message);
  return error;
}

const str = (value, max) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;
const isoOk = (value) => str(value, 40) && Number.isFinite(Date.parse(value));

export function validateAgendaBody(acao, body) {
  const ok = body && typeof body === "object" && !Array.isArray(body);
  if (!ok || !str(body.telefone, 40)) return false;
  if (body.ofertaId !== undefined && !str(body.ofertaId, 80)) return false;
  if (acao === "horarios")
    return (
      (body.dias === undefined ||
        (Number.isInteger(body.dias) && body.dias >= 1 && body.dias <= 14)) &&
      (body.limite === undefined ||
        (Number.isInteger(body.limite) && body.limite >= 1 && body.limite <= 20))
    );
  if (acao === "marcar") return isoOk(body.inicio);
  if (acao === "remarcar") return str(body.reservaId, 80) && isoOk(body.inicio);
  if (acao === "cancelar") return str(body.reservaId, 80);
  if (acao === "meus") return true;
  return false;
}

/** "seg, 29/12 às 10h45", no fuso da oferta. */
export function slotLabel(iso, timeZone = "America/Sao_Paulo") {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("pt-BR", {
      timeZone,
      weekday: "short",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(iso))
      .map((part) => [part.type, part.value]),
  );
  const weekday = String(parts.weekday ?? "").replace(".", "");
  const minutes = parts.minute === "00" ? "" : parts.minute;
  return `${weekday}, ${parts.day}/${parts.month} às ${Number(parts.hour)}h${minutes}`;
}

/** Matrícula ativa com o e-mail (o convite do Google vai para ele). */
async function bookingEnrollmentOf(admin, userId) {
  const { data, error } = await admin
    .from("enrollments")
    .select(
      "id, cohort_id, mentee_id, mentee:profiles!enrollments_mentee_id_fkey(email, full_name, display_name)",
    )
    .eq("mentee_id", userId)
    .eq("status", "ativa")
    // Duas matrículas ativas faziam o maybeSingle falhar e a agenda sumir: vale a mais recente.
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data)
    throw new CentralError("sem_matricula", 404, `Não encontrei uma matrícula ativa. ${TEAM}`);
  return data;
}

function offeringView(offering) {
  return {
    id: offering.id,
    titulo: offering.title,
    mentora: mentorNameOf(offering),
    duracaoMinutos: offering.duration_minutes,
  };
}

/** A oferta de 1:1 da pessoa. Mais de uma: a central pergunta qual (ofertaId). */
async function offeringFor(admin, enrollment, ofertaId) {
  let query = admin
    .from("booking_offerings")
    .select(OFFERING_FIELDS)
    .is("deleted_at", null)
    .eq("status", "active");
  if (ofertaId) query = query.eq("id", ofertaId);
  const { data, error } = await query.order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  const eligible = (data ?? []).filter((offering) => isEligibleForOffering(offering, enrollment));
  if (!eligible.length)
    throw new CentralError("sem_oferta", 404, `Não há 1:1 aberto para esta pessoa. ${TEAM}`);
  if (eligible.length > 1)
    throw new CentralError("escolher_oferta", 409, "Há mais de um tipo de 1:1. Informe ofertaId.", {
      ofertas: eligible.map(offeringView),
    });
  return eligible[0];
}

function reservationView(reservation, offering, joinUrl = null) {
  const timeZone = offering?.timezone || "America/Sao_Paulo";
  return {
    reservaId: reservation.id ?? reservation.reservationId,
    inicio: new Date(reservation.starts_at ?? reservation.startsAt).toISOString(),
    fim: new Date(reservation.ends_at ?? reservation.endsAt).toISOString(),
    rotulo: slotLabel(reservation.starts_at ?? reservation.startsAt, timeZone),
    ...(offering ? { encontro: offering.title, mentora: mentorNameOf(offering) } : {}),
    linkMeet: joinUrl ?? reservation.meeting?.join_url ?? null,
  };
}

/** Reserva futura e confirmada desta matrícula, ou erro neutro. */
async function ownReservation(admin, enrollment, reservaId) {
  const reservation = await reservationById(admin, reservaId);
  if (!reservation || reservation.enrollment_id !== enrollment.id)
    throw new CentralError("reserva_nao_encontrada", 404, "Reserva não encontrada.");
  return reservation;
}

async function horarios(deps, mentee, body, now) {
  const enrollment = await bookingEnrollmentOf(deps.admin, mentee.userId);
  const offering = await offeringFor(deps.admin, enrollment, body.ofertaId);
  const start = new Date(now);
  const end = new Date(now + (body.dias ?? 7) * DAY_MS);
  const result = await availableSlots(
    deps,
    offering,
    enrollment,
    start.toISOString(),
    end.toISOString(),
    { fallbackUserId: mentee.userId, now },
  );
  const timeZone = offering.timezone || "America/Sao_Paulo";
  return {
    nome: mentee.name,
    oferta: offeringView(offering),
    horarios: result.slots.slice(0, body.limite ?? 6).map((slot) => ({
      inicio: slot.startsAt,
      fim: slot.endsAt,
      rotulo: slotLabel(slot.startsAt, timeZone),
    })),
    totalLivres: result.slots.length,
    motivoVazio: result.emptyReason,
  };
}

async function confirmedAt(admin, enrollmentId, startsAt) {
  const { data, error } = await admin
    .from("booking_reservations")
    .select(
      "id, starts_at, ends_at, offering_id, meeting:meetings(join_url), offering:booking_offerings(title, timezone, mentor:profiles!booking_offerings_mentor_id_fkey(full_name, display_name))",
    )
    .eq("enrollment_id", enrollmentId)
    .eq("status", "confirmed")
    .eq("starts_at", startsAt)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

/** Uma chamada anterior ainda está criando este 1:1 (Google demorando): não é erro de horário. */
async function failIfInFlight(admin, enrollmentId, startsAt) {
  const { data, error } = await admin
    .from("booking_reservations")
    .select("id")
    .eq("enrollment_id", enrollmentId)
    .eq("status", "pending")
    .eq("starts_at", startsAt)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (data)
    throw new CentralError(
      "em_andamento",
      409,
      "Esse 1:1 está sendo marcado agora. Chame de novo em alguns segundos.",
    );
}

async function marcar(deps, mentee, body, now) {
  const enrollment = await bookingEnrollmentOf(deps.admin, mentee.userId);
  const startsAt = new Date(body.inicio).toISOString();
  // Pedido repetido (a central tentou de novo): devolve a mesma reserva, sem duplicar.
  const existing = await confirmedAt(deps.admin, enrollment.id, startsAt);
  if (existing)
    return { ok: true, jaMarcado: true, ...reservationView(existing, existing.offering) };
  await failIfInFlight(deps.admin, enrollment.id, startsAt);
  const offering = await offeringFor(deps.admin, enrollment, body.ofertaId);
  const booked = await bookSlot(deps, {
    offering,
    enrollment,
    startsAt,
    windowStart: startsAt,
    windowEnd: new Date(Date.parse(startsAt) + DAY_MS).toISOString(),
    actorId: mentee.userId,
    now,
  });
  await deps.audit?.("one_to_one_via_central", booked.reservationId, mentee.userId, {
    acao: "marcar",
    enrollmentId: enrollment.id,
    startsAt: booked.startsAt,
  });
  return { ok: true, jaMarcado: false, ...reservationView(booked, offering, booked.joinUrl) };
}

async function remarcar(deps, mentee, body, now) {
  const enrollment = await bookingEnrollmentOf(deps.admin, mentee.userId);
  const old = await ownReservation(deps.admin, enrollment, body.reservaId);
  const startsAt = new Date(body.inicio).toISOString();
  if (old.status !== "confirmed") {
    // Já remarcado antes (a central repetiu): o novo horário confirmado é a resposta.
    const existing = await confirmedAt(deps.admin, enrollment.id, startsAt);
    if (existing)
      return {
        ok: true,
        jaMarcado: true,
        antigoCancelado: true,
        ...reservationView(existing, existing.offering),
      };
    throw new CentralError("reserva_cancelada", 409, "Esse 1:1 já foi cancelado.");
  }
  if (old.starts_at && Date.parse(old.starts_at) === Date.parse(startsAt))
    throw new CentralError("mesmo_horario", 409, "O novo horário é igual ao atual.");
  // Mesma regra do cancelamento pelo site: fora do prazo, só a equipe muda.
  if (cancellationDeadlinePassed(old, now))
    throw new CentralError(
      "prazo_encerrado",
      409,
      "O prazo para cancelamento online encerrou. Fale com a equipe RISE.",
    );
  const offering = await offeringFor(deps.admin, enrollment, old.offering_id);
  // O novo já foi marcado numa tentativa anterior que parou no meio: só falta cancelar o antigo.
  const already = await confirmedAt(deps.admin, enrollment.id, startsAt);
  if (!already) await failIfInFlight(deps.admin, enrollment.id, startsAt);
  const newEnd = Date.parse(startsAt) + Number(offering.duration_minutes) * 60000;
  // O banco não deixa a mesma pessoa ter dois 1:1 sobrepostos; marcar o novo antes de
  // cancelar o antigo só funciona sem sobreposição. Com sobreposição, a equipe decide.
  if (
    !already &&
    Date.parse(startsAt) < Date.parse(old.ends_at) &&
    newEnd > Date.parse(old.starts_at)
  )
    throw new CentralError(
      "sobrepoe_atual",
      409,
      "O novo horário encosta no 1:1 atual. Cancele e marque de novo, ou peça à equipe.",
    );
  // Marca o novo primeiro: se falhar, o antigo continua de pé.
  const booked = already
    ? {
        reservationId: already.id,
        startsAt: already.starts_at,
        endsAt: already.ends_at,
        joinUrl: already.meeting?.join_url ?? null,
      }
    : await bookSlot(deps, {
        offering,
        enrollment,
        startsAt,
        windowStart: startsAt,
        windowEnd: new Date(Date.parse(startsAt) + DAY_MS).toISOString(),
        actorId: mentee.userId,
        ignoreReservationId: old.id,
        now,
      });
  // O novo 1:1 fica na mesma etapa da jornada do antigo. Sem isso, o confirm_booking escolhe
  // a próxima etapa livre (a do antigo ainda está ocupada nesse momento) e desloca a trilha.
  const oldStep = old.meeting?.journey_step_key ?? null;
  if (!already && oldStep && booked.meetingId) {
    const { error } = await deps.admin
      .from("meetings")
      .update({ journey_step_key: oldStep })
      .eq("id", booked.meetingId);
    if (error) console.error("[rise-central] remarcar: etapa não copiada", booked.meetingId);
  }
  let antigoCancelado = true;
  try {
    await cancelReservation(deps, {
      reservation: old,
      actorId: mentee.userId,
      menteeId: mentee.userId,
      // O prazo já foi conferido acima; aqui não pode falhar por ele.
      staff: true,
      now,
    });
  } catch (error) {
    antigoCancelado = false;
    console.error("[rise-central] remarcar: antigo não cancelado", old.id, error?.message);
  }
  await deps.audit?.("one_to_one_via_central", booked.reservationId, mentee.userId, {
    acao: "remarcar",
    enrollmentId: enrollment.id,
    de: old.id,
    startsAt: booked.startsAt,
    antigoCancelado,
  });
  return {
    ok: true,
    jaMarcado: !!already,
    antigoCancelado,
    anterior: reservationView(old, offering),
    ...reservationView(booked, offering, booked.joinUrl),
  };
}

async function cancelar(deps, mentee, body, now) {
  const enrollment = await bookingEnrollmentOf(deps.admin, mentee.userId);
  const reservation = await ownReservation(deps.admin, enrollment, body.reservaId);
  const result = await cancelReservation(deps, {
    reservation,
    actorId: mentee.userId,
    menteeId: mentee.userId,
    staff: false,
    now,
  });
  if (!result.alreadyCancelled)
    await deps.audit?.("one_to_one_via_central", reservation.id, mentee.userId, {
      acao: "cancelar",
      enrollmentId: enrollment.id,
    });
  return {
    ok: true,
    jaCancelado: result.alreadyCancelled,
    avisoGoogle: result.googleWarning,
    ...reservationView(reservation, null),
  };
}

async function meus(deps, mentee, now) {
  const enrollment = await bookingEnrollmentOf(deps.admin, mentee.userId);
  const { data, error } = await deps.admin
    .from("booking_reservations")
    .select(
      "id, starts_at, ends_at, meeting:meetings(join_url), offering:booking_offerings(title, timezone, cancellation_notice_hours, mentor:profiles!booking_offerings_mentor_id_fkey(full_name, display_name))",
    )
    .eq("enrollment_id", enrollment.id)
    .eq("status", "confirmed")
    .gte("ends_at", new Date(now).toISOString())
    .order("starts_at");
  if (error) throw new Error(error.message);
  return {
    nome: mentee.name,
    reservas: (data ?? []).map((row) => ({
      ...reservationView(row, row.offering),
      podeMudar: !cancellationDeadlinePassed(row, now),
    })),
  };
}

/**
 * Dados de agenda para a assistente (Fase A): próximos 1:1 e até 3 horários livres, pelas
 * mesmas regras da central. Só leitura. Um erro vira `aviso` com o código, nunca derruba a resposta.
 */
export async function agendaFacts(deps, mentee, now = Date.now()) {
  const facts = { reservas: [], horarios: [], oferta: null, aviso: null };
  try {
    facts.reservas = (await meus(deps, mentee, now)).reservas;
  } catch (error) {
    facts.aviso = error instanceof CentralError ? error.code : "erro_agenda";
    return facts;
  }
  try {
    const free = await horarios(deps, mentee, { dias: 7, limite: 3 }, now);
    facts.oferta = free.oferta;
    facts.horarios = free.horarios;
    if (!free.horarios.length) facts.aviso = free.motivoVazio ?? "sem_horarios";
  } catch (error) {
    const mapped = asCentral(error);
    facts.aviso = mapped instanceof CentralError ? mapped.code : "erro_agenda";
  }
  return facts;
}

/**
 * Ponto de entrada das rotas da agenda. `deps`: { admin, googleFetch, googleBusy,
 * reconcile?, audit?(action, target, actorId, payload), now? }.
 */
export async function handleAgenda(deps, acao, body) {
  if (!AGENDA_ROUTES.includes(acao))
    throw new CentralError("rota_desconhecida", 404, "Rota desconhecida.");
  if (!validateAgendaBody(acao, body))
    throw new CentralError("dados_invalidos", 400, "Dados inválidos para esta rota.");
  const now = deps.now ?? Date.now();
  const mentee = await menteeByPhone(deps.admin, body.telefone);
  try {
    if (acao === "horarios") return await horarios(deps, mentee, body, now);
    if (acao === "marcar") return await marcar(deps, mentee, body, now);
    if (acao === "remarcar") return await remarcar(deps, mentee, body, now);
    if (acao === "cancelar") return await cancelar(deps, mentee, body, now);
    return await meus(deps, mentee, now);
  } catch (error) {
    throw asCentral(error);
  }
}
