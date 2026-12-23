import { calendarPeriodTitle } from "@/lib/calendar-title";
import { getMentorContentOverview } from "@/lib/content.functions";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { confirmProtectedOperation } from "@/lib/protected-dialog";
import {
  CalendarCheck2,
  CalendarPlus,
  CalendarX2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Pause,
  Pencil,
  Play,
  Plus,
  Trash2,
  UserRoundPlus,
  UsersRound,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";

import type { RiseDirectory } from "@/lib/admin.functions";
import {
  bookOneToOne,
  cancelOneToOne,
  addBookingBlock,
  createBookingOffering,
  extendBookingValidity,
  getAvailableBookingSlots,
  getCalendarOverview,
  listBookableMentees,
  listBookingBlocks,
  listBookingOfferings,
  listMyBookings,
  removeBookingBlock,
  saveBookingAvailability,
  type BookingEmptyReason,
  type BookingOffering,
  type CalendarEvent,
  updateBookingOffering,
} from "@/lib/google.functions";
import { userErrorMessage } from "@/lib/user-error";
import { emptyReasonText, extendedUntil, ruleValidity } from "@/lib/booking-validity";

type CalendarMode = "month" | "week" | "day";

const dayNames = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const fullDayNames = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const pad = (value: number) => String(value).padStart(2, "0");
const dayKey = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const atStart = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const addDays = (date: Date, amount: number) => {
  const next = new Date(date);
  next.setDate(next.getDate() + amount);
  return next;
};
const startWeek = (date: Date) => addDays(atStart(date), -date.getDay());

function rangeFor(mode: CalendarMode, cursor: Date) {
  if (mode === "day") return { start: atStart(cursor), end: addDays(atStart(cursor), 1) };
  if (mode === "week") {
    const start = startWeek(cursor);
    return { start, end: addDays(start, 7) };
  }
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const start = startWeek(first);
  return { start, end: addDays(start, 42) };
}

function calendarTitle(mode: CalendarMode, cursor: Date) {
  if (mode === "week") {
    const start = startWeek(cursor);
    return calendarPeriodTitle("week", start, addDays(start, 6));
  }
  return calendarPeriodTitle(mode === "day" ? "day" : "month", cursor);
}

function moveCursor(mode: CalendarMode, cursor: Date, direction: number) {
  const next = new Date(cursor);
  if (mode === "month") next.setMonth(next.getMonth() + direction);
  else next.setDate(next.getDate() + direction * (mode === "week" ? 7 : 1));
  return next;
}

function EventPill({ event }: { event: CalendarEvent }) {
  const content = (
    <>
      <time>
        {new Date(event.startsAt).toLocaleTimeString("pt-BR", {
          hour: "2-digit",
          minute: "2-digit",
        })}
      </time>
      <span>{event.title}</span>
    </>
  );
  return event.joinUrl ? (
    <a
      className={`rise-calendar-event is-${event.kind}`}
      href={event.joinUrl}
      target="_blank"
      rel="noreferrer"
    >
      {content}
    </a>
  ) : (
    <div className={`rise-calendar-event is-${event.kind}`}>{content}</div>
  );
}

export function RiseCalendar({ compact = false }: { compact?: boolean }) {
  const load = useServerFn(getCalendarOverview);
  const [mode, setMode] = useState<CalendarMode>(() =>
    compact || (typeof window !== "undefined" && window.matchMedia("(max-width: 600px)").matches)
      ? "week"
      : "month",
  );
  const [cursor, setCursor] = useState(new Date());
  const range = useMemo(() => rangeFor(mode, cursor), [mode, cursor]);
  const query = useQuery({
    queryKey: ["calendar-overview", mode, range.start.toISOString(), range.end.toISOString()],
    queryFn: () =>
      load({ data: { startsAt: range.start.toISOString(), endsAt: range.end.toISOString() } }),
  });
  const events = query.data?.events ?? [];
  const days = useMemo(() => {
    const count = mode === "month" ? 42 : mode === "week" ? 7 : 1;
    return Array.from({ length: count }, (_, index) => addDays(range.start, index));
  }, [mode, range.start]);

  return (
    <section className="rise-calendar" aria-label="Calendário RISE e Google Agenda">
      <header className="rise-calendar__toolbar">
        <div className="rise-calendar__nav">
          <button
            type="button"
            onClick={() => setCursor(moveCursor(mode, cursor, -1))}
            aria-label="Período anterior"
          >
            <ChevronLeft size={18} />
          </button>
          <button type="button" onClick={() => setCursor(new Date())}>
            Hoje
          </button>
          <button
            type="button"
            onClick={() => setCursor(moveCursor(mode, cursor, 1))}
            aria-label="Próximo período"
          >
            <ChevronRight size={18} />
          </button>
          <h2>{calendarTitle(mode, cursor)}</h2>
        </div>
        <div className="rise-calendar__modes" aria-label="Modo do calendário">
          {(["month", "week", "day"] as const).map((item) => (
            <button
              key={item}
              type="button"
              className={mode === item ? "is-active" : ""}
              onClick={() => setMode(item)}
            >
              {item === "month" ? "Mês" : item === "week" ? "Semana" : "Dia"}
            </button>
          ))}
        </div>
      </header>
      {/* Mentorada (compact): o convite opcional do Google já aparece acima, uma vez só. */}
      {!compact && !query.data?.googleConnected ? (
        <p className="rise-calendar__notice">
          {query.data?.reconnectRequired
            ? "Reconecte o Google Agenda para carregar seus compromissos e proteger os horários ocupados."
            : "Conecte o Google Agenda para visualizar também os compromissos da sua agenda pessoal."}
        </p>
      ) : null}
      {query.isLoading ? <p className="ops-muted">Carregando calendário…</p> : null}
      {query.error ? <p className="form-message">Não foi possível carregar o calendário.</p> : null}
      <div className={`rise-calendar__grid is-${mode}`}>
        {days.map((date) => {
          const key = dayKey(date);
          const dayEvents = events.filter((event) => dayKey(new Date(event.startsAt)) === key);
          const outside = mode === "month" && date.getMonth() !== cursor.getMonth();
          const today = key === dayKey(new Date());
          return (
            <article
              key={key}
              className={`${outside ? "is-outside" : ""} ${today ? "is-today" : ""}`}
            >
              <header>
                {mode !== "month" ? <span>{dayNames[date.getDay()]}</span> : null}
                <strong>{date.getDate()}</strong>
              </header>
              <div className="rise-calendar__events">
                {dayEvents.map((event) => (
                  <EventPill event={event} key={event.id} />
                ))}
                {!dayEvents.length && mode !== "month" ? <small>Livre</small> : null}
              </div>
            </article>
          );
        })}
      </div>
      <footer className="rise-calendar__legend">
        <span>
          <i className="is-collective" /> RISE coletivo
        </span>
        <span>
          <i className="is-individual" /> RISE 1:1
        </span>
        <span>
          <i className="is-google" /> Google Agenda
        </span>
      </footer>
    </section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="ops-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function initialOfferingForm(offering: BookingOffering | null, today: string) {
  if (!offering)
    return {
      journeyStepKey: "",
      title: "Encontro individual 1:1",
      description: "",
      mentorId: "",
      durationMinutes: 60,
      bufferMinutes: 15,
      bookingNoticeHours: 24,
      cancellationNoticeHours: 24,
      weekdays: [1] as number[],
      startTime: "09:00",
      endTime: "12:00",
      validFrom: today,
      validUntil: "",
      cohortIds: [] as string[],
    };
  const rules = offering.rules;
  const ends = rules.map((rule) => rule.validUntil);
  return {
    journeyStepKey: offering.journeyStepKey ?? "",
    title: offering.title,
    description: offering.description ?? "",
    mentorId: offering.mentorId,
    durationMinutes: offering.durationMinutes,
    bufferMinutes: offering.bufferMinutes,
    bookingNoticeHours: offering.bookingNoticeHours ?? 24,
    cancellationNoticeHours: offering.cancellationNoticeHours,
    weekdays: [...new Set(rules.map((rule) => rule.weekday))].sort(),
    startTime: rules[0]?.startTime.slice(0, 5) ?? "09:00",
    endTime: rules[0]?.endTime.slice(0, 5) ?? "12:00",
    validFrom: rules.map((rule) => rule.validFrom).sort()[0] ?? today,
    validUntil: ends.some((end) => !end) ? "" : ((ends as string[]).sort().at(-1) ?? ""),
    cohortIds: offering.cohortIds,
  };
}

function OfferingModal({
  directory,
  offering = null,
  onClose,
}: {
  directory: RiseDirectory | undefined;
  /** Quando vem preenchido, o formulário edita essa disponibilidade. */
  offering?: BookingOffering | null;
  onClose: (saved: boolean) => void;
}) {
  const create = useServerFn(createBookingOffering);
  const update = useServerFn(saveBookingAvailability);
  const editing = !!offering;
  const mixedTimes =
    editing && new Set(offering.rules.map((rule) => `${rule.startTime}-${rule.endTime}`)).size > 1;
  const loadJourney = useServerFn(getMentorContentOverview);
  const stages = useQuery({
    queryKey: ["stage-contents", "overview"],
    queryFn: () => loadJourney(),
  });
  const today = dayKey(new Date());
  const [form, setForm] = useState(() => initialOfferingForm(offering, today));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((old) => ({ ...old, [key]: value }));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!form.title.trim() || !form.mentorId || !form.weekdays.length)
      return setMessage("Informe nome, mentora e pelo menos um dia.");
    if (form.endTime <= form.startTime)
      return setMessage("O término precisa ser depois do início.");
    if (form.validUntil && form.validUntil < form.validFrom)
      return setMessage("A validade precisa terminar depois do início.");
    setBusy(true);
    setMessage("");
    try {
      await (editing ? update : create)({
        data: {
          ...form,
          id: offering?.id,
          rules: form.weekdays.map((weekday) => ({
            weekday,
            startTime: form.startTime,
            endTime: form.endTime,
            validFrom: form.validFrom,
            validUntil: form.validUntil || null,
          })),
        },
      });
      onClose(true);
    } catch (error) {
      setMessage(userErrorMessage(error, "Não foi possível salvar a disponibilidade."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => event.target === event.currentTarget && onClose(false)}
    >
      <section
        className="content-modal ops-modal"
        role="dialog"
        aria-modal="true"
        aria-label={editing ? "Editar disponibilidade" : "Disponibilizar encontro individual"}
      >
        <button
          className="modal-close"
          type="button"
          onClick={() => onClose(false)}
          aria-label="Fechar"
        >
          <X size={21} />
        </button>
        <form className="content-modal__body ops-form" onSubmit={(event) => void submit(event)}>
          <span className="eyebrow eyebrow--gold">Agenda 1:1</span>
          <h2>{editing ? "Editar disponibilidade" : "Disponibilizar encontro"}</h2>
          <p className="ops-muted">
            Quem participa verá o nome do encontro e escolherá somente um horário livre.
          </p>
          {mixedTimes ? (
            <p className="form-message">
              Hoje os dias têm horários diferentes. Ao salvar, todos os dias marcados passam a usar
              o horário abaixo.
            </p>
          ) : null}
          <Field label="Etapa da jornada (opcional)">
            <select
              value={form.journeyStepKey}
              onChange={(e) => set("journeyStepKey", e.target.value)}
            >
              <option value="">Automática: próxima etapa de 1:1 de quem agendar</option>
              {(stages.data?.pillars ?? []).map((p) => (
                <optgroup label={p.name} key={p.id}>
                  {p.steps
                    .filter((s) => s.format === "individual_1_1")
                    .map((s) => (
                      <option key={s.stableKey} value={s.stableKey}>
                        {s.title}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </Field>
          <p className="ops-muted">
            Quando a reserva for feita, a data aparece na jornada de quem reservou. Depois do
            encontro, a etapa é concluída sozinha (se a pessoa faltar, desfaça em Gestão da
            jornada).
          </p>
          <Field label="Nome do encontro">
            <input value={form.title} onChange={(event) => set("title", event.target.value)} />
          </Field>
          <Field label="Mentora responsável">
            <select
              value={form.mentorId}
              disabled={editing}
              onChange={(event) => set("mentorId", event.target.value)}
            >
              <option value="">Escolher…</option>
              {directory?.staff.map((mentor) => (
                <option value={mentor.id} key={mentor.id}>
                  {mentor.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="O que será abordado">
            <textarea
              rows={3}
              value={form.description}
              onChange={(event) => set("description", event.target.value)}
            />
          </Field>
          <div className="ops-grid2">
            <Field label="Duração (min)">
              <input
                type="number"
                min={15}
                max={240}
                step={15}
                value={form.durationMinutes}
                onChange={(event) => set("durationMinutes", Number(event.target.value))}
              />
            </Field>
            <Field label="Intervalo após encontro (min)">
              <input
                type="number"
                min={0}
                max={120}
                step={5}
                value={form.bufferMinutes}
                onChange={(event) => set("bufferMinutes", Number(event.target.value))}
              />
            </Field>
          </div>
          <Field label="Dias da semana">
            <div className="ops-pills">
              {dayNames.map((label, weekday) => (
                <button
                  type="button"
                  className={form.weekdays.includes(weekday) ? "is-active" : ""}
                  key={label}
                  onClick={() =>
                    set(
                      "weekdays",
                      form.weekdays.includes(weekday)
                        ? form.weekdays.filter((item) => item !== weekday)
                        : [...form.weekdays, weekday],
                    )
                  }
                >
                  {label}
                </button>
              ))}
            </div>
          </Field>
          <div className="ops-grid2">
            <Field label="Das">
              <input
                type="time"
                value={form.startTime}
                onChange={(event) => set("startTime", event.target.value)}
              />
            </Field>
            <Field label="Até">
              <input
                type="time"
                value={form.endTime}
                onChange={(event) => set("endTime", event.target.value)}
              />
            </Field>
          </div>
          <div className="ops-grid2">
            <Field label="Válido a partir de">
              <input
                type="date"
                value={form.validFrom}
                onChange={(event) => set("validFrom", event.target.value)}
              />
            </Field>
            <Field label="Até (opcional)">
              <input
                type="date"
                value={form.validUntil}
                onChange={(event) => set("validUntil", event.target.value)}
              />
            </Field>
          </div>
          <Field label="Turmas convidadas (vazio = todas)">
            <div className="ops-checks">
              {directory?.cohorts.map((cohort) => (
                <label key={cohort.id}>
                  <input
                    type="checkbox"
                    checked={form.cohortIds.includes(cohort.id)}
                    onChange={(event) =>
                      set(
                        "cohortIds",
                        event.target.checked
                          ? [...form.cohortIds, cohort.id]
                          : form.cohortIds.filter((id) => id !== cohort.id),
                      )
                    }
                  />
                  {cohort.name}
                </label>
              ))}
            </div>
          </Field>
          <div className="ops-grid2">
            <Field label="Antecedência mínima (h)">
              <input
                type="number"
                min={0}
                value={form.bookingNoticeHours}
                onChange={(event) => set("bookingNoticeHours", Number(event.target.value))}
              />
            </Field>
            <Field label="Prazo para cancelar (h)">
              <input
                type="number"
                min={0}
                value={form.cancellationNoticeHours}
                onChange={(event) => set("cancellationNoticeHours", Number(event.target.value))}
              />
            </Field>
          </div>
          {message ? <p className="form-message">{message}</p> : null}
          <div className="content-modal__actions">
            <button className="button button--primary" disabled={busy} type="submit">
              <CalendarCheck2 size={17} />
              {busy ? "Salvando…" : editing ? "Salvar alterações" : "Disponibilizar horários"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

export function StaffBookingOfferings({ directory }: { directory: RiseDirectory | undefined }) {
  const qc = useQueryClient();
  const load = useServerFn(listBookingOfferings);
  const update = useServerFn(updateBookingOffering);
  const query = useQuery({ queryKey: ["booking-offerings"], queryFn: () => load() });
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<BookingOffering | null>(null);
  const [extending, setExtending] = useState<BookingOffering | null>(null);
  const [blocking, setBlocking] = useState<BookingOffering | null>(null);
  const [busyId, setBusyId] = useState("");
  const [message, setMessage] = useState("");
  const [bookingFor, setBookingFor] = useState<BookingOffering | null>(null);
  const today = dayKey(new Date());
  async function toggle(item: BookingOffering) {
    setBusyId(item.id);
    setMessage("");
    try {
      await update({
        data: { id: item.id, status: item.status === "active" ? "paused" : "active" },
      });
      await qc.invalidateQueries({ queryKey: ["booking-offerings"] });
    } catch (error) {
      setMessage(userErrorMessage(error, "Não foi possível atualizar o encontro."));
    } finally {
      setBusyId("");
    }
  }
  async function archive(item: BookingOffering) {
    const proof = await confirmProtectedOperation({
      scope: { type: "offering", id: item.id, operation: "delete" },
      title: "Excluir disponibilidade?",
      description: `“${item.title}” deixará de aceitar agendamentos e ficará na lixeira. Encontros já realizados continuarão no histórico.`,
    });
    if (!proof) return;
    setBusyId(item.id);
    setMessage("");
    try {
      await update({ data: { id: item.id, status: "archived", proof } });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["booking-offerings"] }),
        qc.invalidateQueries({ queryKey: ["booking-slots", item.id] }),
      ]);
      setMessage("Disponibilidade excluída.");
    } catch (error) {
      setMessage(userErrorMessage(error, "Não foi possível excluir o encontro."));
    } finally {
      setBusyId("");
    }
  }
  return (
    <section className="booking-offerings">
      <div className="section-heading ops-gap">
        <div>
          <h2>Disponibilidades para encontros 1:1</h2>
          <p>
            Crie horários nomeados. Cada participante escolhe o horário, sem escolher a mentora.
          </p>
        </div>
        <button type="button" onClick={() => setOpen(true)}>
          <Plus size={16} /> Disponibilizar 1:1
        </button>
      </div>
      <div className="booking-offerings__grid">
        {(query.data?.offerings ?? []).map((item) => (
          <article
            className={`booking-offering ${item.status !== "active" ? "is-paused" : ""}`}
            key={item.id}
          >
            <div>
              <span className="eyebrow eyebrow--gold">{item.mentorName}</span>
              <h3>{item.title}</h3>
              <p>{item.description || "Encontro individual da jornada RISE."}</p>
            </div>
            <div className="booking-offering__facts">
              <span>
                <Clock3 size={15} /> {item.durationMinutes} min
              </span>
              <span>
                <UsersRound size={15} />{" "}
                {item.cohortIds.length ? `${item.cohortIds.length} turma(s)` : "Todas as turmas"}
              </span>
            </div>
            <div className="booking-offering__days">
              {item.rules.map((rule) => {
                const validity = ruleValidity(rule.validUntil, today);
                return (
                  <span key={rule.id} className={`is-${validity.status}`}>
                    {fullDayNames[rule.weekday]} · {rule.startTime.slice(0, 5)} às{" "}
                    {rule.endTime.slice(0, 5)}
                    {validity.label ? ` · ${validity.label}` : ""}
                    {validity.badge ? (
                      <em className={`booking-validity is-${validity.status}`}>{validity.badge}</em>
                    ) : null}
                  </span>
                );
              })}
            </div>
            <div className="booking-offering__actions">
              {item.status === "active" ? (
                <button
                  className="button button--primary"
                  type="button"
                  disabled={busyId === item.id}
                  onClick={() => setBookingFor(item)}
                >
                  <UserRoundPlus size={15} /> Marcar por uma mentorada
                </button>
              ) : null}
              <button
                className="button button--glass"
                type="button"
                disabled={busyId === item.id}
                onClick={() => void toggle(item)}
              >
                {item.status === "active" ? (
                  <>
                    <Pause size={15} /> Pausar
                  </>
                ) : (
                  <>
                    <Play size={15} /> Reativar
                  </>
                )}
              </button>
              <button
                className="button button--glass"
                type="button"
                disabled={busyId === item.id}
                onClick={() => setEditing(item)}
              >
                <Pencil size={15} /> Editar
              </button>
              <button
                className="button button--glass"
                type="button"
                disabled={busyId === item.id}
                onClick={() => setExtending(item)}
              >
                <CalendarPlus size={15} /> Estender validade
              </button>
              <button
                className="button button--glass"
                type="button"
                disabled={busyId === item.id}
                onClick={() => setBlocking(item)}
              >
                <CalendarX2 size={15} /> Bloquear datas
              </button>
              <button
                className="button booking-offering__delete"
                type="button"
                disabled={busyId === item.id}
                onClick={() => void archive(item)}
              >
                <Trash2 size={15} /> Excluir
              </button>
            </div>
          </article>
        ))}
        {!query.isLoading && !query.data?.offerings.length ? (
          <p className="ops-empty">Nenhuma disponibilidade 1:1 criada.</p>
        ) : null}
      </div>
      {message ? (
        <p className="form-message" role="status">
          {message}
        </p>
      ) : null}
      {bookingFor ? (
        <BookForMentee
          offering={bookingFor}
          onClose={() => setBookingFor(null)}
          onBooked={(name, startsAt) =>
            setMessage(
              `1:1 marcado para ${name} em ${new Date(startsAt).toLocaleString("pt-BR", {
                weekday: "long",
                day: "2-digit",
                month: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
              })}. O convite com o Meet foi enviado por e-mail.`,
            )
          }
        />
      ) : null}
      {open || editing ? (
        <OfferingModal
          directory={directory}
          offering={editing}
          onClose={(saved) => {
            const id = editing?.id;
            setOpen(false);
            setEditing(null);
            if (saved) {
              void qc.invalidateQueries({ queryKey: ["booking-offerings"] });
              if (id) void qc.invalidateQueries({ queryKey: ["booking-slots", id] });
              setMessage(id ? "Disponibilidade atualizada." : "Disponibilidade criada.");
            }
          }}
        />
      ) : null}
      {extending ? (
        <ExtendValidityModal
          offering={extending}
          onClose={(savedUntil) => {
            const id = extending.id;
            setExtending(null);
            if (savedUntil) {
              void qc.invalidateQueries({ queryKey: ["booking-offerings"] });
              void qc.invalidateQueries({ queryKey: ["booking-slots", id] });
              const [y, m, d] = savedUntil.split("-");
              setMessage(`Validade estendida até ${d}/${m}/${y}.`);
            }
          }}
        />
      ) : null}
      {blocking ? (
        <BookingBlocksModal
          offering={blocking}
          onClose={() => {
            void qc.invalidateQueries({ queryKey: ["booking-slots", blocking.id] });
            setBlocking(null);
          }}
        />
      ) : null}
    </section>
  );
}

/** Estender a validade de todos os horários de uma disponibilidade (como no Clube). */
function ExtendValidityModal({
  offering,
  onClose,
}: {
  offering: BookingOffering;
  onClose: (savedUntil: string | null) => void;
}) {
  const extend = useServerFn(extendBookingValidity);
  const today = dayKey(new Date());
  const [until, setUntil] = useState(() => extendedUntil(offering.rules, 30, today));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!until || until < today) return setMessage("Escolha uma data a partir de hoje.");
    setBusy(true);
    setMessage("");
    try {
      await extend({ data: { id: offering.id, validUntil: until } });
      onClose(until);
    } catch (error) {
      setMessage(userErrorMessage(error, "Não foi possível estender a validade."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => event.target === event.currentTarget && onClose(null)}
    >
      <section
        className="content-modal ops-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Estender validade"
      >
        <button
          className="modal-close"
          type="button"
          onClick={() => onClose(null)}
          aria-label="Fechar"
        >
          <X size={21} />
        </button>
        <form className="content-modal__body ops-form" onSubmit={(event) => void submit(event)}>
          <span className="eyebrow eyebrow--gold">Agenda 1:1</span>
          <h2>Estender validade</h2>
          <p className="ops-muted">
            “{offering.title}” continua com os mesmos dias e horários, agora valendo até a data
            escolhida.
          </p>
          <div className="ops-pills">
            {[30, 60, 90].map((days) => {
              const value = extendedUntil(offering.rules, days, today);
              return (
                <button
                  type="button"
                  key={days}
                  className={until === value ? "is-active" : ""}
                  onClick={() => setUntil(value)}
                >
                  +{days} dias
                </button>
              );
            })}
          </div>
          <Field label="Valer até">
            <input
              type="date"
              min={today}
              value={until}
              onChange={(event) => setUntil(event.target.value)}
            />
          </Field>
          {message ? <p className="form-message">{message}</p> : null}
          <div className="content-modal__actions">
            <button className="button button--primary" disabled={busy} type="submit">
              <CalendarPlus size={17} />
              {busy ? "Salvando…" : "Estender"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

/** Datas em que a mentora não atende (férias, feriado, viagem): nenhum horário é oferecido. */
function BookingBlocksModal({
  offering,
  onClose,
}: {
  offering: BookingOffering;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const list = useServerFn(listBookingBlocks);
  const add = useServerFn(addBookingBlock);
  const remove = useServerFn(removeBookingBlock);
  const today = dayKey(new Date());
  const blocks = useQuery({
    queryKey: ["booking-blocks", offering.id],
    queryFn: () => list({ data: { offeringId: offering.id } }),
  });
  const [form, setForm] = useState({ from: today, to: today, reason: "" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const brDate = (iso: string) =>
    new Date(iso).toLocaleDateString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      timeZone: "America/Sao_Paulo",
    });
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!form.from || !form.to || form.to < form.from)
      return setMessage("A data final precisa ser igual ou depois da inicial.");
    setBusy(true);
    setMessage("");
    try {
      // Dia inteiro no horário de Brasília: da 00h do primeiro dia até a 00h do dia seguinte ao último.
      const end = new Date(Date.parse(`${form.to}T00:00:00-03:00`) + 86400000);
      await add({
        data: {
          offeringId: offering.id,
          startsAt: new Date(`${form.from}T00:00:00-03:00`).toISOString(),
          endsAt: end.toISOString(),
          reason: form.reason.trim() || undefined,
        },
      });
      setForm({ from: today, to: today, reason: "" });
      await qc.invalidateQueries({ queryKey: ["booking-blocks", offering.id] });
    } catch (error) {
      setMessage(userErrorMessage(error, "Não foi possível bloquear as datas."));
    } finally {
      setBusy(false);
    }
  }
  async function unblock(id: string) {
    setBusy(true);
    setMessage("");
    try {
      await remove({ data: { id } });
      await qc.invalidateQueries({ queryKey: ["booking-blocks", offering.id] });
    } catch (error) {
      setMessage(userErrorMessage(error, "Não foi possível liberar as datas."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section
        className="content-modal ops-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Bloquear datas"
      >
        <button className="modal-close" type="button" onClick={onClose} aria-label="Fechar">
          <X size={21} />
        </button>
        <form className="content-modal__body ops-form" onSubmit={(event) => void submit(event)}>
          <span className="eyebrow eyebrow--gold">Agenda 1:1</span>
          <h2>Bloquear datas</h2>
          <p className="ops-muted">
            Nos dias bloqueados, “{offering.title}” não oferece nenhum horário.
          </p>
          <div className="ops-grid2">
            <Field label="De">
              <input
                type="date"
                min={today}
                value={form.from}
                onChange={(event) => setForm((old) => ({ ...old, from: event.target.value }))}
              />
            </Field>
            <Field label="Até">
              <input
                type="date"
                min={form.from || today}
                value={form.to}
                onChange={(event) => setForm((old) => ({ ...old, to: event.target.value }))}
              />
            </Field>
          </div>
          <Field label="Motivo (opcional)">
            <input
              value={form.reason}
              maxLength={200}
              placeholder="Ex.: férias, feriado, viagem"
              onChange={(event) => setForm((old) => ({ ...old, reason: event.target.value }))}
            />
          </Field>
          {message ? <p className="form-message">{message}</p> : null}
          <div className="content-modal__actions">
            <button className="button button--primary" disabled={busy} type="submit">
              <CalendarX2 size={17} />
              {busy ? "Salvando…" : "Bloquear"}
            </button>
          </div>
          <div className="booking-blocks">
            <h3>Datas bloqueadas</h3>
            {blocks.isLoading ? <p className="ops-muted">Carregando…</p> : null}
            {!blocks.isLoading && !blocks.data?.blocks.length ? (
              <p className="ops-muted">Nenhuma data bloqueada daqui para frente.</p>
            ) : null}
            {(blocks.data?.blocks ?? []).map((block) => {
              const lastDay = new Date(Date.parse(block.endsAt) - 1).toISOString();
              const first = brDate(block.startsAt);
              const last = brDate(lastDay);
              return (
                <div className="booking-blocks__row" key={block.id}>
                  <span>
                    {first === last ? first : `${first} a ${last}`}
                    {block.reason ? ` · ${block.reason}` : ""}
                  </span>
                  <button
                    className="button button--glass"
                    type="button"
                    disabled={busy}
                    onClick={() => void unblock(block.id)}
                  >
                    Liberar
                  </button>
                </div>
              );
            })}
          </div>
        </form>
      </section>
    </div>
  );
}

/**
 * Equipe: escolher a mentorada e marcar o 1:1 por ela (Fase 1 do assistente de agenda).
 * Só aparecem mentoradas das turmas desta disponibilidade.
 */
function BookForMentee({
  offering,
  onClose,
  onBooked,
}: {
  offering: BookingOffering;
  onClose: () => void;
  onBooked: (name: string, startsAt: string) => void;
}) {
  const load = useServerFn(listBookableMentees);
  const query = useQuery({ queryKey: ["bookable-mentees"], queryFn: () => load() });
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState<{ enrollmentId: string; name: string } | null>(null);
  const mentees = (query.data?.mentees ?? []).filter(
    (m) =>
      (!offering.cohortIds.length || (m.cohortId && offering.cohortIds.includes(m.cohortId))) &&
      m.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  if (chosen)
    return (
      <SlotPicker
        offering={offering}
        mentee={chosen}
        onClose={onClose}
        onBooked={(startsAt) => onBooked(chosen.name, startsAt)}
      />
    );
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section
        className="content-modal ops-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Escolher a mentorada"
      >
        <button className="modal-close" type="button" onClick={onClose} aria-label="Fechar">
          <X size={21} />
        </button>
        <div className="content-modal__body ops-form">
          <span className="eyebrow eyebrow--gold">{offering.mentorName}</span>
          <h2>Marcar {offering.title} por uma mentorada</h2>
          <p>Escolha quem vai ao encontro. Ela recebe o convite com o Meet por e-mail.</p>
          <Field label="Buscar pelo nome">
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Ex.: Diogo"
              autoFocus
            />
          </Field>
          {query.isLoading ? <p className="ops-muted">Carregando mentoradas…</p> : null}
          {query.error ? (
            <p className="form-message">
              {userErrorMessage(query.error, "Não foi possível carregar as mentoradas.")}
            </p>
          ) : null}
          <div className="booking-mentees">
            {mentees.map((m) => (
              <button
                type="button"
                className="button button--glass"
                key={m.enrollmentId}
                onClick={() => setChosen({ enrollmentId: m.enrollmentId, name: m.name })}
              >
                {m.name}
              </button>
            ))}
            {!query.isLoading && !query.error && !mentees.length ? (
              <p className="ops-empty">
                Nenhuma mentorada ativa encontrada para esta disponibilidade.
              </p>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );
}

function SlotPicker({
  offering,
  onClose,
  onBooked,
  mentee = null,
}: {
  offering: BookingOffering;
  onClose: () => void;
  onBooked?: (startsAt: string) => void;
  /** Equipe marcando por uma mentorada; sem isso, quem marca é a própria mentorada. */
  mentee?: { enrollmentId: string; name: string } | null;
}) {
  const qc = useQueryClient();
  const load = useServerFn(getAvailableBookingSlots);
  const book = useServerFn(bookOneToOne);
  const start = atStart(new Date());
  const end = addDays(start, 31);
  const query = useQuery({
    queryKey: ["booking-slots", offering.id, mentee?.enrollmentId ?? "me"],
    queryFn: () =>
      load({
        data: {
          offeringId: offering.id,
          startsAt: start.toISOString(),
          endsAt: end.toISOString(),
          ...(mentee ? { enrollmentId: mentee.enrollmentId } : {}),
        },
      }),
  });
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  // Onda 2.7: tocar no horário só escolhe; a reserva acontece ao confirmar.
  const [pending, setPending] = useState<{ startsAt: string; endsAt: string } | null>(null);
  const grouped = useMemo(() => {
    const result = new Map<string, Array<{ startsAt: string; endsAt: string }>>();
    for (const slot of query.data?.slots ?? []) {
      const key = dayKey(new Date(slot.startsAt));
      result.set(key, [...(result.get(key) ?? []), slot]);
    }
    return [...result.entries()];
  }, [query.data?.slots]);
  async function reserve(slot: { startsAt: string; endsAt: string }) {
    setBusy(slot.startsAt);
    setMessage("");
    try {
      await book({
        data: {
          offeringId: offering.id,
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
          ...(mentee ? { enrollmentId: mentee.enrollmentId } : {}),
        },
      });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["meetings"] }),
        qc.invalidateQueries({ queryKey: ["calendar-overview"] }),
        qc.invalidateQueries({ queryKey: ["booking-slots", offering.id] }),
        qc.invalidateQueries({ queryKey: ["my-bookings"] }),
      ]);
      onBooked?.(slot.startsAt);
      onClose();
    } catch (error) {
      setMessage(userErrorMessage(error, "Não foi possível reservar."));
    } finally {
      setBusy("");
    }
  }
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section
        className="content-modal ops-modal ops-modal--wide"
        role="dialog"
        aria-modal="true"
        aria-label="Escolher horário"
      >
        <button className="modal-close" type="button" onClick={onClose} aria-label="Fechar">
          <X size={21} />
        </button>
        <div className="content-modal__body ops-form">
          <span className="eyebrow eyebrow--gold">{offering.mentorName}</span>
          <h2>{mentee ? `${offering.title} · ${mentee.name}` : offering.title}</h2>
          <p>
            {mentee
              ? `Escolha um horário livre na agenda de ${offering.mentorName} para ${mentee.name}.`
              : offering.description || "Escolha um dia e horário livre para o seu encontro."}
          </p>
          {query.data && !query.data.googleConnected && !mentee ? (
            <p className="rise-calendar__notice">
              Antes de escolher, confira se o horário está livre na sua agenda. Se quiser, conecte
              seu Google Agenda no topo da Agenda: assim os horários em conflito somem desta lista.
            </p>
          ) : null}
          {query.isLoading ? <p className="ops-muted">Comparando as duas agendas…</p> : null}
          {query.error ? (
            <p className="form-message">
              {userErrorMessage(query.error, "Não foi possível consultar os horários.")}
            </p>
          ) : null}
          <div className="booking-slots">
            {grouped.map(([key, slots]) => (
              <section key={key}>
                <h3>
                  {new Date(`${key}T12:00:00`).toLocaleDateString("pt-BR", {
                    weekday: "long",
                    day: "2-digit",
                    month: "long",
                  })}
                </h3>
                <div>
                  {slots.map((slot) => (
                    <button
                      type="button"
                      disabled={!!busy}
                      className={pending?.startsAt === slot.startsAt ? "is-selected" : undefined}
                      aria-pressed={pending?.startsAt === slot.startsAt}
                      onClick={() => setPending(slot)}
                      key={slot.startsAt}
                    >
                      {busy === slot.startsAt
                        ? "Reservando…"
                        : new Date(slot.startsAt).toLocaleTimeString("pt-BR", {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                    </button>
                  ))}
                </div>
              </section>
            ))}
            {!query.isLoading && !query.error && !grouped.length ? (
              <p className="ops-empty">
                {emptyReasonText(query.data?.emptyReason as BookingEmptyReason | null, {
                  staff: !!mentee,
                  mentorGoogleAccount: query.data?.mentorGoogleAccount,
                })}
              </p>
            ) : null}
          </div>
          {pending ? (
            <div className="booking-confirm" role="group" aria-label="Confirmar reserva">
              <p>
                Confirmar{" "}
                <strong>
                  {new Date(pending.startsAt).toLocaleDateString("pt-BR", {
                    weekday: "long",
                    day: "2-digit",
                    month: "2-digit",
                  })}{" "}
                  às{" "}
                  {new Date(pending.startsAt).toLocaleTimeString("pt-BR", {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </strong>{" "}
                com {offering.mentorName}
                {mentee ? ` para ${mentee.name}` : ""}?
              </p>
              <div>
                <button
                  type="button"
                  className="button button--glass"
                  disabled={!!busy}
                  onClick={() => setPending(null)}
                >
                  Escolher outro
                </button>
                <button
                  type="button"
                  className="button button--primary"
                  disabled={!!busy}
                  onClick={() => void reserve(pending)}
                >
                  {busy ? "Reservando…" : "Confirmar reserva"}
                </button>
              </div>
            </div>
          ) : null}
          {message ? (
            <p className="form-message" role="alert">
              {message}
            </p>
          ) : null}
        </div>
      </section>
    </div>
  );
}

export function MenteeBookingAgenda() {
  const load = useServerFn(listBookingOfferings);
  const loadBookings = useServerFn(listMyBookings);
  const cancel = useServerFn(cancelOneToOne);
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ["booking-offerings"], queryFn: () => load() });
  const bookings = useQuery({ queryKey: ["my-bookings"], queryFn: () => loadBookings() });
  const [selected, setSelected] = useState<BookingOffering | null>(null);
  const [message, setMessage] = useState("");
  const [confirmingCancel, setConfirmingCancel] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  async function cancelBooking(id: string) {
    setMessage("");
    setCancelling(true);
    try {
      await cancel({ data: { id } });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["my-bookings"] }),
        qc.invalidateQueries({ queryKey: ["meetings"] }),
        qc.invalidateQueries({ queryKey: ["calendar-overview"] }),
        qc.invalidateQueries({ queryKey: ["booking-slots"] }),
      ]);
      setConfirmingCancel(null);
      setMessage("Encontro cancelado. O horário voltou a ficar livre.");
    } catch (error) {
      setMessage(userErrorMessage(error, "Não foi possível cancelar."));
    } finally {
      setCancelling(false);
    }
  }
  return (
    <section className="page-width ops-section">
      <div className="section-heading ops-gap">
        <div>
          <h2>Agendar encontro 1:1</h2>
          <p>
            Escolha apenas o melhor horário para você. A mentora responsável já está definida em
            cada encontro.
          </p>
        </div>
      </div>
      <div className="booking-offerings__grid">
        {(query.data?.offerings ?? []).map((item) => (
          <article className="booking-offering" key={item.id}>
            <div>
              <span className="eyebrow eyebrow--gold">{item.mentorName}</span>
              <h3>{item.title}</h3>
              <p>{item.description || "Encontro individual da jornada RISE."}</p>
            </div>
            <div className="booking-offering__facts">
              <span>
                <Clock3 size={15} /> {item.durationMinutes} min
              </span>
            </div>
            <button
              className="button button--primary"
              type="button"
              onClick={() => setSelected(item)}
            >
              Ver horários livres
            </button>
          </article>
        ))}
        {!query.isLoading && !query.data?.offerings.length ? (
          <p className="ops-empty">Nenhum encontro 1:1 está disponível para agendamento agora.</p>
        ) : null}
      </div>
      {(bookings.data?.bookings ?? []).length ? (
        <div className="booking-confirmed">
          <h3>Seus encontros 1:1 confirmados</h3>
          {bookings.data?.bookings.map((item) => (
            <article key={item.id}>
              <div>
                <strong>{item.title}</strong>
                <span>
                  {new Date(item.startsAt).toLocaleString("pt-BR", {
                    weekday: "long",
                    day: "2-digit",
                    month: "long",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}{" "}
                  · {item.mentorName}
                </span>
              </div>
              {confirmingCancel === item.id ? (
                <div
                  className="booking-cancel-confirm"
                  role="group"
                  aria-label="Confirmar cancelamento"
                >
                  <span>Cancelar este encontro? O convite também sai do Google Agenda.</span>
                  <button
                    className="button button--glass"
                    type="button"
                    disabled={cancelling}
                    onClick={() => setConfirmingCancel(null)}
                  >
                    Manter
                  </button>
                  <button
                    className="button button--primary"
                    type="button"
                    disabled={cancelling}
                    onClick={() => void cancelBooking(item.id)}
                  >
                    {cancelling ? "Cancelando…" : "Sim, cancelar"}
                  </button>
                </div>
              ) : (
                <button
                  className="button button--glass"
                  type="button"
                  onClick={() => setConfirmingCancel(item.id)}
                >
                  Cancelar
                </button>
              )}
            </article>
          ))}
        </div>
      ) : null}
      {message ? (
        <p className="form-message" role="status">
          {message}
        </p>
      ) : null}
      {selected ? (
        <SlotPicker
          offering={selected}
          onClose={() => setSelected(null)}
          onBooked={(startsAt) =>
            setMessage(
              `Encontro reservado para ${new Date(startsAt).toLocaleDateString("pt-BR", {
                weekday: "long",
                day: "2-digit",
                month: "long",
              })} às ${new Date(startsAt).toLocaleTimeString("pt-BR", {
                hour: "2-digit",
                minute: "2-digit",
              })}. O convite com o link chega no seu e-mail.`,
            )
          }
        />
      ) : null}
    </section>
  );
}
