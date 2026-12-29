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
};

export type HistoryEvent = {
  quando: string;
  tipo: "etapa" | "questionario" | "aula" | "agenda" | "whatsapp";
  texto: string;
  canal: "plataforma" | "equipe" | "whatsapp";
};

export const listPendencias = createEdgeFunction<undefined, { mentoradas: MenteePending[] }>(
  "listPendencias",
);
export const getMenteeFollowup = createEdgeFunction<
  { enrollmentId: string },
  { itens: PendingItem[]; historico: HistoryEvent[] }
>("getMenteeFollowup");
export const getMyPendencias = createEdgeFunction<undefined, { itens: PendingItem[] }>(
  "getMyPendencias",
);
