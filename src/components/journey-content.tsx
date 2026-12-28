import { LoadingSkeleton } from "@/components/loading-skeleton";
import { retainPlaybackUrl } from "@/lib/playback-cache";
import { useAppUpdateGuard } from "@/hooks/use-app-update-guard";
import { usesBehavioralAssessment } from "@/lib/journey-navigation";
import { supabase } from "@/integrations/supabase/client";
import { JourneyCoverImage } from "@/components/journey-cover-image";
import { retainJourneyCoverUrls } from "@/lib/journey-asset-cache";
import { deferredView } from "@/components/deferred-view";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock3,
  Download,
  ClipboardList,
  FileText,
  LockKeyhole,
  NotebookPen,
  Play,
  Plus,
  VideoOff,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { RecordedPlayer, type PlayerController } from "@/components/recorded-lessons";
import { userErrorMessage } from "@/lib/user-error";
import { queueNoteSave } from "@/lib/note-save-queue";
import {
  lessonMinutes,
  sequencePosition,
  sequenceProgressLabel,
  stageMetaLabel,
} from "@/lib/journey-duration";
import { selectContinueItems } from "@/lib/journey-continue";
const RiseAssessmentExperience = deferredView<
  import("react").ComponentProps<
    typeof import("@/components/rise-assessment").RiseAssessmentExperience
  > &
    object
>(() =>
  import("@/components/rise-assessment").then((module) => ({
    default: module.RiseAssessmentExperience,
  })),
);
import { getR2PlaybackUrl } from "@/lib/r2-worker";
import {
  addJourneyContentMarker,
  getJourneyContent,
  getJourneyContentLibrary,
  getJourneyStudyState,
  saveJourneyContentNote,
  saveJourneyContentProgress,
  getStageQuestionnaireResponse,
  submitStageQuestionnaire,
  type JourneyContentItem,
  type JourneyContentLibrary,
  type StageQuestion,
} from "@/lib/content.functions";
import {
  invalidateJourneyData,
  liveJourneyQueryOptions,
  resolveJourneyThemeCovers,
} from "@/lib/journey-sync";

type JourneyMarker = {
  id: string;
  timestamp_seconds: number;
  reflection: string;
  created_at: string;
};

/** Intervalo entre salvamentos de progresso durante a reprodução (pausa e saída salvam na hora). */
const PROGRESS_SAVE_INTERVAL_SECONDS = 30;

function isVideo(item: JourneyContentItem) {
  return (
    item.resourceType === "r2" ||
    !!item.mediaUrl ||
    ["recorded_class", "collective_recording", "cohort_onboarding", "individual_1_1"].includes(
      item.format,
    )
  );
}

function typeLabel(item: JourneyContentItem) {
  if (item.format === "cohort_onboarding") return "Onboarding da turma";
  if (item.format === "collective_recording") return "Encontro coletivo";
  if (item.format === "individual_1_1") return "Encontro individual 1:1";
  // 29/11: encontros e aulas ao vivo apareciam como "Aula gravada".
  if (item.format === "live_group") return "Ao vivo, em grupo";
  if (item.format === "questionnaire" || item.format === "form") return "Questionário";
  return "Aula gravada";
}

function availabilityLabel(item: JourneyContentItem) {
  if (item.completed) return "Concluída";
  if (item.availability === "coming_soon") return "Em breve";
  if (item.availability === "missing_resource") return "Aguardando publicação";
  return "Disponível";
}

