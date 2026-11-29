/* eslint-disable @typescript-eslint/no-explicit-any -- compatibility facade; Edge Function validates inputs */
import { createEdgeFunction } from "./edge-function-client";

export type RiseDirectory = {
  isAdmin: boolean;
  me: string;
  staff: Array<{
    id: string;
    name: string;
    email: string;
    isAdmin: boolean;
    staffType: string | null;
    specialtyId: string | null;
    specialty: string | null;
    avatarUrl: string | null;
    phone: string | null;
    contactEmail: string | null;
  }>;
  access: Array<{
    id: string;
    userId: string | null;
    name: string;
    email: string;
    role: "admin" | "mentor" | "mentee";
    status: "aguardando" | "ativo" | "revogado";
    createdAt: string;
    archivedAt: string | null;
    trashId?: string | null;
    phone?: string | null;
    cohortId?: string | null;
  }>;
  specialties: Array<{ id: string; name: string; category: string }>;
  cohorts: Array<{
    id: string;
    name: string;
    starts_on: string | null;
    ends_on: string | null;
    [key: string]: unknown;
  }>;
  phases: Array<{
    id: string;
    month_number: number;
    title: string;
    pillar: string;
    lessons: Array<{ id: string; title: string; kind: string; position: number }>;
  }>;
  enrollments: Array<{
    id: string;
    status: string;
    progress: number;
    month: number;
    cohortId: string | null;
    menteeId: string;
    name: string;
    email: string;
    profession: string;
    avatarUrl: string | null;
    phone: string | null;
    contactEmail: string | null;
  }>;
  /** "RISE 90 parado": sem atualização há 14+ dias ou sem objetivo a partir do mês 4. */
  rise90Stale?: Array<{
    enrollmentId: string;
    name: string;
    reason: "stale" | "no_goal";
    days: number | null;
  }>;
};

export const getDirectory = createEdgeFunction<undefined, RiseDirectory>("getDirectory");
export const createMember: any = createEdgeFunction("createMember");
export const createMentorSpecialty: any = createEdgeFunction("createMentorSpecialty");
export const updateEnrollment: any = createEdgeFunction("updateEnrollment");
export const updateAccess: any = createEdgeFunction("updateAccess");
export const setAccessArchived: any = createEdgeFunction("setAccessArchived");
export const resetMemberPassword: any = createEdgeFunction("resetMemberPassword");
/** Avisa a participante (na plataforma) que a entrega recebeu retorno da mentora. */
export const notifySubmissionFeedback = createEdgeFunction<
  { submissionId: string },
  { ok: boolean; notified: boolean }
>("notifySubmissionFeedback");

export type AccessListView = "active" | "archived" | "duplicates";

export function filterDirectoryAccess(access: RiseDirectory["access"], view: AccessListView) {
  return access.filter((entry) =>
    view === "archived" ? Boolean(entry.archivedAt) : !entry.archivedAt,
  );
}

export function matchesAccessArchiveConfirmation(value: string) {
  return value.trim().toLocaleUpperCase("pt-BR") === "EXCLUIR";
}
