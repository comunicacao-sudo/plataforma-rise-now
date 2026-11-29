/**
 * Ritmo de envio do WhatsApp (anti-bloqueio do número institucional).
 * Módulo puro (sem Deno/Node): usado pelo rise-cron e pelos testes.
 *
 * Ana, 29/11: mensagens em rajada (20 por execução, 3,5 s entre elas) têm cara de robô.
 * Agora: pausa aleatória de 20 a 90 s entre mensagens, no máximo 3 mensagens no privado
 * por execução e no máximo 30 no privado por hora (janela móvel, somando execuções).
 * A execução do rise-cron tem limite de tempo: em vez de esperar demais, envia menos e
 * deixa o restante para a próxima execução.
 */

export const SEND_GAP_MIN_MS = 20_000;
export const SEND_GAP_MAX_MS = 90_000;
/** Mensagens no privado por execução do rise-cron. */
export const MAX_PRIVATE_SENDS_PER_RUN = 3;
/** Mensagens no privado por hora, somando todas as execuções. */
export const MAX_PRIVATE_SENDS_PER_HOUR = 30;
export const HOUR_MS = 3_600_000;
/**
 * Tempo total que uma execução pode usar (o limite da Edge Function é 150 s no plano
 * gratuito). Inclui a última mensagem: o gateway pode levar até 20 s para responder.
 */
export const RUN_BUDGET_MS = 140_000;
export const GATEWAY_SEND_TIMEOUT_MS = 20_000;

/** Pausa aleatória entre 20 e 90 segundos. */
export function randomSendGap(random: () => number = Math.random) {
  const value = Math.min(1, Math.max(0, random()));
  return Math.round(SEND_GAP_MIN_MS + value * (SEND_GAP_MAX_MS - SEND_GAP_MIN_MS));
}

/**
 * Pausa que ainda cabe nesta execução, ou null se não cabe nem a pausa mínima
 * (aí o envio fica para a próxima execução, sem estourar o limite de tempo).
 */
export function gapThatFits(elapsedMs: number, desiredGapMs: number) {
  const available = RUN_BUDGET_MS - GATEWAY_SEND_TIMEOUT_MS - elapsedMs;
  if (available < SEND_GAP_MIN_MS) return null;
  return Math.min(desiredGapMs, available);
}

type SentRow = { id: string; provider_message_id?: string | null; sent_at?: string | null };

/**
 * Mensagens no privado enviadas na última hora. Um resumo marca várias linhas com o
 * mesmo provider_message_id: conta como uma mensagem só.
 */
export function privateSendsInLastHour(rows: SentRow[], now: Date) {
  const since = now.getTime() - HOUR_MS;
  const messages = new Set<string>();
  for (const row of rows) {
    if (!row.sent_at || Date.parse(row.sent_at) <= since) continue;
    messages.add(row.provider_message_id || `row:${row.id}`);
  }
  return messages.size;
}

/** Quantas mensagens no privado ainda podem sair nesta execução. */
export function privateSendBudget(sentInLastHour: number) {
  return Math.max(
    0,
    Math.min(MAX_PRIVATE_SENDS_PER_RUN, MAX_PRIVATE_SENDS_PER_HOUR - sentInLastHour),
  );
}

type QueueRow = { chat_id?: string | null; automation_id?: string | null; created_at?: string };

/**
 * Ordem de envio: grupo primeiro (o link do encontro não pode esperar), depois os
 * lembretes ligados a encontro/1:1 (têm hora marcada), depois o resto na ordem da fila.
 */
export function prioritizeBatches<T extends QueueRow>(
  batches: T[][],
  meetingAutomationIds: Set<string>,
) {
  const rank = (batch: T[]) => {
    const row = batch[0]!;
    if (row.chat_id) return 0;
    if (row.automation_id && meetingAutomationIds.has(row.automation_id)) return 1;
    return 2;
  };
  return batches
    .map((batch, index) => ({ batch, index, rank: rank(batch) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.batch);
}
