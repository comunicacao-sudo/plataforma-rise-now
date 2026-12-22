import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  Clock3,
  FileCheck2,
  FileText,
  Link2,
  LockKeyhole,
  Paperclip,
  Play,
  Radio,
  Send,
  Video,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { queueNoteSave } from "@/lib/note-save-queue";
import { supabase } from "@/integrations/supabase/client";
import { liveJourneyQueryOptions } from "@/lib/journey-sync";
import { stepDateLabel } from "@/lib/journey-forecast";
import type { OneToOneWindow } from "@/lib/one-to-one-window";
import { findJourneyContentForLesson } from "@/lib/journey-navigation";
import type { JourneyContentItem } from "@/lib/content.functions";
import { CalendarButtons, MaterialsList } from "@/components/rise-extras";

export type TrailLesson = {
  id: string;
  title: string;
  kind: "aula" | "encontro";
  format: string | null;
  mentor: string;
  duration: number;
  description: string;
  topics: string[];
  mediaUrl: string | null;
  joinUrl: string | null;
  scheduledAt: string | null;
  month: number;
  phaseTitle: string;
  completed: boolean;
};

export type TrailDeliverable = {
  id: string;
  title: string;
  description: string;
  month: number;
  phaseTitle: string;
  question: string;
  status: SubmissionStatus;
  content: string;
  linkUrl: string;
  filePath: string;
  feedback?: string;
};

export type TrailPhase = {
  month: number;
  title: string;
  pillar: string;
  mentor: string;
  question: string;
  description: string;
  lessons: TrailLesson[];
  deliverable: TrailDeliverable | null;
};

export type SubmissionStatus =
  "nao_iniciada" | "em_andamento" | "enviada" | "em_revisao" | "concluida";

export const statusLabels: Record<SubmissionStatus, string> = {
  nao_iniciada: "Não iniciada",
  em_andamento: "Em andamento",
  enviada: "Enviada",
  em_revisao: "Em revisão",
  concluida: "Concluída",
};

export type Trail = {
  enrollmentId: string | null;
  currentMonth: number;
  progressPct: number;
  phases: TrailPhase[];
};

async function loadTrail(): Promise<Trail> {
  const { data: auth } = await supabase.auth.getSession();
  const uid = auth.session?.user.id;
  if (!uid) return { enrollmentId: null, currentMonth: 1, progressPct: 0, phases: [] };
  const { data: enrollment, error: enrollmentError } = await supabase
    .from("enrollments")
    .select("id, program_id, current_month, progress_pct")
    .eq("mentee_id", uid ?? "")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (enrollmentError) throw enrollmentError;

  const programId = enrollment?.program_id;
  if (!programId) return { enrollmentId: null, currentMonth: 1, progressPct: 0, phases: [] };

  const [phasesRes, progressRes, subsRes] = await Promise.all([
    supabase
      .from("phases")
      .select(
        "id, month_number, title, pillar, mentor_name, question, description, lessons(id, title, kind, session_format, mentor_name, duration_minutes, description, topics, media_url, join_url, scheduled_at, position), deliverables(id, title, description, position)",
      )
      .eq("program_id", programId)
      .order("month_number"),
    enrollment
      ? supabase
          .from("lesson_progress")
          .select("lesson_id, completed")
          .eq("enrollment_id", enrollment.id)
      : Promise.resolve({ data: [] as { lesson_id: string; completed: boolean }[] }),
    enrollment
      ? supabase
          .from("submissions")
          .select("deliverable_id, status, content, link_url, file_path, feedback")
          .eq("enrollment_id", enrollment.id)
      : Promise.resolve({ data: [] as never[] }),
  ]);
  if ("error" in phasesRes && phasesRes.error) throw phasesRes.error;
  if ("error" in progressRes && progressRes.error) throw progressRes.error;
  if ("error" in subsRes && subsRes.error) throw subsRes.error;

  const done = new Set((progressRes.data ?? []).filter((r) => r.completed).map((r) => r.lesson_id));
  const subs = new Map(
    (
      (subsRes.data ?? []) as {
        deliverable_id: string;
        status: SubmissionStatus;
        content: string | null;
        link_url: string | null;
        file_path: string | null;
        feedback: string | null;
      }[]
    ).map((s) => [s.deliverable_id, s]),
  );

  const phases = (phasesRes.data ?? []).map<TrailPhase>((p) => {
    const d = [...(p.deliverables ?? [])].sort((a, b) => a.position - b.position)[0];
    const sub = d ? subs.get(d.id) : undefined;
    return {
      month: p.month_number,
      title: p.title,
      pillar: p.pillar,
      mentor: p.mentor_name ?? "",
      question: p.question ?? "",
      description: p.description ?? "",
      lessons: [...(p.lessons ?? [])]
        .sort((a, b) => a.position - b.position)
        .map((l) => ({
          id: l.id,
          title: l.title,
          kind: l.kind === "aula" ? "aula" : "encontro",
          format: l.session_format,
          mentor: l.mentor_name ?? "",
          duration: l.duration_minutes ?? 60,
          description: l.description ?? "",
          topics: l.topics ?? [],
          mediaUrl: l.media_url,
          joinUrl: l.join_url,
          scheduledAt: l.scheduled_at,
          month: p.month_number,
          phaseTitle: p.title,
          completed: done.has(l.id),
        })),
      deliverable: d
        ? {
            id: d.id,
            title: d.title,
            description: d.description ?? "",
            month: p.month_number,
            phaseTitle: p.title,
            question: p.question ?? "",
            status: sub?.status ?? "nao_iniciada",
            content: sub?.content ?? "",
            linkUrl: sub?.link_url ?? "",
            filePath: sub?.file_path ?? "",
            feedback: sub?.feedback ?? "",
          }
        : null,
    };
  });

  return {
    enrollmentId: enrollment?.id ?? null,
    currentMonth: enrollment?.current_month ?? 1,
    progressPct: enrollment?.progress_pct ?? 0,
    phases,
  };
}

