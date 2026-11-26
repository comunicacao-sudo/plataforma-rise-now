import { RefreshCw, WifiOff } from "lucide-react";

import { isConnectionError, userErrorMessage } from "@/lib/user-error";

/**
 * Estado único para "não foi possível carregar". Nunca deixe uma falha de rede
 * parecer lista vazia ("Nenhum encontro agendado"): a pessoa pode achar que não
 * tem compromisso e faltar.
 */
export function LoadError({
  error,
  what,
  onRetry,
  retrying = false,
  compact = false,
}: {
  error: unknown;
  /** O que não carregou, no plural ou singular natural: "seus encontros". */
  what: string;
  onRetry: () => void;
  retrying?: boolean;
  compact?: boolean;
}) {
  const fallback = `Não foi possível carregar ${what} agora.`;
  const message = isConnectionError(error)
    ? `Não foi possível carregar ${what}: parece que a internet caiu. Confira a conexão e tente novamente.`
    : userErrorMessage(error, fallback);
  return (
    <div className={`load-error${compact ? " load-error--compact" : ""}`} role="alert">
      <WifiOff size={compact ? 18 : 24} aria-hidden="true" />
      <p>{message}</p>
      <button type="button" onClick={onRetry} disabled={retrying}>
        <RefreshCw size={16} aria-hidden="true" />
        {retrying ? "Tentando…" : "Tentar novamente"}
      </button>
    </div>
  );
}
