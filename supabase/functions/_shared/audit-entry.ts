/**
 * Registro de auditoria com canal e participante (plano 2026-12-29-pendencias-rastreio-disparo-rise,
 * etapa 4). `channel`: plataforma | whatsapp | equipe; `subject_enrollment_id`: a matrícula de quem
 * a ação trata, lida de `payload.enrollmentId`. Se a gravação falhar, tenta de novo uma vez; se as
 * colunas novas ainda não existirem no banco, grava sem elas (nada se perde na ordem de publicação).
 */
export type AuditChannel = "plataforma" | "whatsapp" | "equipe";

type Inserter = {
  from: (table: string) => {
    insert: (row: Record<string, unknown>) => PromiseLike<{ error: { message: string } | null }>;
  };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function auditRow(
  action: string,
  target: string,
  actorId: string | null,
  payload: unknown,
  channel: AuditChannel,
) {
  const enrollmentId =
    payload && typeof payload === "object" && "enrollmentId" in payload
      ? (payload as { enrollmentId?: unknown }).enrollmentId
      : null;
  return {
    actor_id: actorId,
    action,
    target,
    payload,
    channel,
    subject_enrollment_id:
      typeof enrollmentId === "string" && UUID.test(enrollmentId) ? enrollmentId : null,
  };
}

/** Grava; devolve true quando ficou registrado. Nunca lança: a ação principal já aconteceu. */
export async function writeAudit(admin: Inserter, row: ReturnType<typeof auditRow>) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { error } = await admin.from("audit_log").insert(row);
    if (!error) return true;
    if (/channel|subject_enrollment_id/.test(error.message)) {
      const { channel: _channel, subject_enrollment_id: _subject, ...legacy } = row;
      const retry = await admin.from("audit_log").insert(legacy);
      if (!retry.error) return true;
    }
  }
  return false;
}
