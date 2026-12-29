import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import {
  getMenteeFollowup,
  getMyPendencias,
  listPendencias,
  type HistoryEvent,
  type PendingItem,
  type PendingKind,
} from "@/lib/pendencias.functions";

/**
 * Pendências e histórico (plano 2026-12-29-pendencias-rastreio-disparo-rise, etapa 3).
 * A mesma lista (`PendingList`) aparece para a equipe e para a mentorada (design único).
 */

const KIND_LABEL: Record<PendingKind, string> = {
  agenda: "1:1",
  tarefa: "Tarefa",
  questionario: "Questionário",
  etapa: "Etapa",
  aula: "Aula",
  rise90: "RISE 90",
};

const CHANNEL_LABEL: Record<HistoryEvent["canal"], string> = {
  plataforma: "pela plataforma",
  equipe: "pela equipe",
  whatsapp: "pelo WhatsApp",
};

function lateLabel(item: PendingItem) {
  if (item.atrasoDias <= 0) return item.prazo ? "no prazo" : "agora";
  return item.atrasoDias === 1 ? "há 1 dia" : `há ${item.atrasoDias} dias`;
}

export function PendingList({
  itens,
  showOwner = false,
  onOpen,
}: {
  itens: PendingItem[];
  showOwner?: boolean;
  onOpen?: (item: PendingItem) => void;
}) {
  return (
    <ul className="pending-list">
      {itens.map((item) => {
        const body = (
          <>
            <span className={`pending-chip pending-chip--${item.tipo}`}>
              {KIND_LABEL[item.tipo]}
            </span>
            <span className="pending-list__text">
              {item.texto}
              {showOwner && item.responsavel === "equipe" ? (
                <em className="pending-list__owner"> · com a equipe</em>
              ) : null}
            </span>
            <small className="pending-list__late">{lateLabel(item)}</small>
          </>
        );
        return (
          <li key={item.key}>
            {onOpen ? (
              <button type="button" className="pending-list__row" onClick={() => onOpen(item)}>
                {body}
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            ) : (
              <div className="pending-list__row">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const FILTERS: Array<{ id: "todas" | PendingKind; label: string }> = [
  { id: "todas", label: "Todas" },
  { id: "agenda", label: "1:1" },
  { id: "questionario", label: "Questionários" },
  { id: "etapa", label: "Etapas" },
  { id: "aula", label: "Aulas" },
  { id: "rise90", label: "RISE 90" },
  { id: "tarefa", label: "Tarefas" },
];

/** Painel da equipe → "Para resolver": cada mentorada com o que está pendente. */
export function StaffPendingQueue({
  onOpenMentee,
}: {
  onOpenMentee: (enrollmentId: string) => void;
}) {
  const [filter, setFilter] = useState<"todas" | PendingKind>("todas");
  const [onlyMentee, setOnlyMentee] = useState(false);
  const query = useQuery({
    queryKey: ["pendencias", "equipe"],
    queryFn: () => listPendencias(),
    staleTime: 60_000,
  });
  const rows = useMemo(
    () =>
      (query.data?.mentoradas ?? [])
        .map((row) => ({
          ...row,
          itens: row.itens.filter(
            (item) =>
              (filter === "todas" || item.tipo === filter) &&
              (!onlyMentee || item.responsavel === "mentorada"),
          ),
        }))
        .filter((row) => row.itens.length),
    [query.data, filter, onlyMentee],
  );
  if (query.isError)
    return (
      <section className="page-width ops-section pending-queue">
        <p className="ops-empty">Não foi possível carregar as pendências agora.</p>
      </section>
    );
  return (
    <section className="page-width ops-section pending-queue" aria-labelledby="pending-queue-title">
      <div className="section-heading">
        <div>
          <h2 id="pending-queue-title">Para resolver</h2>
          <p>O que cada participante ainda tem pendente na jornada.</p>
        </div>
      </div>
      <div className="pending-filters" role="group" aria-label="Filtrar pendências">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            className={filter === f.id ? "is-active" : ""}
            aria-pressed={filter === f.id}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
          </button>
        ))}
        <label className="pending-filters__toggle">
          <input
            type="checkbox"
            checked={onlyMentee}
            onChange={(event) => setOnlyMentee(event.target.checked)}
          />
          Só o que cabe à participante
        </label>
      </div>
      {query.isPending ? <p className="ops-empty">Carregando pendências…</p> : null}
      {!query.isPending && !rows.length ? (
        <p className="ops-empty">Nada pendente neste filtro. 🎉</p>
      ) : null}
      <div className="pending-queue__list">
        {rows.map((row) => (
          <article key={row.enrollmentId} className="pending-queue__mentee">
            <button
              type="button"
              className="pending-queue__head"
              onClick={() => onOpenMentee(row.enrollmentId)}
              aria-label={`Abrir pendências e histórico de ${row.nome}`}
            >
              <strong>{row.nome}</strong>
              <span>
                {row.itens.length === 1 ? "1 pendência" : `${row.itens.length} pendências`}
              </span>
              <ChevronRight size={16} aria-hidden="true" />
            </button>
            <PendingList itens={row.itens.slice(0, 4)} showOwner />
            {row.itens.length > 4 ? (
              <small className="pending-queue__more">
                e mais {row.itens.length - 4} na ficha da participante
              </small>
            ) : null}
          </article>
        ))}
      </div>
    </section>
  );
}

function when(iso: string) {
  return new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Sao_Paulo",
  });
}

/** Perfil da participante → "Pendências e histórico". */
export function MenteeFollowup({ enrollmentId }: { enrollmentId: string }) {
  const query = useQuery({
    queryKey: ["pendencias", "ficha", enrollmentId],
    queryFn: () => getMenteeFollowup({ data: { enrollmentId } }),
  });
  if (query.isPending) return <p className="ops-empty">Carregando…</p>;
  if (query.isError)
    return <p className="ops-empty">Não foi possível carregar as pendências e o histórico.</p>;
  const { itens, historico } = query.data;
  return (
    <div className="mentee-followup">
      <section aria-labelledby="followup-pending">
        <h3 id="followup-pending">Pendente</h3>
        {itens.length ? (
          <PendingList itens={itens} showOwner />
        ) : (
          <p className="ops-empty">Nada pendente. Tudo em dia.</p>
        )}
      </section>
      <section aria-labelledby="followup-history">
        <h3 id="followup-history">Feito e histórico</h3>
        {historico.length ? (
          <ol className="followup-timeline">
            {historico.map((event, index) => (
              <li key={`${event.quando}-${index}`}>
                <time dateTime={event.quando}>{when(event.quando)}</time>
                <span>{event.texto}</span>
                <small>{CHANNEL_LABEL[event.canal]}</small>
              </li>
            ))}
          </ol>
        ) : (
          <p className="ops-empty">Ainda não há atividade registrada.</p>
        )}
      </section>
    </div>
  );
}

/** Início da mentorada → "Minhas pendências". Sem pendência, não aparece. */
export function MyPendencias({
  onAgenda,
  onJourney,
  onRise90,
}: {
  onAgenda: () => void;
  onJourney: () => void;
  onRise90: () => void;
}) {
  const query = useQuery({
    queryKey: ["pendencias", "minhas"],
    queryFn: () => getMyPendencias(),
    staleTime: 60_000,
  });
  const itens = query.data?.itens ?? [];
  if (!itens.length) return null;
  const open = (item: PendingItem) => {
    if (item.tipo === "agenda") onAgenda();
    else if (item.tipo === "rise90") onRise90();
    else onJourney();
  };
  return (
    <section className="page-width ops-section pending-queue" aria-labelledby="my-pending-title">
      <div className="section-heading">
        <div>
          <h2 id="my-pending-title">Minhas pendências</h2>
          <p>O que ainda falta na sua jornada. Toque para resolver.</p>
        </div>
      </div>
      <PendingList itens={itens} onOpen={open} />
    </section>
  );
}
