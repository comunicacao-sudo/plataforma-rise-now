import { createEdgeFunction } from "./edge-function-client";

/** Pendências e histórico (plano 2026-12-29-pendencias-rastreio-disparo-rise, etapa 3). */
export type PendingKind = "agenda" | "questionario" | "etapa" | "aula" | "rise90" | "tarefa";

export type PendingItem = {
  enrollmentId: string;
  key: string;
  tipo: PendingKind;
  responsavel: "mentorada" | "equipe";
  texto: string;
  desde: string | null;
  prazo: string | null;
  atrasoDias: number;
  resolvivelPorWhats: boolean;
};

export type MenteePending = {
  enrollmentId: string;
  menteeId: string;
  nome: string;
  itens: PendingItem[];
  /** Quantas pendências desta participante a equipe decidiu não cobrar. */
  dispensadas: number;
};

export type DismissedItem = PendingItem & {
  dispensaId: string;
  paraTodas: boolean;
  dispensadaEm: string;
};

export type HistoryEvent = {
  quando: string;
  tipo: "etapa" | "questionario" | "aula" | "agenda" | "whatsapp" | "tarefa";
  texto: string;
  canal: "plataforma" | "equipe" | "whatsapp";
};

export type MenteeTask = {
  id: string;
  titulo: string;
  prazo: string | null;
  responsavel: "mentorada" | "equipe";
  feitaEm: string | null;
  feitaPor: "plataforma" | "whatsapp" | "equipe" | null;
};

export const listPendencias = createEdgeFunction<undefined, { mentoradas: MenteePending[] }>(
  "listPendencias",
);
export const getMenteeFollowup = createEdgeFunction<
  { enrollmentId: string },
  {
    itens: PendingItem[];
    dispensadas: DismissedItem[];
    historico: HistoryEvent[];
    tarefas: MenteeTask[];
  }
>("getMenteeFollowup");
export const createMenteeTask = createEdgeFunction<
  {
    enrollmentId: string;
    title: string;
    dueDate: string | null;
    responsible: "mentorada" | "equipe";
  },
  { id: string }
>("createMenteeTask");
export const completeMenteeTask = createEdgeFunction<
  { taskId: string },
  { ok: true; jaFeita: boolean }
>("completeMenteeTask");
export const dismissPending = createEdgeFunction<
  { enrollmentId: string; key: string; paraTodas: boolean },
  { ok: true }
>("dismissPending");
export const restorePending = createEdgeFunction<{ dismissalId: string }, { ok: true }>(
  "restorePending",
);
export const removeMenteeTask = createEdgeFunction<{ taskId: string }, { ok: true }>(
  "removeMenteeTask",
);
export const getMyPendencias = createEdgeFunction<undefined, { itens: PendingItem[] }>(
  "getMyPendencias",
);
