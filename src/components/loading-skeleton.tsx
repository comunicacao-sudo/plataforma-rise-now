/**
 * Auditoria 3 (F9): em vez de "Carregando…" numa tela vazia, blocos no formato do
 * conteúdo que vai aparecer. O texto continua disponível para leitores de tela.
 */
export function LoadingSkeleton({
  variant,
  label,
  count = 4,
}: {
  variant: "page" | "cards";
  label: string;
  count?: number;
}) {
  return (
    <div className={`rise-skeleton rise-skeleton--${variant}`} role="status" aria-live="polite">
      <span className="rise-skeleton__sr">{label}</span>
      {variant === "page" ? (
        <div className="rise-skeleton__hero" aria-hidden="true">
          <i className="rise-skeleton__line rise-skeleton__line--eyebrow" />
          <i className="rise-skeleton__line rise-skeleton__line--title" />
          <i className="rise-skeleton__line rise-skeleton__line--title-short" />
          <i className="rise-skeleton__line rise-skeleton__line--button" />
        </div>
      ) : null}
      <div className="rise-skeleton__grid" aria-hidden="true">
        {Array.from({ length: count }, (_, index) => (
          <div className="rise-skeleton__card" key={index}>
            <i className="rise-skeleton__line rise-skeleton__line--eyebrow" />
            <i className="rise-skeleton__line" />
            <i className="rise-skeleton__line rise-skeleton__line--short" />
          </div>
        ))}
      </div>
    </div>
  );
}
