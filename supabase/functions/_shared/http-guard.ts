/**
 * CORS restrito às origens da RISE (F10) e mensagens de erro públicas sem detalhes
 * internos do banco. Requisições sem Origin (cron, servidores) não usam CORS.
 */
const ALLOWED_ORIGINS: RegExp[] = [
  /^https:\/\/([a-z0-9-]+\.)*mentoriarisenow\.com\.br$/i,
  /^https:\/\/plataforma-rise-now\.lovable\.app$/i,
  // Pré-visualização do projeto no Lovable (id do projeto fixo).
  // Inclui "live--<id>-thr_<thread>" (sufixo com "_").
  /^https:\/\/[a-z0-9-]*8338b475-316e-4d97-83aa-16de6334c11e[a-z0-9_-]*\.lovable(project)?\.(app|com)$/i,
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i,
];

export function originAllowed(origin: string | null | undefined): boolean {
  if (!origin) return false;
  return ALLOWED_ORIGINS.some((pattern) => pattern.test(origin));
}

/** Ajusta o cabeçalho CORS da resposta para a origem que fez o pedido. */
export function withAllowedOrigin(response: Response, origin: string | null): Response {
  const headers = new Headers(response.headers);
  if (originAllowed(origin)) headers.set("Access-Control-Allow-Origin", origin!);
  else headers.delete("Access-Control-Allow-Origin");
  headers.set("Vary", "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const INTERNAL =
  /duplicate key|violates|constraint|relation "|column "|syntax error|invalid input syntax|PGRST\d+|JWT|permission denied for|row-level security|null value in column|could not|timeout|ECONN|fetch failed|TypeError|ReferenceError|Cannot read propert|undefined|is not a function/i;

/**
 * As mensagens escritas pela própria RISE ("Você não tem permissão…") seguem para a
 * tela. Detalhes internos (banco, rede, código) ficam só no log do servidor.
 */
export function publicErrorMessage(message: string): string {
  if (!message || INTERNAL.test(message))
    return "Não foi possível concluir agora. Tente novamente em instantes.";
  return message;
}
