/**
 * Pendências de cada mentorada (plano 2026-12-29-pendencias-rastreio-disparo-rise, etapa 2).
 * Regra pura, sem banco, no molde do `todo-items.ts` do Clube: a tela da equipe, a tela da
 * mentorada, o lote da data X e a central usam esta mesma função, então a resposta é a mesma
 * em todo lugar. Quem lê o banco e monta a entrada é outro arquivo.
 *
 * Tipos (respostas da Ana em 29/12): 1:1 não marcado, questionário não enviado, etapa atrasada,
 * aula não assistida, RISE 90 parado e tarefa combinada vencida. Entra no lote da data X a
 * pendência da mentorada com 7 dias ou mais de atraso (`OUTREACH_MIN_DAYS`).
 */
import { RISE90_STALE_DAYS, rise90Staleness, type Rise90Activity } from "./rise90-stale.ts";

/** Dias de atraso até a pendência entrar no lote da data X (Ana, 29/12). */
export const OUTREACH_MIN_DAYS = 7;

const DAY_MS = 86_400_000;

export type PendingKind = "agenda" | "questionario" | "etapa" | "aula" | "rise90" | "tarefa";
/** Quem resolve: a mentorada (entra na cobrança) ou a equipe (só aparece na tela da equipe). */
export type PendingOwner = "mentorada" | "equipe";

export type PendingItem = {
  enrollmentId: string;
  /** Chave estável da pendência: a mesma enquanto ela existir (trava de lote duplicado). */
  key: string;
  tipo: PendingKind;
  responsavel: PendingOwner;
  texto: string;
  /** Desde quando está pendente (AAAA-MM-DD, Brasília); null quando não há data de referência. */
  desde: string | null;
  /** Prazo (AAAA-MM-DD), quando existe. */
  prazo: string | null;
  /** Dias de atraso contados de `desde` (0 se ainda no prazo ou sem data). */
  atrasoDias: number;
  /** Pode ser resolvida pela conversa no WhatsApp (agenda, questionário e tarefa). */
  resolvivelPorWhats: boolean;
};

export type PendingStep = {
  stableKey: string;
  title: string;
  required: boolean;
  monthNumber: number;
  releaseAt: string | null;
  scheduledAt: string | null;
  /** player_ended | final_submission | mentor_confirmation */
  completionRule: string;
  /** recorded_class | live_group | questionnaire | individual_1_1 | cohort_onboarding */
  format?: string | null;
};

/**
 * Questionário dentro de aula é atividade opcional: cada uma faz se quiser e ele nunca vira
 * pendência (Ana, 29/12). O questionário que é a própria etapa continua cobrado.
 */
export const ACTIVITY_STEP_FORMATS = new Set(["recorded_class", "live_group"]);

export type PendingInput = {
  enrollment: {
    id: string;
    status: string;
    currentMonth: number;
    /** Início da jornada (AAAA-MM-DD): referência quando a etapa não tem data. */
    journeyStartsOn: string | null;
  };
  /** Etapas que a mentorada enxerga (versão e alcance já filtrados por quem monta a entrada). */
  steps: PendingStep[];
  completedStepKeys: string[];
  windows: Array<{ id: string; stepKey: string | null; opensOn: string; closesOn: string }>;
  /** Reservas de 1:1 da matrícula; `stepKey` = etapa do encontro. */
  reservations: Array<{ status: string; stepKey: string | null; startsAt: string }>;
  questionnaires: Array<{ contentId: string; title: string; stepKey: string }>;
  submittedQuestionnaireIds: string[];
  videos: Array<{ contentId: string; title: string; stepKey: string }>;
  completedVideoIds: string[];
  rise90: Omit<Rise90Activity, "enrollmentId" | "name"> | null;
  tasks: Array<{
    id: string;
    title: string;
    dueDate: string | null;
    doneAt: string | null;
    responsible: PendingOwner;
  }>;
};

/** Hoje em Brasília (AAAA-MM-DD). */
export function todaySaoPaulo(now = Date.now()) {
  return new Date(now).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

/** AAAA-MM-DD em Brasília de um instante ISO. */
function dayOf(iso: string) {
  return todaySaoPaulo(Date.parse(iso));
}

/** Dias inteiros entre duas datas AAAA-MM-DD (b − a). */
export function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY_MS);
}

