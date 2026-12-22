import { createEdgeFunction } from "./edge-function-client";

/** Gravações do 1:1 (só equipe). O backend valida tudo; aqui só os tipos da tela. */
export type CommitmentItem = { titulo: string; prazo: string | null };

export type TranscriptSummaryView = {
  discutido: string;
  decisoes: string[];
  combinados_mentorada: CommitmentItem[];
  combinados_equipe: CommitmentItem[];
  proximos_passos: string[];
  feito_na_plataforma: string;
};

export type TranscriptStatus =
  "nova" | "resumindo" | "resumida" | "sem_mentorada" | "ignorada" | "erro";

export type MeetingTranscriptRow = {
  id: string;
  source: "drive" | "manual";
  title: string;
  mentorName: string | null;
  enrollmentId: string | null;
  menteeName: string | null;
  recordedAt: string | null;
  status: TranscriptStatus;
  summary: TranscriptSummaryView | null;
  note: string | null;
};

export type ScanAccount = { mentora: string; arquivos?: number; novas?: number; erro?: string };

export type MeetingTranscriptsState = {
  lastScanAt: string | null;
  lastScanResult: { contas?: ScanAccount[] } | null;
  transcripts: MeetingTranscriptRow[];
  mentees: Array<{ enrollmentId: string; name: string }>;
};

export const listMeetingTranscripts = createEdgeFunction<undefined, MeetingTranscriptsState>(
  "listMeetingTranscripts",
);
export const scanMeetingTranscriptsNow = createEdgeFunction<
  undefined,
  {
    ok: boolean;
    scan: { contas: ScanAccount[] };
    summaries: { collected: number; started: number };
  }
>("scanMeetingTranscriptsNow");
export const pasteMeetingTranscript = createEdgeFunction<
  { enrollmentId: string; recordedAt?: string; title?: string; text: string },
  { ok: boolean; id: string }
>("pasteMeetingTranscript");
export const assignMeetingTranscript = createEdgeFunction<
  { id: string; enrollmentId: string },
  { ok: boolean }
>("assignMeetingTranscript");
export const ignoreMeetingTranscript = createEdgeFunction<{ id: string }, { ok: boolean }>(
  "ignoreMeetingTranscript",
);
