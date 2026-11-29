import { createEdgeFunction } from "./edge-function-client";

export type MentorDirectoryEntry = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  avatarUrl: string | null;
  pillar: "Reflexão" | "Identidade" | "Segurança" | "Evolução";
  summary: string;
  instagram: string | null;
  linkedin: string | null;
};

export type MentorDirectory = {
  mentors: MentorDirectoryEntry[];
};

/** Returns only the intentionally public professional fields of the four RISE mentors. */
export const getMentorDirectory = createEdgeFunction<undefined, MentorDirectory>(
  "getMentorDirectory",
);

/** LGPD: a própria pessoa consulta e retira a autorização de WhatsApp. */
export const getMyWhatsAppConsent = createEdgeFunction<
  undefined,
  {
    authorized: boolean;
    recordedAt: string | null;
    phone?: string | null;
    consentVersion?: string;
  }
>("getMyWhatsAppConsent");
export const revokeMyWhatsAppConsent = createEdgeFunction<
  undefined,
  { authorized: boolean; recordedAt: string | null }
>("revokeMyWhatsAppConsent");

/** LGPD (Auditoria 3, F15): a própria pessoa volta a receber, aceitando o texto versionado. */
export const grantMyWhatsAppConsent = createEdgeFunction<
  { version: string },
  { authorized: boolean; recordedAt: string | null }
>("grantMyWhatsAppConsent");
