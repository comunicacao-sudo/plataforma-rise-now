/**
 * Tradutor único de erros para a tela. Mensagens que o servidor da RISE já escreve
 * em português claro ("Você não tem permissão…") passam como estão. Mensagens
 * técnicas do navegador, da rede ou do banco ("Failed to fetch", "duplicate key…")
 * nunca chegam à pessoa: viram um texto em pt-BR com o próximo passo.
 */

export const CONNECTION_MESSAGE =
  "Sem conexão com a plataforma agora. Confira sua internet e tente novamente.";

const NETWORK =
  /failed to fetch|networkerror|network request failed|load failed|err_internet|err_network|net::|offline|timed? ?out|timeout|aborterror|the operation was aborted|econn|socket|fetch failed/i;

const TECHNICAL =
  /typeerror|referenceerror|syntaxerror|unexpected token|is not a function|cannot read propert|undefined|\bnull\b|json|non-2xx|status code|\b(4\d\d|5\d\d)\b|edge function|functionshttperror|supabase|postgres|pgrst|duplicate key|violates|constraint|relation "|column "|row-level security|jwt|invalid input syntax|internal server error|bad request|unauthorized|forbidden|not found|service unavailable|\bat [\w.$<>]+ \(/i;

function rawMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    return typeof message === "string" ? message : "";
  }
  return "";
}

export function isConnectionError(error: unknown): boolean {
  return NETWORK.test(rawMessage(error));
}

export function userErrorMessage(error: unknown, fallback: string): string {
  const message = rawMessage(error).trim();
  if (!message) return fallback;
  if (NETWORK.test(message)) return CONNECTION_MESSAGE;
  if (TECHNICAL.test(message) || message.length > 240 || !/\s/.test(message)) return fallback;
  return message;
}
