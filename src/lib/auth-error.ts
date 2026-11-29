/**
 * Erros de login do Supabase Auth em português claro (Ana, 29/11).
 * Antes, acesso pausado, limite de tentativas e falta de internet apareciam todos
 * como "Email ou senha incorretos." e a pessoa achava que tinha esquecido a senha.
 * Módulo puro: usado pelas duas telas de login (rise-entry e rise-platform).
 */

export const LOGIN_MESSAGES = {
  invalid: "Email ou senha incorretos.",
  paused: "Seu acesso está pausado no momento. Fale com a equipe RISE.",
  rateLimited: "Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.",
  notConfirmed:
    "Seu acesso ainda não foi ativado. Abra o link do convite no seu email para criar a senha ou fale com a equipe RISE.",
  offline: "Sem conexão com o servidor. Verifique sua internet e tente de novo.",
} as const;

export const RESET_LINK_MESSAGES = {
  failed: "Não foi possível enviar o link agora. Tente de novo em instantes.",
  rateLimited:
    "Um link já foi enviado há pouco. Aguarde alguns minutos e confira seu email (inclusive o spam).",
  offline: LOGIN_MESSAGES.offline,
} as const;

const NETWORK =
  /failed to fetch|networkerror|network request failed|load failed|fetch failed|err_internet|err_network|timed? ?out|aborted/i;

type AuthErrorShape = { code?: unknown; status?: unknown; name?: unknown; message?: unknown };

function parts(error: unknown) {
  const shape = (error && typeof error === "object" ? error : {}) as AuthErrorShape;
  return {
    code: typeof shape.code === "string" ? shape.code : "",
    status: typeof shape.status === "number" ? shape.status : 0,
    name: typeof shape.name === "string" ? shape.name : "",
    message:
      typeof error === "string" ? error : typeof shape.message === "string" ? shape.message : "",
  };
}

/** Falha de rede (sem resposta do servidor), não erro de senha. */
export function isAuthNetworkError(error: unknown) {
  const { name, message } = parts(error);
  return name === "AuthRetryableFetchError" || NETWORK.test(message);
}

function isRateLimited(error: unknown) {
  const { code, status, message } = parts(error);
  return (
    code === "over_request_rate_limit" ||
    code === "over_email_send_rate_limit" ||
    status === 429 ||
    /rate limit|too many requests/i.test(message)
  );
}

/** Mensagem da tela de login para o erro do Supabase (ou da rede). */
export function loginErrorMessage(error: unknown): string {
  if (!error) return LOGIN_MESSAGES.invalid;
  const { code, message } = parts(error);
  if (code === "user_banned" || /user is banned/i.test(message)) return LOGIN_MESSAGES.paused;
  if (isRateLimited(error)) return LOGIN_MESSAGES.rateLimited;
  if (code === "email_not_confirmed" || /email not confirmed/i.test(message))
    return LOGIN_MESSAGES.notConfirmed;
  if (isAuthNetworkError(error)) return LOGIN_MESSAGES.offline;
  return LOGIN_MESSAGES.invalid;
}

/** Mensagem para o "Esqueci minha senha" (pedido do link de nova senha). */
export function resetLinkErrorMessage(error: unknown): string {
  if (isRateLimited(error)) return RESET_LINK_MESSAGES.rateLimited;
  if (isAuthNetworkError(error)) return RESET_LINK_MESSAGES.offline;
  return RESET_LINK_MESSAGES.failed;
}

/**
 * O link do convite (primeiro acesso) também cai em /reset-password. O convite chega
 * com ?invited=1 (rise-backend) e o Supabase marca type=invite no endereço; convites
 * antigos, sem o ?invited=1, são reconhecidos pelo type=invite.
 */
export function isInviteLink(search: string, hash: string) {
  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.replace(/^#/, ""));
  return (
    query.get("invited") === "1" ||
    query.get("type") === "invite" ||
    fragment.get("type") === "invite"
  );
}
