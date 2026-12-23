/* eslint-disable @typescript-eslint/no-explicit-any -- compatibility facade; Edge Function validates inputs */
import { createEdgeFunction } from "./edge-function-client";

export const googleStatus = createEdgeFunction<
  undefined,
  { connected: boolean; reconnectRequired: boolean; email: string | null }
>("googleStatus");
export const startGoogleConnect = createEdgeFunction<undefined, { authorizationUrl: string }>(
  "startGoogleConnect",
);
export const completeGoogleConnect: any = createEdgeFunction("completeGoogleConnect");
export const disconnectGoogle: any = createEdgeFunction("disconnectGoogle");
export const googleDriveStatus = createEdgeFunction<
  undefined,
  {
    connected: boolean;
    reconnectRequired: boolean;
    email: string | null;
    videos: Array<{ id: string; title: string; audience: string | null; authorized: boolean }>;
  }
>("googleDriveStatus");
export const startGoogleDriveConnect = createEdgeFunction<undefined, { authorizationUrl: string }>(
  "startGoogleDriveConnect",
);
export const authorizeDriveVideo = createEdgeFunction<
  { contentId: string },
  {
    ok: boolean;
    durationSeconds: number | null;
  }
>("authorizeDriveVideo");
export const disconnectGoogleDrive = createEdgeFunction<undefined, { ok: boolean }>(
  "disconnectGoogleDrive",
);
export const createMeeting: any = createEdgeFunction("createMeeting");
export const updateMeeting: any = createEdgeFunction("updateMeeting");
export const cancelMeeting: any = createEdgeFunction("cancelMeeting");

export type CalendarEvent = {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  source: "google" | "rise" | "journey";
  kind: "google" | "collective" | "individual";
  joinUrl: string | null;
};

export type BookingOffering = {
  id: string;
  title: string;
  description: string | null;
  mentorId: string;
  mentorName: string;
  durationMinutes: number;
  bufferMinutes: number;
  bookingNoticeHours?: number;
  cancellationNoticeHours: number;
  journeyStepKey?: string | null;
  status: "active" | "paused" | "archived";
  cohortIds: string[];
  rules: Array<{
    id: string;
    weekday: number;
    startTime: string;
    endTime: string;
    validFrom: string;
    validUntil: string | null;
  }>;
};

export const getCalendarOverview = createEdgeFunction<
  { startsAt: string; endsAt: string },
  { events: CalendarEvent[]; googleConnected: boolean; reconnectRequired: boolean }
>("getCalendarOverview");
export const listBookingOfferings = createEdgeFunction<
  undefined,
  { offerings: BookingOffering[]; staff: boolean }
>("listBookingOfferings");
export const createBookingOffering: any = createEdgeFunction("createBookingOffering");
export const updateBookingOffering: any = createEdgeFunction("updateBookingOffering");
export const getAvailableBookingSlots = createEdgeFunction<
  /** enrollmentId: só a equipe, para marcar o 1:1 por uma mentorada. */
  { offeringId: string; startsAt: string; endsAt: string; enrollmentId?: string },
  {
    slots: Array<{ startsAt: string; endsAt: string }>;
    googleConnected: boolean;
    /** Preenchido só quando não sobrou nenhum horário no período. */
    emptyReason?: BookingEmptyReason | null;
    /** Só para a equipe, quando o Google da mentora é o que ocupa. */
    mentorGoogleAccount?: string | null;
  }
>("getAvailableBookingSlots");
export type BookingEmptyReason =
  "regra_vencida" | "google_ocupado" | "reservado" | "bloqueado" | "sem_regra";
export type BookingBlock = {
  id: string;
  startsAt: string;
  endsAt: string;
  reason: string | null;
};
export const saveBookingAvailability: any = createEdgeFunction("saveBookingAvailability");
export const extendBookingValidity = createEdgeFunction<
  { id: string; validUntil: string },
  { ok: boolean; updated: number }
>("extendBookingValidity");
export const listBookingBlocks = createEdgeFunction<
  { offeringId: string },
  { blocks: BookingBlock[] }
>("listBookingBlocks");
export const addBookingBlock = createEdgeFunction<
  { offeringId: string; startsAt: string; endsAt: string; reason?: string | undefined },
  { ok: boolean; id: string }
>("addBookingBlock");
export const removeBookingBlock = createEdgeFunction<{ id: string }, { ok: boolean }>(
  "removeBookingBlock",
);
export const bookOneToOne: any = createEdgeFunction("bookOneToOne");
/** Mentoradas com matrícula ativa, para a equipe marcar o 1:1 por elas. */
export const listBookableMentees = createEdgeFunction<
  undefined,
  { mentees: Array<{ enrollmentId: string; cohortId: string | null; name: string }> }
>("listBookableMentees");
export const cancelOneToOne: any = createEdgeFunction("cancelOneToOne");
export const listMyBookings = createEdgeFunction<
  undefined,
  {
    bookings: Array<{
      id: string;
      title: string;
      mentorName: string;
      startsAt: string;
      endsAt: string;
      cancellationNoticeHours: number;
    }>;
  }
>("listMyBookings");