/**
 * `paused`: com uma aula aberta, a trilha não se atualiza sozinha a cada 15 s
 * (Auditoria 3, F10: no 4G, essas consultas competiam com o vídeo). Ela volta a
 * atualizar ao sair da aula, ao voltar para a aba e ao reconectar.
 */
export function useTrail({ paused = false }: { paused?: boolean } = {}) {
  return useQuery({
    queryKey: ["trail"],
    queryFn: loadTrail,
    ...liveJourneyQueryOptions,
    refetchInterval: paused ? false : liveJourneyQueryOptions.refetchInterval,
  });
}

export function formatWhen(iso: string | null) {
  if (!iso) return "Data a confirmar";
  return new Date(iso).toLocaleString("pt-BR", {
    weekday: "long",
    day: "2-digit",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function embedFor(url: string) {
  const yt = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{6,})/);
  if (yt)
    return {
      type: "youtube" as const,
      src: `https://www.youtube.com/embed/${yt[1]}?enablejsapi=1&rel=0`,
    };
  const vm = url.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (vm) return { type: "vimeo" as const, src: `https://player.vimeo.com/video/${vm[1]}?api=1` };
  const drive = url.match(/drive\.google\.com\/file\/d\/([\w-]+)/);
  if (drive)
    return { type: "frame" as const, src: `https://drive.google.com/file/d/${drive[1]}/preview` };
  if (/\.(mp4|webm|mov)(\?|$)/i.test(url)) return { type: "video" as const, src: url };
  return { type: "frame" as const, src: url };
}

function Player({ url, onEnded }: { url: string; onEnded: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const embed = embedFor(url);
  const ended = useRef(onEnded);
  ended.current = onEnded;

  useEffect(() => {
    if (embed.type === "video") return;
    const fire = () => ended.current();
    // Generic embeds cannot prove completion. Only players with a supported
    // ended event (or a native video element) may confirm the activity.
    if (embed.type === "frame") return;
    function onMessage(e: MessageEvent) {
      let data: unknown = e.data;
      if (typeof data === "string") {
        try {
          data = JSON.parse(data);
        } catch {
          return;
        }
      }
      const d = data as { event?: string; info?: unknown };
      if (embed.type === "youtube" && d.event === "onStateChange" && d.info === 0) fire();
      if (embed.type === "vimeo" && d.event === "ended") fire();
      if (embed.type === "vimeo" && d.event === "ready")
        frame.current?.contentWindow?.postMessage(
          JSON.stringify({ method: "addEventListener", value: "ended" }),
          "*",
        );
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [embed.type, embed.src]);

  if (embed.type === "video")
    return (
      <video className="lesson-player__media" src={embed.src} controls onEnded={() => onEnded()} />
    );
  return (
    <iframe
      ref={frame}
      className="lesson-player__media"
      src={embed.src}
      title="Gravação"
      allow="autoplay; fullscreen; picture-in-picture"
      allowFullScreen
      onLoad={() => {
        if (embed.type === "youtube")
          frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "listening" }), "*");
      }}
    />
  );
}

function Notebook(props: { lesson: TrailLesson; trail: Trail }) {
  return <NotebookEditor key={props.lesson.id + ":" + props.trail.enrollmentId} {...props} />;
}

function NotebookEditor({ lesson, trail }: { lesson: TrailLesson; trail: Trail }) {
  const [text, setText] = useState("");
  const [state, setState] = useState<"loading" | "idle" | "saving" | "saved" | "error">("loading");
  const [ready, setReady] = useState(false);
  const [retry, setRetry] = useState(0);
  const draftKey = useRef("");
  const userId = useRef("");
  const lastSaved = useRef("");
  const latest = useRef("");
  const mounted = useRef(false);
  const saveLatest = useRef<() => Promise<unknown>>(async () => {});

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void saveLatest.current();
    };
  }, []);

  useEffect(() => {
    if (ready) return;
    let active = true;
    void (async () => {
      try {
        const { data: auth, error: authError } = await supabase.auth.getUser();
        if (authError || !auth.user) throw new Error("Sessão expirada.");
        userId.current = auth.user.id;
        draftKey.current =
          "rise-notebook:" + auth.user.id + ":" + trail.enrollmentId + ":" + lesson.id;
        // Espera uma gravação da tela anterior antes de ler a nota.
        const data = await queueNoteSave(draftKey.current, async () => {
          const result = await supabase
            .from("notes")
            .select("id, content")
            .eq("lesson_id", lesson.id)
            .eq("author_id", auth.user.id)
            .eq("visibility", "mentee_private")
            .limit(1)
            .maybeSingle();
          if (result.error) throw result.error;
          return result.data;
        });
        if (!active) return;
        lastSaved.current = data?.content ?? "";
        let draft: string | null = null;
        try {
          draft = sessionStorage.getItem(draftKey.current);
        } catch {
          /* navegador sem armazenamento */
        }
        latest.current = draft ?? lastSaved.current;
        setText(latest.current);
        setReady(true);
        setState("idle");
      } catch {
        if (active) setState("error");
      }
    })();
    return () => {
      active = false;
    };
  }, [lesson.id, trail.enrollmentId, retry, ready]);

  saveLatest.current = async () => {
    if (!ready || !trail.enrollmentId || latest.current === lastSaved.current) return;
    const value = latest.current;
    const enrollmentId = trail.enrollmentId;
    if (mounted.current) setState("saving");
    try {
      await queueNoteSave(draftKey.current, async () => {
        // Lê o id na fila: duas montagens não criam duas notas.
        const existing = await supabase
          .from("notes")
          .select("id")
          .eq("lesson_id", lesson.id)
          .eq("author_id", userId.current)
          .eq("visibility", "mentee_private")
          .limit(1)
          .maybeSingle();
        if (existing.error) throw existing.error;
        if (existing.data) {
          const result = await supabase
            .from("notes")
            .update({ content: value })
            .eq("id", existing.data.id)
            .select("id")
            .single();
          if (result.error) throw result.error;
        } else if (value.trim()) {
          const result = await supabase
            .from("notes")
            .insert({
              enrollment_id: enrollmentId,
              lesson_id: lesson.id,
              author_id: userId.current,
              visibility: "mentee_private",
              content: value,
            })
            .select("id")
            .single();
          if (result.error) throw result.error;
        }
      });
      lastSaved.current = value;
      try {
        if (sessionStorage.getItem(draftKey.current) === value)
          sessionStorage.removeItem(draftKey.current);
      } catch {
        /* sem armazenamento */
      }
      if (mounted.current && latest.current === value) setState("saved");
    } catch {
      if (mounted.current) setState("error");
    }
  };

  useEffect(() => {
    if (!ready || text === lastSaved.current) return;
    setState("saving");
    const timer = window.setTimeout(() => void saveLatest.current(), 600);
    return () => window.clearTimeout(timer);
  }, [ready, text, retry]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (ready && latest.current !== lastSaved.current) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    const flush = () => {
      if (document.visibilityState === "hidden") void saveLatest.current();
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("visibilitychange", flush);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("visibilitychange", flush);
    };
  }, [ready]);

  return (
    <section className="lesson-block">
      <div className="lesson-block__head">
        <h3>Caderno de anotações</h3>
        <small role="status" aria-live="polite">
          {state === "loading"
            ? "Carregando…"
            : state === "saving"
              ? "Salvando…"
              : state === "saved"
                ? "Salvo"
                : state === "error"
                  ? "Não foi possível salvar ou carregar. Seu texto foi mantido."
                  : "Salva sozinho enquanto você escreve"}
        </small>
      </div>
      <textarea
        className="notebook"
        aria-label="Caderno de anotações"
        value={text}
        onChange={(event) => {
          const value = event.target.value;
          latest.current = value;
          try {
            sessionStorage.setItem(draftKey.current, value);
          } catch {
            /* salvamento remoto continua */
          }
          setText(value);
        }}
        onBlur={() => void saveLatest.current()}
        placeholder="Seus insights, perguntas e decisões sobre este encontro…"
        disabled={!ready || !trail.enrollmentId}
      />
      {state === "error" ? (
        <button
          type="button"
          className="button button--glass"
          onClick={() => setRetry((value) => value + 1)}
        >
          Tentar novamente
        </button>
      ) : null}
      <div className="private-note">
        <LockKeyhole size={15} />
        <span>Somente você vê estas anotações. Nem as mentoras têm acesso.</span>
      </div>
    </section>
  );
}