function formatTime(value: number) {
  const total = Math.max(0, Math.floor(value));
  const minutes = Math.floor(total / 60);
  return `${String(minutes).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function StageQuestionnaire({
  contentId,
  questions,
  title = "Questionário",
  description,
  onNext,
  nextLabel,
}: {
  contentId: string;
  questions: StageQuestion[];
  title?: string;
  description?: string;
  /** Na sequência da etapa: seguir para o próximo item depois de responder. */
  onNext?: (() => void) | undefined;
  nextLabel?: string | undefined;
}) {
  const load = useServerFn(getStageQuestionnaireResponse);
  const submit = useServerFn(submitStageQuestionnaire);
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["stage-questionnaire", contentId],
    queryFn: () => load({ data: { contentId } }),
  });
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  // Enviado fica travado (Ana, 23/12): o servidor recusa reenvio, então a tela também.
  const locked = Boolean(query.data?.submitted);

  useEffect(() => {
    if (query.data?.answers) setAnswers(query.data.answers);
  }, [query.data?.answers]);

  async function send() {
    setBusy(true);
    setMessage("");
    try {
      await submit({ data: { contentId, answers } });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["stage-questionnaire", contentId] }),
        invalidateJourneyData(qc),
      ]);
      setMessage("Questionário enviado com sucesso.");
    } catch (error) {
      setMessage(userErrorMessage(error, "Não foi possível enviar o questionário."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="lesson-summary">
      <h2>
        <ClipboardList size={22} /> {title}
      </h2>
      {description ? <p style={{ whiteSpace: "pre-wrap" }}>{description}</p> : null}
      {query.isPending ? <p role="status">Carregando suas respostas…</p> : null}
      {query.isError ? (
        <p role="alert">
          Não foi possível carregar suas respostas.{" "}
          <button type="button" onClick={() => void query.refetch()}>
            Tentar novamente
          </button>
        </p>
      ) : null}
      <div className="ops-form">
        {questions.map((question, index) => (
          <label className="ops-field" key={question.id}>
            <span>
              {index + 1}. {question.prompt}
              {question.required ? " *" : ""}
            </span>
            {question.type === "long_text" ? (
              <textarea
                rows={5}
                disabled={busy || locked || query.isPending || query.isError}
                value={answers[question.id] ?? ""}
                onChange={(event) =>
                  setAnswers((current) => ({ ...current, [question.id]: event.target.value }))
                }
              />
            ) : question.type === "single_choice" ? (
              <select
                disabled={busy || locked || query.isPending || query.isError}
                value={answers[question.id] ?? ""}
                onChange={(event) =>
                  setAnswers((current) => ({ ...current, [question.id]: event.target.value }))
                }
              >
                <option value="">Selecione</option>
                {question.options.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            ) : (
              <input
                disabled={busy || locked || query.isPending || query.isError}
                value={answers[question.id] ?? ""}
                onChange={(event) =>
                  setAnswers((current) => ({ ...current, [question.id]: event.target.value }))
                }
              />
            )}
          </label>
        ))}
        {message ? <p className="form-message">{message}</p> : null}
        {locked ? (
          <p className="form-message">
            Respostas enviadas. Depois do envio, elas não podem ser alteradas.
          </p>
        ) : (
          <button
            className="button button--primary"
            type="button"
            onClick={() => void send()}
            disabled={busy || query.isPending || query.isError}
          >
            {busy ? "Enviando…" : "Enviar respostas"}
          </button>
        )}
        {onNext && query.data?.submitted ? (
          <button className="button button--glass" type="button" onClick={onNext}>
            {nextLabel ?? "Continuar"} <ArrowRight size={17} />
          </button>
        ) : null}
      </div>
    </section>
  );
}

export function useJourneyContentLibrary(enabled = true, poll = false) {
  const load = useServerFn(getJourneyContentLibrary);
  return useQuery({
    queryKey: ["journey-content-library"],
    queryFn: () => load(),
    enabled,
    retry: false,
    ...liveJourneyQueryOptions,
    refetchInterval: poll ? liveJourneyQueryOptions.refetchInterval : false,
    structuralSharing: (previous, next) =>
      retainJourneyCoverUrls(
        previous as JourneyContentLibrary | null | undefined,
        next as JourneyContentLibrary | null,
      ),
  });
}

function ContentCover({ item }: { item: JourneyContentItem }) {
  const { light: lightCoverUrl, dark: darkCoverUrl } = resolveJourneyThemeCovers(item);
  const hasCover = !!(lightCoverUrl || darkCoverUrl);

  return (
    <div className="journey-content-cover">
      {hasCover ? (
        <JourneyCoverImage
          item={item}
          className="journey-content-cover__image"
          alt=""
          loading="lazy"
        />
      ) : (
        <div aria-hidden="true" />
      )}
      {item.availability !== "available" ? (
        <span>{availabilityLabel(item)}</span>
      ) : item.resourceType === "r2" || item.mediaUrl ? (
        <Play size={25} fill="currentColor" aria-hidden="true" />
      ) : item.questionnaireId || item.format === "questionnaire" || item.format === "form" ? (
        <ClipboardList size={25} aria-hidden="true" />
      ) : !hasCover && item.materials.length ? (
        <FileText size={25} aria-hidden="true" />
      ) : null}
    </div>
  );
}

function ContentCard({
  item,
  onOpen,
}: {
  item: JourneyContentItem;
  onOpen: (item: JourneyContentItem) => void;
}) {
  const disabled = item.availability !== "available";
  return (
    <article className={`journey-content-card ${disabled ? "is-disabled" : ""}`}>
      <button type="button" disabled={disabled} onClick={() => onOpen(item)}>
        <ContentCover item={item} />
        <span className="journey-content-card__meta">
          Mês {item.monthNumber} · {item.pillarName}
        </span>
        <strong>{item.title}</strong>
        <small>{stageMetaLabel(item.videos, item.durationMinutes, typeLabel(item))}</small>
      </button>
    </article>
  );
}

export function ContinueJourneySection({
  currentMonth,
  onOpen,
}: {
  currentMonth?: number | null;
  onOpen: (item: JourneyContentItem) => void;
}) {
  const query = useJourneyContentLibrary(true);
  // Mesma regra da Jornada: só o que falta, até o mês atual, pendências antigas primeiro.
  const items = selectContinueItems(query.data?.items ?? [], currentMonth);
  if (!query.isLoading && !query.isError && !items.length) return null;
  return (
    <section
      className="content-section page-width continue-journey"
      aria-labelledby="continue-title"
    >
      <div className="section-heading">
        <div>
          <h2 id="continue-title">Continue sua jornada</h2>
          <p>Encontros, conteúdos e descobertas da sua jornada.</p>
        </div>
      </div>
      {query.isError && !items.length ? (
        <div className="ops-empty" role="status">
          <p>Não foi possível carregar os conteúdos da sua jornada.</p>
          <button
            className="button button--primary"
            type="button"
            onClick={() => void query.refetch()}
          >
            Tentar novamente
          </button>
        </div>
      ) : query.isLoading ? (
        <LoadingSkeleton variant="cards" label="Carregando suas próximas etapas…" />
      ) : (
        <div className="continue-journey__grid">
          {items.map((item) => (
            <ContentCard key={item.stepKey} item={item} onOpen={onOpen} />
          ))}
        </div>
      )}
    </section>
  );
}

export function NextMovementSection({
  currentMonth,
  onOpen,
}: {
  currentMonth: number;
  onOpen: (item: JourneyContentItem) => void;
}) {
  const query = useJourneyContentLibrary(true);
  const nextMonth = currentMonth + 1;
  const items = (query.data?.items ?? [])
    .filter((item) => item.monthNumber === nextMonth)
    .slice(0, 4);

  if (nextMonth > 6 || (!query.isLoading && !items.length)) return null;

  return (
    <section className="content-section page-width" aria-labelledby="next-movement-title">
      <div className="section-heading">
        <div>
          <h2 id="next-movement-title">Prepare o seu próximo movimento</h2>
          <p>Mês {nextMonth}, conteúdos da próxima etapa da sua jornada.</p>
        </div>
      </div>
      {query.isLoading ? (
        <LoadingSkeleton variant="cards" label="Carregando a próxima etapa…" />
      ) : (
        <div className="continue-journey__grid">
          {items.map((item) => (
            <ContentCard key={item.stepKey} item={item} onOpen={onOpen} />
          ))}
        </div>
      )}
    </section>
  );
}

export function JourneyContentLibraryPage({
  onBack,
  onOpen,
}: {
  onBack: () => void;
  onOpen: (item: JourneyContentItem) => void;
}) {
  const query = useJourneyContentLibrary();
  const [month, setMonth] = useState<number | "all">("all");
  const items = (query.data?.items ?? []).filter(
    (item) => isVideo(item) && (month === "all" || item.monthNumber === month),
  );
  return (
    <main className="inner-page recorded-library recorded-background">
      <div className="page-width recorded-library__head">
        <button className="recorded-back" type="button" onClick={onBack}>
          <ArrowLeft size={17} /> Minha jornada
        </button>
        <span className="eyebrow eyebrow--gold">Conteúdo sob demanda</span>
        <h1>Aulas gravadas</h1>
        <p>Conteúdos autorizados para você, organizados pelos seis pilares da jornada.</p>
        <div className="recorded-filters" aria-label="Filtrar por mês">
          <button
            type="button"
            className={month === "all" ? "is-active" : ""}
            onClick={() => setMonth("all")}
          >
            Todos
          </button>
          {[1, 2, 3, 4, 5, 6].map((value) => (
            <button
              type="button"
              key={value}
              className={month === value ? "is-active" : ""}
              onClick={() => setMonth(value)}
            >
              Mês {value}
            </button>
          ))}
        </div>
      </div>
      <div className="page-width journey-content-library">
        {query.isLoading ? <p>Carregando aulas…</p> : null}
        {query.isError ? (
          <div className="journey-content-state">
            <h2>Não foi possível carregar a biblioteca.</h2>
            <p>Verifique se a migration de conteúdos foi aplicada no banco conectado.</p>
          </div>
        ) : null}
        {!query.isLoading && !query.isError && !items.length ? (
          <div className="journey-content-state">
            <VideoOff size={30} />
            <h2>Nenhuma aula publicada para este filtro.</h2>
            <p>Rascunhos e conteúdos de outras turmas não aparecem aqui.</p>
          </div>
        ) : (
          <div className="journey-content-library__grid">
            {items.map((item) => (
              <ContentCard key={item.stepKey} item={item} onOpen={onOpen} />
            ))}
          </div>
        )}
      </div>
    </main>
  );
}

function JourneyNotebook({
  item,
  currentTime,
  player,
  appendRef,
}: {
  item: JourneyContentItem;
  currentTime: number;
  player: PlayerController;
  /** Permite que outra parte da aula acrescente um bloco de texto ao caderno. */
  appendRef?: { current: ((block: string) => boolean) | null };
}) {
  const load = useServerFn(getJourneyStudyState);
  const save = useServerFn(saveJourneyContentNote);
  const addMarker = useServerFn(addJourneyContentMarker);
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["journey-study", item.stepKey, item.videoContentId],
    queryFn: () =>
      load({
        data: {
          stepKey: item.stepKey,
          ...(item.videoContentId ? { contentId: item.videoContentId } : {}),
        },
      }),
  });
  const [text, setText] = useState("");
  const [ready, setReady] = useState(false);
  const [savedText, setSavedText] = useState("");
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [tab, setTab] = useState<"notes" | "markers">("notes");
  const [marking, setMarking] = useState(false);
  const [reflection, setReflection] = useState("");
  const [markerError, setMarkerError] = useState("");
  useAppUpdateGuard(!ready || (text === savedText && !marking));
  // O texto mais recente e o último salvo vivem em refs: a gravação ao sair da tela,
  // ao trocar de aba ou ao fechar usa sempre o valor atual, sem esperar um render.
  const latest = useRef("");
  const lastSaved = useRef("");
  const mounted = useRef(true);
  const draftKey = `rise-journey-notebook:${item.stepKey}`;

  const saveLatest = useRef<() => Promise<void>>(async () => {});
  saveLatest.current = async () => {
    if (!ready || latest.current === lastSaved.current) return;
    const value = latest.current;
    if (mounted.current) setSaveState("saving");
    try {
      // Fila por etapa: duas gravações nunca chegam fora de ordem.
      await queueNoteSave(draftKey, () =>
        save({ data: { stepKey: item.stepKey, content: value } }),
      );
      lastSaved.current = value;
      // Auditoria 2: o cache precisa refletir o que foi salvo; senão, ao reabrir a
      // etapa, o caderno mostraria a nota antiga e a salvaria por cima da nova.
      queryClient.setQueriesData<{ note: string }>(
        { queryKey: ["journey-study", item.stepKey] },
        (old) => (old ? { ...old, note: value } : old),
      );
      try {
        if (sessionStorage.getItem(draftKey) === value) sessionStorage.removeItem(draftKey);
      } catch {
        /* navegador sem armazenamento */
      }
      if (mounted.current) {
        setSavedText(value);
        if (latest.current === value) setSaveState("saved");
      }
    } catch {
      if (mounted.current) setSaveState("error");
    }
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void saveLatest.current();
    };
  }, []);

  // A leitura inicial entra na mesma fila das gravações: espera um salvamento que ainda
  // esteja a caminho (ex.: o da tela anterior) e lê a nota fresca do servidor, nunca o cache.
  const refetchStudy = query.refetch;
  useEffect(() => {
    if (ready) return;
    let active = true;
    void queueNoteSave(draftKey, () => refetchStudy()).then((fresh) => {
      if (!active || !fresh.data) return;
      let draft: string | null = null;
      try {
        draft = sessionStorage.getItem(draftKey);
      } catch {
        /* navegador sem armazenamento */
      }
      lastSaved.current = fresh.data.note;
      latest.current = draft ?? fresh.data.note;
      setText(latest.current);
      setSavedText(fresh.data.note);
      setReady(true);
    });
    return () => {
      active = false;
    };
  }, [ready, draftKey, refetchStudy]);

  const updateText = useCallback(
    (value: string) => {
      latest.current = value;
      try {
        sessionStorage.setItem(draftKey, value);
      } catch {
        /* o salvamento no servidor continua */
      }
      setText(value);
    },
    [draftKey],
  );

  useEffect(() => {
    if (!appendRef) return;
    appendRef.current = ready
      ? (block: string) => {
          const current = latest.current;
          updateText((current.trim() ? current.trimEnd() + "\n\n" : "") + block);
          setTab("notes");
          return true;
        }
      : null;
    return () => {
      appendRef.current = null;
    };
  }, [appendRef, ready, updateText]);

  useEffect(() => {
    if (!ready || text === lastSaved.current) return;
    setSaveState("saving");
    const timer = window.setTimeout(() => void saveLatest.current(), 800);
    return () => window.clearTimeout(timer);
  }, [ready, text]);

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

  async function saveMarker() {
    if (!reflection.trim()) {
      setMarkerError("Escreva uma reflexão para este momento.");
      return;
    }
    try {
      await addMarker({
        data: {
          stepKey: item.stepKey,
          contentId: item.videoContentId,
          timestampSeconds: Math.max(0, Math.floor(currentTime)),
          reflection,
        },
      });
      setReflection("");
      setMarking(false);
      await queryClient.invalidateQueries({ queryKey: ["journey-study", item.stepKey] });
    } catch (error) {
      setMarkerError(userErrorMessage(error, "Não foi possível salvar."));
    }
  }

  return (
    <aside className="lesson-notebook" aria-label="Meu Caderno">
      <header className="lesson-notebook__head">
        <div>
          <NotebookPen size={25} />
          <h2>Meu Caderno</h2>
        </div>
        <button
          type="button"
          onClick={() => {
            setTab("markers");
            setMarking(true);
            setMarkerError("");
          }}
          disabled={!(item.mediaUrl || item.resourceType === "r2") || !player.canSeek}
          title={!player.canSeek ? "Este player não oferece marcação de tempo" : undefined}
        >
          <Plus size={17} /> Marcar momento
        </button>
      </header>
      <div className="notebook-editor">
        <textarea
          value={text}
          onChange={(event) => updateText(event.target.value)}
          onBlur={() => void saveLatest.current()}
          placeholder="Anote seus insights desta etapa…"
          aria-label="Anotações privadas da etapa"
          disabled={!ready}
        />
      </div>
      <div className={`notebook-save notebook-save--${saveState}`} role="status">
        <span />
        {saveState === "saving"
          ? "Salvando…"
          : saveState === "saved"
            ? "Salvo automaticamente"
            : saveState === "error"
              ? "Não foi possível salvar agora. Seu texto continua aqui."
              : "Salvamento automático"}
      </div>
      <div className="notebook-tabs" role="tablist">
        <button
          type="button"
          className={tab === "notes" ? "is-active" : ""}
          onClick={() => setTab("notes")}
        >
          Minhas anotações
        </button>
        <button
          type="button"
          className={tab === "markers" ? "is-active" : ""}
          onClick={() => setTab("markers")}
        >
          Meus marcadores ({query.data?.markers.length ?? 0})
        </button>
      </div>
      <div className="notebook-tab-panel">
        {tab === "notes" ? (
          text.trim() ? (
            <p className="notebook-note-preview">{text}</p>
          ) : (
            <p className="notebook-empty">Suas anotações desta aula aparecerão aqui.</p>
          )
        ) : (
          <>
            {marking ? (
              <div className="marker-form">
                <strong>Momento {formatTime(currentTime)}</strong>
                <textarea
                  value={reflection}
                  onChange={(event) => setReflection(event.target.value)}
                  placeholder="O que fez sentido para você neste trecho?"
                />
                {markerError ? <small>{markerError}</small> : null}
                <div>
                  <button type="button" onClick={() => setMarking(false)}>
                    Cancelar
                  </button>
                  <button type="button" className="is-primary" onClick={() => void saveMarker()}>
                    Salvar marcador
                  </button>
                </div>
              </div>
            ) : null}
            {((query.data?.markers ?? []) as JourneyMarker[]).map((marker) => (
              <article className="lesson-marker" key={marker.id}>
                <button
                  type="button"
                  onClick={() => player.seek(marker.timestamp_seconds)}
                  disabled={!player.canSeek}
                >
                  <Play size={14} /> {formatTime(marker.timestamp_seconds)}
                </button>
                <p>{marker.reflection}</p>
              </article>
            ))}
          </>
        )}
      </div>
      <div className="notebook-private">
        <LockKeyhole size={14} /> Privado: somente você pode acessar este caderno.
      </div>
    </aside>
  );
}

export function JourneyContentLessonPage({
  stepKey,
  initialContentId,
  onBack,
  onNavigate,
}: {
  stepKey: string;
  /** Abre direto nesta aula da etapa (ex.: "Continue de onde parou"). */
  initialContentId?: string | null;
  onBack: () => void;
  onNavigate: (stepKey: string) => void;
}) {
  const [selectedVideo, setSelectedVideo] = useState<{ stepKey: string; id: string } | null>(
    initialContentId ? { stepKey, id: initialContentId } : null,
  );
  const contentId = selectedVideo?.stepKey === stepKey ? selectedVideo.id : undefined;
  const load = useServerFn(getJourneyContent);
  const loadStudy = useServerFn(getJourneyStudyState);
  const saveProgress = useServerFn(saveJourneyContentProgress);
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["journey-content", stepKey, contentId],
    queryFn: () => load({ data: { stepKey, ...(contentId ? { contentId } : {}) } }),
    ...liveJourneyQueryOptions,
    // Durante a aula não há consulta periódica: cada atualização recalcula a
    // biblioteca no servidor e, numa rede instável, competia com o vídeo.
    // A aula é atualizada ao concluir, ao voltar para a aba e ao reconectar.
    refetchInterval: false,
    structuralSharing: (before, after) => {
      type Result = Awaited<ReturnType<typeof getJourneyContent>>;
      const old = before as Result | undefined;
      const next = after as Result;
      return old?.enrollmentId === next.enrollmentId
        ? { ...next, item: retainPlaybackUrl(old?.item, next.item) }
        : next;
    },
  });
  const item = query.data?.item;
  const study = useQuery({
    enabled: !!item,
    queryKey: ["journey-study", stepKey, item?.videoContentId],
    queryFn: () =>
      loadStudy({
        data: { stepKey, ...(item?.videoContentId ? { contentId: item.videoContentId } : {}) },
      }),
  });
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState<number | null>(null);
  const [r2Url, setR2Url] = useState<string | null>(null);
  const [r2Error, setR2Error] = useState("");
  const [progressError, setProgressError] = useState("");
  const [r2Loading, setR2Loading] = useState(false);
  const [player, setPlayer] = useState<PlayerController>({ canSeek: false, seek: () => undefined });
  const lastSaved = useRef(0);
  // Fim do vídeo: "Aula concluída" com a próxima começando sozinha em 5 s.
  const [ended, setEnded] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  // Celular: abas Resumo / Caderno / Materiais.
  const [mobileTab, setMobileTab] = useState<"resumo" | "caderno" | "materiais">("resumo");
  const [reflectionAnswer, setReflectionAnswer] = useState("");
  const [reflectionSaved, setReflectionSaved] = useState(false);
  const notebookAppend = useRef<((block: string) => boolean) | null>(null);
  // O tempo exato fica no ref (atualizado pelo player); o estado da tela vai a 1x/s.
  const playbackState = useRef({ seconds: 0, duration: null as number | null });
  playbackState.current.duration = duration;
  const lastUiTime = useRef(0);
  // Cada tentativa pede um novo link do vídeo (o anterior pode ter vencido).
  const [r2Attempt, setR2Attempt] = useState(0);

  useEffect(() => {
    if (!item?.videoContentId) return;
    let token: string | null = null;
    let owner: string | null = null;
    let disposed = false;
    let lastFlush = 0;
    void supabase.auth.getSession().then(({ data }) => {
      if (!disposed) {
        token = data.session?.access_token ?? null;
        owner = data.session?.user.id ?? null;
      }
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (owner && session?.user.id === owner) token = session.access_token;
      else token = null;
    });
    const flush = () => {
      const state = playbackState.current;
      if (!token || !owner || state.seconds <= 0 || Date.now() - lastFlush < 1000) return;
      lastFlush = Date.now();
      void fetch(import.meta.env["VITE_SUPABASE_URL"] + "/functions/v1/rise-backend", {
        method: "POST",
        keepalive: true,
        headers: {
          "Content-Type": "application/json",
          apikey: import.meta.env["VITE_SUPABASE_PUBLISHABLE_KEY"],
          Authorization: "Bearer " + token,
        },
        body: JSON.stringify({
          action: "saveJourneyContentProgress",
          data: {
            stepKey: item.stepKey,
            contentId: item.videoContentId,
            sourceRevision: item.videoRevision,
            currentSeconds: Math.floor(state.seconds),
            durationSeconds: state.duration ? Math.floor(state.duration) : null,
            ended: false,
          },
        }),
      }).catch(() => undefined);
    };
    const hide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hide);
    return () => {
      flush();
      disposed = true;
      listener.subscription.unsubscribe();
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [item?.stepKey, item?.videoContentId, item?.videoRevision]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
    setCurrentTime(0);
    setDuration(null);
    setR2Url(null);
    setR2Error("");
    setEnded(false);
    setCountdown(null);
    setReflectionAnswer("");
    setReflectionSaved(false);
    lastSaved.current = 0;
    lastUiTime.current = 0;
    playbackState.current.seconds = 0;
  }, [stepKey, item?.videoContentId, item?.videoRevision, item?.selectedContentId]);

  const r2Identity = item?.resourceType === "r2" ? (item.videoContentId ?? item.stepKey) : null;
  const r2Revision = item?.videoRevision;
  useEffect(() => {
    if (!r2Identity) return;
    let cancelled = false;
    setR2Loading(true);
    setR2Error("");
    void getR2PlaybackUrl(r2Identity)
      .then((result) => {
        if (!cancelled) setR2Url(result.url);
      })
      .catch((error) => {
        if (!cancelled) setR2Error(userErrorMessage(error, "Não foi possível liberar esta aula."));
      })
      .finally(() => {
        if (!cancelled) setR2Loading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [r2Identity, r2Revision, r2Attempt]);

  async function persistProgress(seconds: number, ended = false) {
    if (!item) return;
    const effectiveDuration = duration ?? (item.durationMinutes ? item.durationMinutes * 60 : null);
    try {
      await saveProgress({
        data: {
          stepKey: item.stepKey,
          contentId: item.videoContentId,
          sourceRevision: item.videoRevision,
          currentSeconds: ended ? Math.ceil(seconds) : Math.floor(seconds),
          durationSeconds: effectiveDuration ? Math.floor(effectiveDuration) : null,
          ended,
        },
      });
      setProgressError("");
      if (ended) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["journey-content-library"] }),
          queryClient.invalidateQueries({ queryKey: ["journey-content", stepKey] }),
          queryClient.invalidateQueries({ queryKey: ["journey-study", stepKey] }),
        ]);
      }
    } catch {
      setProgressError(
        "Não foi possível salvar seu avanço. A reprodução continua; vamos tentar novamente.",
      );
    }
  }

  // Sequência da etapa: aulas e questionários na ordem da equipe.
  const sequence =
    item?.lessons ?? item?.videos?.map((video) => ({ ...video, kind: "video" as const })) ?? [];
  const currentId = item?.selectedContentId ?? item?.videoContentId ?? null;
  const videoIndex = sequence.findIndex((entry) => entry.id === currentId);
  const previousVideo = videoIndex > 0 ? sequence[videoIndex - 1] : undefined;
  const nextVideo = videoIndex >= 0 ? sequence[videoIndex + 1] : undefined;
  const hasNext = !!nextVideo || !!query.data?.next;
  const goNext = () => {
    if (nextVideo) setSelectedVideo({ stepKey, id: nextVideo.id });
    else if (query.data?.next) onNavigate(query.data.next);
  };
  const goNextRef = useRef(goNext);
  goNextRef.current = goNext;
  const videoCount = sequence.length;
  const currentVideo = videoIndex >= 0 ? sequence[videoIndex] : undefined;
  const questionnaireView = !!item?.currentQuestionnaire;
  const sequenceHasQuestionnaires = !!item?.lessons?.some(
    (entry) => entry.kind === "questionnaire",
  );
  // Mesma linguagem do cartão da Jornada: "Aula 1 de 13" conta só aulas.
  const position = sequencePosition(sequence, currentId);
  const shownMinutes = lessonMinutes(duration, item?.durationMinutes);
  const nextLabel = nextVideo
    ? nextVideo.kind === "questionnaire"
      ? "Próximo: questionário"
      : "Próxima aula"
    : "Próxima etapa";

  // Contagem regressiva para a próxima aula (só quando a próxima é da mesma etapa).
  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      setCountdown(null);
      setEnded(false);
      goNextRef.current();
      return;
    }
    const timer = window.setTimeout(() => setCountdown((value) => (value ?? 1) - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [countdown]);

  function handleEnded(seconds: number) {
    void persistProgress(seconds, true);
    setEnded(true);
    setCountdown(nextVideo ? 5 : null);
  }

  function stayAndNote() {
    setCountdown(null);
    setEnded(false);
    setMobileTab("caderno");
    document
      .querySelector(".recorded-lesson .lesson-notebook textarea")
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function saveReflection() {
    const answer = reflectionAnswer.trim();
    if (!answer || !item?.reflectionPrompt) return;
    const saved = notebookAppend.current?.(
      `✦ Para levar para a semana — ${item.reflectionPrompt}\n${answer}`,
    );
    if (saved) {
      setReflectionSaved(true);
      setReflectionAnswer("");
    }
  }

  if (query.isLoading)
    return <main className="inner-page journey-content-state">Carregando conteúdo…</main>;
  // Só troca a aula pela tela de erro quando não há nada carregado. Se uma
  // atualização de fundo falhar (rede instável), a aula e o player continuam.
  if (!item)
    return (
      <main className="inner-page journey-content-state">
        <LockKeyhole size={34} />
        <h1>Não foi possível abrir este conteúdo</h1>
        <p>
          Verifique sua conexão e tente novamente. Se continuar, este conteúdo pode ainda não ter
          sido liberado para você.
        </p>
        <button
          type="button"
          className="button button--primary"
          onClick={() => void query.refetch()}
          disabled={query.isFetching}
        >
          {query.isFetching ? "Tentando…" : "Tentar novamente"}
        </button>
        <button type="button" onClick={onBack}>
          Voltar para Minha jornada
        </button>
      </main>
    );

  if (usesBehavioralAssessment(item))
    return (
      <>
        <RiseAssessmentExperience stepKey={item.stepKey} onBack={onBack} />
        {!!item.questionnaires?.length && (
          <div className="page-width">
            {item.questionnaires.map((questionnaire) => (
              <StageQuestionnaire
                key={questionnaire.id}
                contentId={questionnaire.id}
                questions={questionnaire.questions}
                title={questionnaire.title}
                description={questionnaire.description}
              />
            ))}
          </div>
        )}
      </>
    );

  if (
    (item.format === "questionnaire" || item.format === "form") &&
    !item.questionnaireId &&
    item.questionnaireUrl
  )
    return (
      <main className="inner-page questionnaire-page recorded-background">
        <div className="page-width">
          <button className="recorded-back" type="button" onClick={onBack}>
            <ArrowLeft size={17} /> Minha jornada
          </button>
          <header>
            <span className="eyebrow eyebrow--gold">
              MÊS {item.monthNumber} · {item.pillarName}
            </span>
            <h1>{item.videoTitle || item.title}</h1>
            <p>{item.description}</p>
          </header>
          <iframe
            title={item.title}
            src={item.questionnaireUrl}
            sandbox="allow-forms allow-scripts allow-same-origin allow-popups"
          />
        </div>
      </main>
    );

  return (
    <main className="inner-page recorded-lesson recorded-background">
      <div className="page-width">
        <nav className="lesson-breadcrumb" aria-label="Caminho da aula">
          <button type="button" onClick={onBack}>
            Minha jornada
          </button>
          <span>/</span>
          <span>
            Mês {item.monthNumber} · {item.pillarName}
          </span>
          <span>/</span>
          <strong>{item.title}</strong>
        </nav>
        <header className="recorded-lesson__title">
          <div>
            <span className="eyebrow eyebrow--gold">
              {videoCount > 1 && videoIndex >= 0
                ? `${questionnaireView ? "Questionário" : "Aula"} · ${position.index} de ${position.total}` +
                  (currentVideo?.module ? ` · ${currentVideo.module}` : ` · ${item.title}`)
                : `Mês ${item.monthNumber} · ${item.pillarName}`}
            </span>
            <h1>{item.currentQuestionnaire?.title || item.videoTitle || item.title}</h1>
            <p>
              {item.responsibleName || "Mentoria RISE NOW"}
              {!questionnaireView && shownMinutes ? (
                <>
                  <i /> <Clock3 size={15} /> {shownMinutes} min
                </>
              ) : null}
              <i /> {questionnaireView ? "Questionário" : typeLabel(item)}
            </p>
          </div>
          <div className="recorded-lesson__title-actions">
            {questionnaireView ? (
              <span className={`lesson-status ${currentVideo?.completed ? "is-complete" : ""}`}>
                {currentVideo?.completed ? <CheckCircle2 size={17} /> : <ClipboardList size={15} />}
                {currentVideo?.completed ? "Respondido" : "Para responder"}
              </span>
            ) : (
              <span className={`lesson-status ${study.data?.completed ? "is-complete" : ""}`}>
                {study.data?.completed ? <CheckCircle2 size={17} /> : <Play size={15} />}
                {study.data?.completed ? "Concluída" : "Em andamento"}
              </span>
            )}
            <button
              className="button button--primary lesson-next-button"
              type="button"
              disabled={!hasNext}
              onClick={goNext}
            >
              {nextLabel} <ArrowRight size={17} />
            </button>
          </div>
        </header>
        {videoCount > 1 ? (
          <section className="lesson-stage-progress" aria-label="Progresso da etapa">
            <ol>
              {sequence.map((entry, index) => (
                <li
                  key={entry.id}
                  className={
                    [
                      entry.completed ? "is-done" : index === videoIndex ? "is-current" : "",
                      entry.kind === "questionnaire" ? "is-quiz" : "",
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                >
                  <button
                    type="button"
                    onClick={() => setSelectedVideo({ stepKey, id: entry.id })}
                    aria-label={`${entry.kind === "questionnaire" ? "Questionário" : "Aula"} ${index + 1}: ${entry.title}${entry.completed ? " (concluído)" : index === videoIndex ? " (aberto agora)" : ""}`}
                    aria-current={index === videoIndex ? "step" : undefined}
                    title={`${index + 1}. ${entry.title}`}
                  />
                </li>
              ))}
            </ol>
            <p>
              <span>{sequenceProgressLabel(position)} nesta etapa</span>
              {[...new Set(sequence.map((entry) => entry.module).filter(Boolean))].length ? (
                <span>
                  Módulos:{" "}
                  {[...new Set(sequence.map((entry) => entry.module).filter(Boolean))].join(" · ")}
                </span>
              ) : null}
            </p>
          </section>
        ) : null}
        <div className="recorded-lesson__workspace" data-mobile-tab={mobileTab}>
          <section className="recorded-lesson__main">
            {progressError ? (
              <p className="form-message" role="status">
                {progressError}
              </p>
            ) : null}
            {item.resourceType === "r2" || item.mediaUrl ? (
              <div className="recorded-player">
                {item.resourceType === "r2" && r2Loading ? (
                  <div className="recorded-player__empty">
                    <span className="eyebrow eyebrow--gold">Acesso privado</span>
                    <h2>Preparando sua aula…</h2>
                    <p>A RISE está validando seu acesso ao vídeo no Cloudflare.</p>
                  </div>
                ) : item.resourceType === "r2" && r2Error ? (
                  <div className="recorded-player__empty">
                    <VideoOff size={36} />
                    <span className="eyebrow eyebrow--gold">Acesso indisponível</span>
                    <h2>Não foi possível liberar este vídeo.</h2>
                    <p>{r2Error}</p>
                  </div>
                ) : (item.resourceType === "r2" ? r2Url : item.mediaUrl) ? (
                  <RecordedPlayer
                    key={`${item.stepKey}:${item.videoContentId ?? "legado"}:${item.videoRevision ?? 1}`}
                    url={(item.resourceType === "r2" ? r2Url : item.mediaUrl) ?? ""}
                    initialTime={
                      currentTime > 0
                        ? currentTime
                        : (study.data?.currentSeconds ?? item.currentSeconds)
                    }
                    onEnded={(seconds) => handleEnded(seconds ?? currentTime)}
                    onRetry={
                      item.resourceType === "r2" ? () => setR2Attempt((n) => n + 1) : undefined
                    }
                    onTime={(seconds) => {
                      playbackState.current.seconds = seconds;
                      // A tela só precisa do tempo 1x por segundo; o vídeo dispara ~4x.
                      if (Math.abs(seconds - lastUiTime.current) >= 1) {
                        lastUiTime.current = seconds;
                        setCurrentTime(seconds);
                      }
                      if (seconds - lastSaved.current >= PROGRESS_SAVE_INTERVAL_SECONDS) {
                        lastSaved.current = seconds;
                        void persistProgress(seconds);
                      }
                    }}
                    onDuration={setDuration}
                    onPause={(seconds) => {
                      if (seconds > 0) void persistProgress(seconds);
                    }}
                    onController={setPlayer}
                  />
                ) : (
                  <div className="recorded-player__empty">
                    <VideoOff size={36} />
                    <span className="eyebrow eyebrow--gold">Em breve</span>
                    <h2>Esta gravação ainda não foi publicada.</h2>
                    <p>Nenhum player é simulado enquanto o vídeo não estiver disponível.</p>
                  </div>
                )}
                {ended ? (
                  <div className="lesson-ended" role="status">
                    <span className="lesson-ended__icon">
                      <CheckCircle2 size={30} />
                    </span>
                    <strong>Aula concluída</strong>
                    <span className="lesson-ended__leaf">
                      Uma folha nova se abriu na sua semente 🌱
                    </span>
                    {nextVideo ? (
                      <p>
                        {countdown !== null ? `Próxima em ${countdown} s: ` : "A seguir: "}
                        {nextVideo.title}
                      </p>
                    ) : hasNext ? (
                      <p>Você terminou as aulas desta etapa.</p>
                    ) : (
                      <p>Você chegou à última aula disponível por enquanto.</p>
                    )}
                    <div>
                      {hasNext ? (
                        <button
                          className="button button--primary"
                          type="button"
                          onClick={() => {
                            setCountdown(null);
                            setEnded(false);
                            goNext();
                          }}
                        >
                          {nextVideo ? "Seguir agora" : "Ir para a próxima etapa"}
                        </button>
                      ) : (
                        <button className="button button--primary" type="button" onClick={onBack}>
                          Voltar para Minha jornada
                        </button>
                      )}
                      <button className="button button--glass" type="button" onClick={stayAndNote}>
                        Ficar e anotar
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
            {item.currentQuestionnaire ? (
              <div className="lesson-questionnaire-step lesson-pane--resumo">
                <StageQuestionnaire
                  key={item.currentQuestionnaire.id}
                  contentId={item.currentQuestionnaire.id}
                  questions={item.currentQuestionnaire.questions}
                  title={item.currentQuestionnaire.title}
                  description={item.currentQuestionnaire.description}
                  nextLabel={nextLabel}
                  onNext={hasNext ? goNext : undefined}
                />
              </div>
            ) : null}
            <nav
              className="lesson-mobile-tabs"
              aria-label="Seções da aula"
              style={
                {
                  "--tab-index": ["resumo", "caderno", "materiais"].indexOf(mobileTab),
                } as import("react").CSSProperties
              }
            >
              <span className="lesson-mobile-tabs__pill" aria-hidden="true" />
              {(
                [
                  ["resumo", questionnaireView ? "Questionário" : "Resumo"],
                  ["caderno", "Caderno"],
                  ["materiais", `Materiais (${item.materials.length})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={mobileTab === key}
                  className={mobileTab === key ? "is-active" : undefined}
                  onClick={() => setMobileTab(key)}
                >
                  {label}
                </button>
              ))}
            </nav>
            {questionnaireView ? null : (
              <>
                <section className="lesson-summary lesson-pane--resumo">
                  <h2>
                    <FileText size={22} /> Resumo
                  </h2>
                  <p>{item.summary || item.description}</p>
                </section>
                <section className="lesson-details-grid">
                  <div className="lesson-pane--resumo">
                    <h2>Principais temas</h2>
                    {item.topics.length ? (
                      <ul>
                        {item.topics.map((topic) => (
                          <li key={topic}>
                            <span>✦</span> {topic}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>Os temas serão publicados junto com a aula.</p>
                    )}
                  </div>
                  <div className="lesson-pane--materiais">
                    <h2>Materiais de apoio</h2>
                    {item.materials.length ? (
                      <div className="journey-materials">
                        {item.materials.map((material) => (
                          <a
                            key={material.id}
                            href={material.fileUrl ?? material.url ?? undefined}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <FileText size={18} /> {material.title} <Download size={16} />
                          </a>
                        ))}
                      </div>
                    ) : (
                      <p>Nenhum material vinculado.</p>
                    )}
                  </div>
                </section>
                {item.reflectionPrompt ? (
                  <section className="lesson-reflection lesson-pane--resumo">
                    <span className="eyebrow eyebrow--gold">Para levar para a semana</span>
                    <label htmlFor="lesson-reflection-answer">{item.reflectionPrompt}</label>
                    <textarea
                      id="lesson-reflection-answer"
                      rows={3}
                      value={reflectionAnswer}
                      placeholder="Escreva com suas palavras…"
                      onChange={(event) => {
                        setReflectionAnswer(event.target.value);
                        setReflectionSaved(false);
                      }}
                    />
                    <div>
                      <button
                        className="button button--primary"
                        type="button"
                        disabled={!reflectionAnswer.trim()}
                        onClick={saveReflection}
                      >
                        Salvar no caderno
                      </button>
                      {reflectionSaved ? (
                        <span className="lesson-reflection__saved" role="status">
                          <CheckCircle2 size={15} /> Salvo no seu caderno.
                        </span>
                      ) : (
                        <small>Você pode levar essa resposta para o seu próximo 1:1.</small>
                      )}
                    </div>
                  </section>
                ) : null}
              </>
            )}
            <div className="lesson-pane--resumo lesson-questionnaires">
              {sequenceHasQuestionnaires ? null : item.questionnaires &&
                item.questionnaires.length > 1 ? (
                item.questionnaires.map((questionnaire) => (
                  <StageQuestionnaire
                    key={questionnaire.id}
                    contentId={questionnaire.id}
                    questions={questionnaire.questions}
                    title={questionnaire.title}
                    description={questionnaire.description}
                  />
                ))
              ) : item.questionnaireId && item.questionnaire?.questions?.length ? (
                <StageQuestionnaire
                  contentId={item.questionnaireId}
                  questions={item.questionnaire.questions}
                />
              ) : null}
            </div>
          </section>
          <aside className="recorded-lesson__side">
            {hasNext ? (
              <button className="lesson-up-next" type="button" onClick={goNext}>
                {nextVideo?.coverUrl ? (
                  <img className="lesson-up-next__cover" src={nextVideo.coverUrl} alt="" />
                ) : nextVideo?.kind === "questionnaire" ? (
                  <span className="lesson-up-next__icon" aria-hidden="true">
                    <ClipboardList size={22} />
                  </span>
                ) : null}
                <span>
                  <small>
                    {nextVideo
                      ? nextVideo.kind === "questionnaire"
                        ? "Próximo questionário"
                        : "Próxima aula"
                      : "Próxima etapa"}
                  </small>
                  <strong>
                    {nextVideo?.title ?? query.data?.nextTitle ?? "Continuar a jornada"}
                  </strong>
                  {nextVideo?.durationMinutes ? (
                    <em>
                      <Clock3 size={13} /> {nextVideo.durationMinutes} min
                    </em>
                  ) : null}
                </span>
                <ArrowRight size={20} />
              </button>
            ) : (
              <div className="lesson-up-next is-last">
                <span>
                  <small>Próxima aula</small>
                  <strong>Esta é a última aula disponível por enquanto.</strong>
                </span>
              </div>
            )}
            <div className="lesson-pane--caderno">
              <JourneyNotebook
                key={item.stepKey}
                item={item}
                currentTime={currentTime}
                player={player}
                appendRef={notebookAppend}
              />
            </div>
          </aside>
        </div>
        <footer className="lesson-navigation">
          <button
            type="button"
            disabled={!previousVideo && !query.data?.previous}
            onClick={() =>
              previousVideo
                ? setSelectedVideo({ stepKey, id: previousVideo.id })
                : query.data?.previous && onNavigate(query.data.previous)
            }
          >
            <ArrowLeft size={18} /> Anterior
          </button>
          <button type="button" disabled={!hasNext} onClick={goNext}>
            {nextLabel} <ArrowRight size={18} />
          </button>
        </footer>
      </div>
      <div className="lesson-mobile-bar">
        <button
          type="button"
          className="lesson-mobile-bar__note"
          aria-label="Abrir o caderno"
          onClick={stayAndNote}
        >
          <NotebookPen size={20} />
        </button>
        <button
          className="button button--primary"
          type="button"
          disabled={!hasNext}
          onClick={goNext}
        >
          {nextLabel} <ArrowRight size={18} />
        </button>
      </div>
    </main>
  );
}