/** Início do mês N da jornada: journeyStartsOn + (N − 1) meses. */
function monthStart(journeyStartsOn: string | null, monthNumber: number) {
  if (!journeyStartsOn) return null;
  const d = new Date(`${journeyStartsOn}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + Math.max(0, monthNumber - 1));
  return d.toISOString().slice(0, 10);
}

/** dd/mm de uma data AAAA-MM-DD. */
export function br(date: string) {
  return `${date.slice(8, 10)}/${date.slice(5, 7)}`;
}

/** A etapa já está liberada para a mentorada? (mesma regra de Minha jornada) */
function released(step: PendingStep, currentMonth: number, now: number) {
  if (step.monthNumber > currentMonth) return false;
  return !(step.releaseAt && Date.parse(step.releaseAt) > now);
}

/** Desde quando a etapa conta: liberação, senão data marcada, senão o início do mês dela. */
function stepSince(step: PendingStep, journeyStartsOn: string | null) {
  const when = step.releaseAt ?? step.scheduledAt;
  return when ? dayOf(when) : monthStart(journeyStartsOn, step.monthNumber);
}

const ACTIVE_RESERVATION = new Set(["confirmed", "pending"]);

/** Todas as pendências de uma matrícula. Matrícula que não está ativa não tem pendência. */
export function pendingItems(input: PendingInput, now = Date.now()): PendingItem[] {
  const e = input.enrollment;
  if (e.status !== "ativa") return [];
  const today = todaySaoPaulo(now);
  const late = (since: string | null) => (since ? Math.max(0, daysBetween(since, today)) : 0);
  const items: PendingItem[] = [];
  const add = (item: Omit<PendingItem, "enrollmentId">) =>
    items.push({ enrollmentId: e.id, ...item });

  const done = new Set(input.completedStepKeys);
  const stepByKey = new Map(input.steps.map((s) => [s.stableKey, s]));
  const openSteps = input.steps.filter((s) => released(s, e.currentMonth, now));
  const releasedKeys = new Set(openSteps.map((s) => s.stableKey));

  // 1:1: período aberto (ou já fechado) sem reserva ativa para a etapa do período.
  const bookedSteps = new Set(
    input.reservations
      .filter((r) => ACTIVE_RESERVATION.has(r.status) && r.stepKey)
      .map((r) => r.stepKey as string),
  );
  for (const w of input.windows) {
    if (w.opensOn > today) continue;
    if (w.stepKey && (bookedSteps.has(w.stepKey) || done.has(w.stepKey))) continue;
    const title = w.stepKey ? stepByKey.get(w.stepKey)?.title : null;
    const what = title ? `1:1 de "${title}"` : "1:1";
    const closed = w.closesOn < today;
    add({
      key: `agenda:${w.id}`,
      tipo: "agenda",
      responsavel: "mentorada",
      texto: closed
        ? `${what} não marcado (o prazo era ${br(w.closesOn)})`
        : `${what} liberado até ${br(w.closesOn)} e ainda não marcado`,
      desde: w.opensOn,
      prazo: w.closesOn,
      atrasoDias: late(w.opensOn),
      resolvivelPorWhats: true,
    });
  }

  // Questionário de etapa liberada e ainda não enviado.
  const submitted = new Set(input.submittedQuestionnaireIds);
  for (const q of input.questionnaires) {
    const step = stepByKey.get(q.stepKey);
    if (!step || !releasedKeys.has(q.stepKey) || submitted.has(q.contentId)) continue;
    if (step.format && ACTIVITY_STEP_FORMATS.has(step.format)) continue;
    const since = stepSince(step, e.journeyStartsOn);
    add({
      key: `questionario:${q.contentId}`,
      tipo: "questionario",
      responsavel: "mentorada",
      texto: `Questionário "${q.title}" ainda não enviado`,
      desde: since,
      prazo: null,
      atrasoDias: late(since),
      resolvivelPorWhats: true,
    });
  }

  // Aula (vídeo) de etapa liberada ainda não assistida até o fim.
  const watched = new Set(input.completedVideoIds);
  for (const v of input.videos) {
    const step = stepByKey.get(v.stepKey);
    if (!step || !releasedKeys.has(v.stepKey) || watched.has(v.contentId) || done.has(v.stepKey))
      continue;
    const since = stepSince(step, e.journeyStartsOn);
    add({
      key: `aula:${v.contentId}`,
      tipo: "aula",
      responsavel: "mentorada",
      texto: `Aula "${v.title}" ainda não assistida`,
      desde: since,
      prazo: null,
      atrasoDias: late(since),
      resolvivelPorWhats: false,
    });
  }

  // Etapa obrigatória liberada e não concluída. A que depende da mentora é da equipe.
  const coveredByOthers = new Set([
    // Atividade opcional não cobre a etapa: sem vídeo, a etapa de aula continua aparecendo.
    ...input.questionnaires
      .map((q) => q.stepKey)
      .filter((k) => !ACTIVITY_STEP_FORMATS.has(stepByKey.get(k)?.format ?? "")),
    ...input.videos.map((v) => v.stepKey),
    ...input.windows.map((w) => w.stepKey).filter((k): k is string => !!k),
  ]);
  const windowSteps = new Set(input.windows.map((w) => w.stepKey).filter(Boolean));
  const activeReservations = input.reservations.filter(
    (r) => ACTIVE_RESERVATION.has(r.status) && r.stepKey,
  );
  for (const step of openSteps) {
    if (!step.required || done.has(step.stableKey)) continue;
    const team = step.completionRule === "mentor_confirmation";
    // Para a mentorada, a etapa com questionário, aula ou 1:1 já aparece pelo item específico.
    if (!team && coveredByOthers.has(step.stableKey)) continue;
    let since = stepSince(step, e.journeyStartsOn);
    if (team) {
      // Da equipe só depois do encontro: com 1:1 marcado, conta da data do encontro; com período
      // de 1:1 e nada marcado, quem aparece é o 1:1 da mentorada; data no futuro, ainda não.
      const mine = activeReservations.filter((r) => r.stepKey === step.stableKey);
      if (mine.length) {
        const lastPast = mine
          .map((r) => r.startsAt)
          .filter((startsAt) => Date.parse(startsAt) <= now)
          .sort()
          .at(-1);
        if (!lastPast) continue;
        since = dayOf(lastPast);
      } else if (windowSteps.has(step.stableKey)) continue;
      if (!since || since > today) continue;
    }
    add({
      key: `etapa:${step.stableKey}`,
      tipo: "etapa",
      responsavel: team ? "equipe" : "mentorada",
      texto: team
        ? `Etapa "${step.title}" aguardando confirmação da equipe`
        : `Etapa "${step.title}" ainda não concluída`,
      desde: since,
      prazo: null,
      atrasoDias: late(since),
      resolvivelPorWhats: false,
    });
  }

  // RISE 90 parado (mesma regra do painel da mentora, 14 dias).
  if (input.rise90) {
    const stale = rise90Staleness({ ...input.rise90, enrollmentId: e.id, name: "" }, now);
    if (stale)
      add({
        key: "rise90",
        tipo: "rise90",
        responsavel: "mentorada",
        texto:
          stale.reason === "stale"
            ? `RISE 90 sem atualização há ${stale.days} dias`
            : "RISE 90 ainda sem objetivo",
        desde: null,
        prazo: null,
        atrasoDias: stale.reason === "stale" ? stale.days - RISE90_STALE_DAYS : 0,
        resolvivelPorWhats: false,
      });
  }

  // Tarefa combinada vencida (vence no dia seguinte ao prazo, como no Clube).
  for (const t of input.tasks) {
    if (t.doneAt || !t.dueDate || t.dueDate >= today) continue;
    add({
      key: `tarefa:${t.id}`,
      tipo: "tarefa",
      responsavel: t.responsible,
      texto: `Tarefa "${t.title}" venceu em ${br(t.dueDate)}`,
      desde: t.dueDate,
      prazo: t.dueDate,
      atrasoDias: late(t.dueDate),
      resolvivelPorWhats: t.responsible === "mentorada",
    });
  }

  const order: PendingKind[] = ["agenda", "tarefa", "questionario", "etapa", "aula", "rise90"];
  return items.sort(
    (a, b) => order.indexOf(a.tipo) - order.indexOf(b.tipo) || b.atrasoDias - a.atrasoDias,
  );
}

/**
 * O que entra no lote da data X: só pendências da mentorada com `minDays` ou mais de atraso.
 * O 1:1 entra já, sem esperar os 7 dias: o período tem prazo e esperar faria perder o 1:1.
 */
export function dueForOutreach(items: PendingItem[], minDays = OUTREACH_MIN_DAYS) {
  return items.filter(
    (i) => i.responsavel === "mentorada" && (i.tipo === "agenda" || i.atrasoDias >= minDays),
  );
}