export function LessonScreen({
  lesson,
  trail,
  onClose,
  forecastLabel = null,
  bookingWindow = null,
}: {
  lesson: TrailLesson;
  trail: Trail;
  onClose: () => void;
  /** Período para marcar o 1:1; o prazo vence a previsão. */
  bookingWindow?: OneToOneWindow | null;
  /** Previsão da etapa na jornada, mostrada enquanto não há data marcada. */
  forecastLabel?: string | null;
}) {
  const qc = useQueryClient();
  const [completed, setCompleted] = useState(lesson.completed);

  async function complete() {
    if (completed) return;
    setCompleted(true);
    if (!trail.enrollmentId) return;
    await supabase.from("lesson_progress").upsert(
      {
        enrollment_id: trail.enrollmentId,
        lesson_id: lesson.id,
        completed: true,
        completed_at: new Date().toISOString(),
      },
      { onConflict: "enrollment_id,lesson_id" },
    );
    void qc.invalidateQueries({ queryKey: ["trail"] });
    void qc.invalidateQueries({ queryKey: ["next-journey-step"] });
  }

  const endsAt = lesson.scheduledAt
    ? new Date(lesson.scheduledAt).getTime() + lesson.duration * 60_000
    : null;
  const meetingPast = endsAt !== null && Date.now() > endsAt;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const label = lesson.kind === "aula" ? "Aula gravada" : `Encontro ${lesson.format ?? ""}`.trim();

  return (
    <div className="lesson-screen" role="dialog" aria-modal="true" aria-label={lesson.title}>
      <div className="lesson-screen__inner page-width">
        <button className="modal-close" type="button" onClick={onClose} aria-label="Fechar">
          <X size={21} />
        </button>
        <div className="lesson-player">
          {lesson.mediaUrl ? (
            <Player url={lesson.mediaUrl} onEnded={() => void complete()} />
          ) : lesson.kind === "encontro" ? (
            <div className="lesson-wait">
              <span className="lesson-wait__icon">
                <Radio size={26} />
              </span>
              <span className="eyebrow eyebrow--gold">
                {meetingPast ? "Encontro realizado" : "Sala de espera"}
              </span>
              <h2>
                {lesson.scheduledAt
                  ? formatWhen(lesson.scheduledAt)
                  : stepDateLabel(null, forecastLabel, "Data a confirmar", bookingWindow)}
              </h2>
              <p>
                {meetingPast
                  ? "A gravação aparecerá aqui assim que for disponibilizada."
                  : lesson.joinUrl
                    ? "Entre alguns minutos antes. A sala abre no Google Meet."
                    : "O link da sala será publicado aqui antes do encontro."}
              </p>
              {lesson.joinUrl && !meetingPast ? (
                <a
                  className="button button--primary"
                  href={lesson.joinUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Video size={18} /> Entrar no Google Meet
                </a>
              ) : null}
              {lesson.scheduledAt && !meetingPast ? (
                <CalendarButtons
                  ev={{
                    title: lesson.title,
                    description: lesson.description,
                    start: lesson.scheduledAt,
                    end: new Date(endsAt!).toISOString(),
                    joinUrl: lesson.joinUrl,
                    mentor: lesson.mentor,
                  }}
                />
              ) : null}
            </div>
          ) : (
            <div className="lesson-wait">
              <span className="lesson-wait__icon">
                <Play size={26} />
              </span>
              <span className="eyebrow eyebrow--gold">Em preparação</span>
              <h2>Esta aula estará disponível em breve.</h2>
              <p>Assim que a gravação for publicada, ela aparece aqui.</p>
            </div>
          )}
        </div>

        <div className="lesson-layout">
          <div>
            <span className="eyebrow eyebrow--gold">
              Mês {lesson.month} · {lesson.phaseTitle}
            </span>
            <h1 className="lesson-title">{lesson.title}</h1>
            <div className="content-modal__meta">
              <span>{label}</span>
              <span>
                <Clock3 size={13} /> {lesson.duration} min
              </span>
              <span>{lesson.mentor}</span>
              {completed ? (
                <span className="lesson-done">
                  <CheckCircle2 size={14} /> Concluído
                </span>
              ) : null}
            </div>
            <section className="lesson-block">
              <h3>Resumo executivo</h3>
              <p>{lesson.description}</p>
              {lesson.topics.length ? (
                <ul className="lesson-topics">
                  {lesson.topics.map((t) => (
                    <li key={t}>
                      <span>✦</span> {t}
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
            <section className="lesson-block">
              <h3>Materiais de apoio</h3>
              <MaterialsList lessonId={lesson.id} emptyText />
            </section>
          </div>
          <Notebook lesson={lesson} trail={trail} />
        </div>
      </div>
    </div>
  );
}

function DeliverableEditor({
  item,
  trail,
  onClose,
}: {
  item: TrailDeliverable;
  trail: Trail;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [content, setContent] = useState(item.content);
  const [link, setLink] = useState(item.linkUrl);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  // Teste de uso (28/11): o envio pede confirmação e exige o texto da entrega.
  const [confirming, setConfirming] = useState(false);
  const canSend = content.trim().length > 0;
  const locked =
    item.status === "enviada" || item.status === "em_revisao" || item.status === "concluida";

  async function save(status: SubmissionStatus) {
    if (!trail.enrollmentId) {
      setMsg("Sua jornada ainda não está vinculada a uma turma.");
      return;
    }
    setBusy(true);
    setMsg("");
    try {
      let filePath = item.filePath;
      if (file) {
        const { data: auth } = await supabase.auth.getUser();
        const safe = file.name.replace(/[^\w.-]+/g, "_");
        filePath = `${auth.user!.id}/deliverables/${item.id}/${Date.now()}-${safe}`;
        const { error } = await supabase.storage.from("rise-private").upload(filePath, file);
        if (error) throw error;
      }
      const { error } = await supabase.from("submissions").upsert(
        {
          enrollment_id: trail.enrollmentId,
          deliverable_id: item.id,
          status,
          content,
          link_url: link || null,
          file_path: filePath || null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "enrollment_id,deliverable_id" },
      );
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: ["trail"] });
      setMsg(
        status === "enviada"
          ? "Entrega enviada para a mentora."
          : `Rascunho salvo às ${new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}.`,
      );
      setConfirming(false);
      if (status === "enviada") onClose();
    } catch {
      setMsg("Não foi possível salvar. Tente novamente.");
    } finally {
      setBusy(false);
    }
  }

  async function openFile() {
    const { data } = await supabase.storage
      .from("rise-private")
      .createSignedUrl(item.filePath, 300);
    if (data?.signedUrl) window.open(data.signedUrl, "_blank", "noopener");
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <section
        className="content-modal deliverable-editor"
        role="dialog"
        aria-modal="true"
        aria-label={item.title}
      >
        <button className="modal-close" type="button" onClick={onClose} aria-label="Fechar">
          <X size={21} />
        </button>
        <div className="content-modal__body">
          <span className="eyebrow eyebrow--gold">
            Mês {item.month} · {item.phaseTitle}
          </span>
          <h2>{item.title}</h2>
          <p>{item.description}</p>
          <div className={`delivery-status delivery-status--${item.status}`}>
            {statusLabels[item.status]}
          </div>
          <label className="field">
            <span>
              Seu texto <em className="field-required">obrigatório para enviar</em>
            </span>
            <textarea
              aria-required="true"
              className="notebook"
              value={content}
              disabled={locked}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Escreva aqui a sua entrega…"
            />
          </label>
          <label className="field">
            <span>
              <Link2 size={14} /> Link (opcional)
            </span>
            <input
              type="url"
              value={link}
              disabled={locked}
              onChange={(e) => setLink(e.target.value)}
              placeholder="https://"
            />
          </label>
          <label className="field">
            <span>
              <Paperclip size={14} /> Arquivo (opcional)
            </span>
            <input
              type="file"
              disabled={locked}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>
          {item.filePath ? (
            <button className="link-button" type="button" onClick={() => void openFile()}>
              Ver arquivo enviado
            </button>
          ) : null}
          {item.feedback ? (
            <div className="feedback-box">
              <span className="eyebrow eyebrow--gold">Retorno da mentora</span>
              <p>{item.feedback}</p>
            </div>
          ) : null}
          {msg ? <p className="form-message">{msg}</p> : null}
          {!locked && !canSend ? (
            <p className="form-hint">
              Escreva a sua entrega para poder enviar. Você pode salvar o rascunho a qualquer
              momento.
            </p>
          ) : null}
          {!locked && confirming ? (
            <p className="form-hint" role="status">
              Depois de enviada, a entrega vai para a sua mentora e não pode mais ser editada.
              Clique em "Confirmar envio".
            </p>
          ) : null}
          {locked ? (
            <div className="private-note">
              <LockKeyhole size={15} />
              <span>Esta entrega já foi enviada e está com a mentora.</span>
            </div>
          ) : (
            <div className="content-modal__actions">
              <button
                className="button button--primary"
                type="button"
                disabled={busy || !canSend}
                onClick={() => (confirming ? void save("enviada") : setConfirming(true))}
              >
                <Send size={17} /> {confirming ? "Confirmar envio" : "Enviar entrega"}
              </button>
              <button
                className="button button--glass"
                type="button"
                disabled={busy}
                onClick={() => void save("em_andamento")}
              >
                Salvar rascunho
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

export function TrailDeliverables({ trail }: { trail: Trail }) {
  const [open, setOpen] = useState<TrailDeliverable | null>(null);
  // Ao abrir, leva a mentorada até o formulário (antes ele aparecia no fim da página, fora da vista).
  const editorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) editorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [open]);
  const items = trail.phases.map((p) => p.deliverable).filter((d): d is TrailDeliverable => !!d);
  return (
    <>
      <section className="deliverable-grid page-width">
        {items.map((item) => (
          <article className="deliverable-card" key={item.id}>
            <div className="deliverable-card__icon">
              <FileCheck2 size={22} />
            </div>
            <span>
              Mês {item.month} · {item.phaseTitle}
            </span>
            <h2>{item.title}</h2>
            <p>{item.question}</p>
            {item.feedback ? (
              <p className="deliverable-card__feedback">
                <strong>Retorno da sua mentora disponível.</strong> Abra a entrega para ler.
              </p>
            ) : null}
            {/* Rodapé em fluxo normal: acompanha a altura do título e da pergunta (antes era
                absolute e o texto longo do Mês 2 passava por baixo do selo e do botão). */}
            <div className="deliverable-card__footer">
              <div className={`delivery-status delivery-status--${item.status}`}>
                {statusLabels[item.status]}
              </div>
              <button
                type="button"
                className="deliverable-card__open"
                onClick={() => setOpen(item)}
              >
                {item.feedback ? "Ver retorno" : "Abrir entrega"} <ChevronRight size={17} />
              </button>
            </div>
          </article>
        ))}
      </section>
      {open ? (
        <div ref={editorRef} className="deliverable-editor-anchor">
          <DeliverableEditor item={open} trail={trail} onClose={() => setOpen(null)} />
        </div>
      ) : null}
    </>
  );
}

export function TrailAgenda({
  trail,
  onOpen,
  doneTitles = [],
  journeyItems = [],
}: {
  trail: Trail;
  onOpen: (l: TrailLesson) => void;
  /** Títulos de encontros que já aconteceram: não voltam como "Data a confirmar" (F8). */
  doneTitles?: string[];
  /** Etapas da jornada ao vivo: trazem a previsão ("Previsto: 14 a 23/12") pelo título. */
  journeyItems?: JourneyContentItem[];
}) {
  const norm = (t: string) => t.trim().replace(/\s+/g, " ").toLowerCase();
  const done = new Set(doneTitles.map(norm));
  const legacy = trail.phases
    .flatMap((p) => p.lessons.filter((l) => l.kind === "encontro"))
    .filter((m) => !m.completed && !done.has(norm(m.title)));
  // 29/11: a trilha antiga não conhece as etapas ao vivo novas (O Novo Profissional em
  // 4 aulas, Self Brand ao vivo). Completa com as etapas ao vivo da jornada publicada.
  const known = new Set(legacy.map((m) => norm(m.title)));
  const extra: TrailLesson[] = journeyItems
    .filter(
      (i) =>
        (i.format === "live_group" ||
          i.format === "individual_1_1" ||
          i.format === "cohort_onboarding") &&
        !i.completed &&
        !known.has(norm(i.title)) &&
        !done.has(norm(i.title)),
    )
    .map((i) => ({
      id: `journey-${i.stepKey}`,
      title: i.title,
      kind: "encontro" as const,
      format: i.format === "individual_1_1" ? "1:1" : "Coletivo",
      mentor: i.responsibleName ?? "Equipe RISE",
      duration: i.durationMinutes ?? 60,
      description: i.description,
      topics: i.topics,
      mediaUrl: null,
      joinUrl: null,
      scheduledAt: i.scheduledAt,
      month: i.monthNumber,
      phaseTitle: i.pillarName,
      completed: false,
    }));
  const order = (m: TrailLesson) => {
    const index = journeyItems.findIndex((i) => i === findJourneyContentForLesson(m, journeyItems));
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };
  const meetings = [...legacy, ...extra].sort((a, b) => a.month - b.month || order(a) - order(b));
  return (
    <section className="event-list page-width">
      {meetings.map((m) => {
        const d = m.scheduledAt ? new Date(m.scheduledAt) : null;
        return (
          <article className="event-row" key={m.id}>
            <div className="event-row__date">
              {d ? (
                <>
                  <strong>{String(d.getDate()).padStart(2, "0")}</strong>
                  <span>
                    {d.toLocaleString("pt-BR", { month: "short" }).replace(".", "").toUpperCase()}
                  </span>
                </>
              ) : (
                <>
                  <CalendarDays size={20} />
                  <span>MÊS {m.month}</span>
                </>
              )}
            </div>
            <div className="event-row__line" />
            <div className="event-row__content">
              <span>
                {m.format ?? "Encontro"} {m.completed ? "· Concluído" : ""}
              </span>
              <h2>{m.title}</h2>
              <p>
                {m.mentor} ·{" "}
                {stepDateLabel(
                  d ? formatWhen(m.scheduledAt) : null,
                  findJourneyContentForLesson(m, journeyItems)?.forecastLabel,
                  "Data a confirmar",
                  findJourneyContentForLesson(m, journeyItems)?.bookingWindow,
                )}
              </p>
            </div>
            <button
              className={`button ${m.joinUrl ? "button--primary" : "button--glass"}`}
              type="button"
              onClick={() => onOpen(m)}
            >
              {m.joinUrl ? "Entrar na sala" : "Ver detalhes"}
              <ChevronRight size={16} />
            </button>
          </article>
        );
      })}
    </section>
  );
}
