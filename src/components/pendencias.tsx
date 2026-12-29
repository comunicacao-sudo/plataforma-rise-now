import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { userErrorMessage } from "@/lib/user-error";
import {
  completeMenteeTask,
  createMenteeTask,
  dismissPending,
  restorePending,
  type DismissedItem,
  removeMenteeTask,
  type MenteeTask,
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
  if (item.atrasoDias <= 0) return item.prazo ? "no prazo" : item.desde ? "agora" : "sem data";
  return item.atrasoDias === 1 ? "há 1 dia" : `há ${item.atrasoDias} dias`;
}

export function PendingList({
  itens,
  showOwner = false,
  onOpen,
  actionFor,
}: {
  itens: PendingItem[];
  showOwner?: boolean;
  onOpen?: (item: PendingItem) => void;
  /** Botão próprio do item (ex.: "Marcar como feita"); o item com botão não abre ao tocar. */
  actionFor?: (item: PendingItem) => ReactNode;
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
        const action = actionFor?.(item) ?? null;
        return (
          <li key={item.key}>
            {action ? (
              <div className="pending-list__row pending-list__row--action">
                {body}
                {action}
              </div>
            ) : onOpen ? (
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

const SHARED_KINDS: PendingKind[] = ["questionario", "aula", "etapa"];

/**
 * "Não cobrar" (Ana, 29/12): dispensa só para esta participante ou, para aula, questionário e
 * etapa, para todas. A pendência some das listas e da cobrança; dá para voltar a cobrar na ficha.
 */
function DismissControl({ item, nome }: { item: PendingItem; nome: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const dismiss = useMutation({
    mutationFn: (paraTodas: boolean) =>
      dismissPending({ data: { enrollmentId: item.enrollmentId, key: item.key, paraTodas } }),
    onSuccess: () => {
      setOpen(false);
      void qc.invalidateQueries({ queryKey: ["pendencias"] });
    },
  });
  if (!open)
    return (
      <button type="button" className="pending-dismiss" onClick={() => setOpen(true)}>
        Não cobrar
      </button>
    );
  return (
    <span className="pending-dismiss__choices" role="group" aria-label="Não cobrar esta pendência">
      <button
        type="button"
        className="button button--glass"
        disabled={dismiss.isPending}
        onClick={() => dismiss.mutate(false)}
      >
        Só de {nome.split(" ")[0]}
      </button>
      {SHARED_KINDS.includes(item.tipo) ? (
        <button
          type="button"
          className="button button--glass"
          disabled={dismiss.isPending}
          onClick={() => dismiss.mutate(true)}
        >
          De todas
        </button>
      ) : null}
      <button type="button" className="pending-dismiss" onClick={() => setOpen(false)}>
        Cancelar
      </button>
      {dismiss.isError ? (
        <small className="form-error" role="alert">
          {userErrorMessage(dismiss.error, "Não foi possível dispensar agora.")}
        </small>
      ) : null}
    </span>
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
            <PendingList
              itens={row.itens.slice(0, 4)}
              showOwner
              actionFor={(item) => <DismissControl item={item} nome={row.nome} />}
            />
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

const brDate = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(2, 4)}`;

/** Ficha → "Tarefas combinadas": a equipe cria, dá baixa e remove (etapa 5). */
function MenteeTasks({ enrollmentId, tarefas }: { enrollmentId: string; tarefas: MenteeTask[] }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [responsible, setResponsible] = useState<"mentorada" | "equipe">("mentorada");
  const [error, setError] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["pendencias"] });
  const create = useMutation({
    mutationFn: () =>
      createMenteeTask({
        data: { enrollmentId, title: title.trim(), dueDate: dueDate || null, responsible },
      }),
    onSuccess: () => {
      setTitle("");
      setDueDate("");
      setError(null);
      void refresh();
    },
    onError: (e) => setError(userErrorMessage(e, "Não foi possível salvar agora. Tente de novo.")),
  });
  const complete = useMutation({
    mutationFn: (taskId: string) => completeMenteeTask({ data: { taskId } }),
    onSuccess: () => void refresh(),
    onError: (e) => setError(userErrorMessage(e, "Não foi possível salvar agora. Tente de novo.")),
  });
  const remove = useMutation({
    mutationFn: (taskId: string) => removeMenteeTask({ data: { taskId } }),
    onSuccess: () => void refresh(),
    onError: (e) => setError(userErrorMessage(e, "Não foi possível salvar agora. Tente de novo.")),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (title.trim()) create.mutate();
  }
  const open = tarefas.filter((t) => !t.feitaEm);
  const done = tarefas.filter((t) => t.feitaEm);
  return (
    <section className="mentee-tasks" aria-labelledby="followup-tasks">
      <h3 id="followup-tasks">Tarefas combinadas</h3>
      <form className="mentee-tasks__form" onSubmit={submit}>
        <input
          type="text"
          value={title}
          maxLength={200}
          placeholder="O que ficou combinado no 1:1"
          aria-label="Tarefa"
          onChange={(event) => setTitle(event.target.value)}
        />
        <input
          type="date"
          value={dueDate}
          aria-label="Prazo"
          onChange={(event) => setDueDate(event.target.value)}
        />
        <select
          value={responsible}
          aria-label="Quem faz"
          onChange={(event) => setResponsible(event.target.value as "mentorada" | "equipe")}
        >
          <option value="mentorada">A participante faz</option>
          <option value="equipe">A equipe faz</option>
        </select>
        <button
          type="submit"
          className="button button--primary"
          disabled={!title.trim() || create.isPending}
        >
          {create.isPending ? "Salvando…" : "Adicionar"}
        </button>
      </form>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {open.length ? (
        <ul className="mentee-tasks__list">
          {open.map((t) => (
            <li key={t.id}>
              <span>
                {t.titulo}
                <small>
                  {t.responsavel === "equipe" ? "equipe" : "participante"}
                  {t.prazo ? ` · prazo ${brDate(t.prazo)}` : ""}
                </small>
              </span>
              <button
                type="button"
                className="button button--glass"
                disabled={complete.isPending}
                onClick={() => complete.mutate(t.id)}
              >
                Feita
              </button>
              <button
                type="button"
                className="mentee-tasks__remove"
                disabled={remove.isPending}
                onClick={() => remove.mutate(t.id)}
                aria-label={`Remover a tarefa ${t.titulo}`}
              >
                Remover
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="ops-empty">Nenhuma tarefa em aberto.</p>
      )}
      {done.length ? (
        <details className="mentee-tasks__done">
          <summary>
            {done.length === 1 ? "1 tarefa feita" : `${done.length} tarefas feitas`}
          </summary>
          <ul className="mentee-tasks__list">
            {done.map((t) => (
              <li key={t.id}>
                <span>
                  {t.titulo}
                  <small>feita em {t.feitaEm ? brDate(t.feitaEm.slice(0, 10)) : ""}</small>
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

/** Ficha → "Dispensadas": o que a equipe decidiu não cobrar, com "Voltar a cobrar". */
function DismissedList({ itens }: { itens: DismissedItem[] }) {
  const qc = useQueryClient();
  const restore = useMutation({
    mutationFn: (dismissalId: string) => restorePending({ data: { dismissalId } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["pendencias"] }),
  });
  if (!itens.length) return null;
  return (
    <details className="pending-dismissed">
      <summary>
        {itens.length === 1 ? "1 pendência dispensada" : `${itens.length} pendências dispensadas`}
      </summary>
      <PendingList
        itens={itens}
        actionFor={(item) => {
          const d = item as DismissedItem;
          return (
            <span className="pending-dismissed__actions">
              {d.paraTodas ? <small>para todas</small> : null}
              <button
                type="button"
                className="pending-dismiss"
                disabled={restore.isPending}
                onClick={() => restore.mutate(d.dispensaId)}
              >
                Voltar a cobrar{d.paraTodas ? " (de todas)" : ""}
              </button>
            </span>
          );
        }}
      />
    </details>
  );
}

/** Perfil da participante → "Pendências e histórico". */
export function MenteeFollowup({
  enrollmentId,
  nome = "",
}: {
  enrollmentId: string;
  nome?: string;
}) {
  const query = useQuery({
    queryKey: ["pendencias", "ficha", enrollmentId],
    queryFn: () => getMenteeFollowup({ data: { enrollmentId } }),
  });
  if (query.isPending) return <p className="ops-empty">Carregando…</p>;
  if (query.isError)
    return <p className="ops-empty">Não foi possível carregar as pendências e o histórico.</p>;
  const { itens, historico, tarefas, dispensadas } = query.data;
  return (
    <div className="mentee-followup">
      <MenteeTasks enrollmentId={enrollmentId} tarefas={tarefas ?? []} />
      <section aria-labelledby="followup-pending">
        <h3 id="followup-pending">Pendente</h3>
        {itens.length ? (
          <PendingList
            itens={itens}
            showOwner
            actionFor={(item) => <DismissControl item={item} nome={nome} />}
          />
        ) : (
          <p className="ops-empty">Nada pendente. Tudo em dia.</p>
        )}
        <DismissedList itens={dispensadas ?? []} />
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
  const qc = useQueryClient();
  const complete = useMutation({
    mutationFn: (taskId: string) => completeMenteeTask({ data: { taskId } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["pendencias"] }),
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
      <PendingList
        itens={itens}
        onOpen={open}
        actionFor={(item) =>
          item.tipo === "tarefa" ? (
            <button
              type="button"
              className="button button--glass"
              disabled={complete.isPending}
              onClick={() => complete.mutate(item.key.slice("tarefa:".length))}
            >
              Marcar como feita
            </button>
          ) : null
        }
      />
      {complete.isError ? (
        <p className="form-error" role="alert">
          {userErrorMessage(complete.error, "Não foi possível marcar agora. Tente de novo.")}
        </p>
      ) : null}
    </section>
  );
}
