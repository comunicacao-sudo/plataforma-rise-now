import { useEffect, useState } from "react";

import { useJourneyContentLibrary } from "@/components/journey-content";
import { JourneySprout } from "@/components/journey-sprout";
import { NextMeetingMini } from "@/components/rise-ops";
import { Rise90TodayCard, useMyProfile } from "@/components/rise-extras";
import { statusLabels, type TrailDeliverable } from "@/components/rise-trail";
import { SPROUT_PHASE_LABEL, sproutStage } from "@/lib/sprout-stage";

/** "Bom dia" até 12h, "Boa tarde" até 18h, depois "Boa noite". */
export function greetingFor(date: Date) {
  const h = date.getHours();
  return h < 12 ? "Bom dia" : h < 18 ? "Boa tarde" : "Boa noite";
}

/** Contador que sobe até o valor (uma vez); sem animação para quem prefere movimento reduzido. */
function useCountUp(target: number, ms = 1100) {
  const [value, setValue] = useState(target);
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || target <= 0) {
      setValue(target);
      return;
    }
    let frame = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / ms);
      setValue(Math.round(target * (1 - Math.pow(1 - p, 3))));
      if (p < 1) frame = requestAnimationFrame(step);
    };
    setValue(0);
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, ms]);
  return value;
}

/**
 * Feedback da Ana (29/11): a saudação e a data são a primeira coisa da tela Hoje,
 * acima da pendência do mês.
 */
export function TodayGreeting() {
  const { data: profile } = useMyProfile();
  const firstName =
    (profile?.display_name || profile?.full_name || "").trim().split(/\s+/)[0] ?? "";
  const library = useJourneyContentLibrary(true);
  const month = library.data?.currentMonth ?? 1;
  const today = new Date();
  const dateLabel = today.toLocaleDateString("pt-BR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  return (
    <header className="today-greeting page-width">
      <p className="today-summary__hello">
        <span className="eyebrow eyebrow--gold">
          {dateLabel.charAt(0).toLocaleUpperCase("pt-BR") + dateLabel.slice(1)} · Mês {month} de 6
        </span>
        <strong>
          {greetingFor(today)}
          {firstName ? `, ${firstName}` : ""}.
        </strong>
      </p>
    </header>
  );
}

/**
 * Onda 4 · tela "Hoje": saudação, próximo encontro, progresso com a semente e a
 * pergunta da semana do caderno. Fica logo abaixo do destaque do próximo passo.
 */
export function TodaySummary({
  onAgenda,
  onJourney,
  onMentors,
  onOpenLesson,
  deliverable,
  enrollmentId = null,
  onRise90,
}: {
  onAgenda: () => void;
  onJourney: () => void;
  onMentors: () => void;
  onOpenLesson: (stepKey: string, contentId?: string | null) => void;
  deliverable: TrailDeliverable | null;
  /** Matrícula da participante: mostra o quadro "Seu RISE 90". */
  enrollmentId?: string | null;
  onRise90?: () => void;
}) {
  const library = useJourneyContentLibrary(true);
  const resume = library.data?.resume ?? null;
  // Teste de uso (28/11): entregas ficavam 4 telas abaixo na Jornada.
  const openDeliverables = () => {
    onJourney();
    // A Jornada carrega em partes: só rola quando a página parar de crescer.
    let tries = 0;
    let lastHeight = 0;
    let stable = 0;
    const seek = () => {
      const target = document.getElementById("minhas-entregas");
      const height = document.body.scrollHeight;
      stable = target && height === lastHeight ? stable + 1 : 0;
      lastHeight = height;
      if (target && stable >= 3) target.scrollIntoView({ behavior: "smooth", block: "start" });
      else if (tries++ < 60) window.setTimeout(seek, 200);
      else target?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    window.setTimeout(seek, 200);
  };
  const items = library.data?.items ?? [];
  const total = items.length;
  const done = items.filter((item) => item.completed).length;
  const month = library.data?.currentMonth ?? 1;
  const stage = sproutStage(null, month);
  const shown = useCountUp(done);
  const note = library.data?.recentNotes?.find((entry) => entry.kind === "note" && entry.text);
  const pct = total ? done / total : 0;
  const circumference = 2 * Math.PI * 28;
  const [ring, setRing] = useState(circumference);
  useEffect(() => {
    const id = requestAnimationFrame(() => setRing(circumference * (1 - pct)));
    return () => cancelAnimationFrame(id);
  }, [pct, circumference]);

  return (
    <section className="today-summary page-width" aria-label="Seu dia na RISE">
      <div className="today-summary__grid">
        {resume ? (
          <button
            type="button"
            className="today-summary__card today-summary__resume"
            onClick={() => onOpenLesson(resume.stepKey, resume.contentId)}
          >
            <small>
              {resume.currentSeconds > 0 ? "Continue de onde parou" : "Sua próxima aula"}
            </small>
            <b>{resume.title}</b>
            <span>
              Aula {resume.index} de {resume.total} · {resume.stageTitle}
            </span>
            <span className="today-summary__cta">
              {resume.currentSeconds > 0
                ? `Continuar de ${String(Math.floor(resume.currentSeconds / 60)).padStart(2, "0")}:${String(Math.floor(resume.currentSeconds % 60)).padStart(2, "0")}`
                : "Assistir à aula"}{" "}
              →
            </span>
          </button>
        ) : null}
        <button
          type="button"
          className="today-summary__card today-summary__progress"
          onClick={onJourney}
          aria-label={`Sua jornada: ${done} de ${total} etapas. Abrir Minha jornada`}
        >
          <svg className="today-summary__ring" viewBox="0 0 64 64" aria-hidden="true">
            <circle className="today-summary__ring-track" cx="32" cy="32" r="28" />
            <circle
              className="today-summary__ring-fill"
              cx="32"
              cy="32"
              r="28"
              strokeDasharray={circumference}
              strokeDashoffset={ring}
            />
          </svg>
          <span>
            <small>Sua jornada</small>
            <b>
              <span className="today-summary__count">{shown}</span> de {total} etapas
            </b>
            <em>{SPROUT_PHASE_LABEL[stage]}</em>
          </span>
          <JourneySprout stage={stage} size={84} />
        </button>
        <div className="today-summary__meeting">
          <NextMeetingMini onAgenda={onAgenda} />
        </div>
        {enrollmentId && onRise90 ? (
          <Rise90TodayCard enrollmentId={enrollmentId} onOpen={onRise90} />
        ) : null}
        {note ? (
          <article className="today-summary__card today-summary__note">
            <small>Do seu caderno · {note.stageTitle}</small>
            <p>{note.text.length > 150 ? `${note.text.slice(0, 150).trim()}…` : note.text}</p>
          </article>
        ) : null}
        {deliverable ? (
          <button
            type="button"
            className="today-summary__card today-summary__deliverable"
            onClick={openDeliverables}
          >
            <small>Entrega do mês · {statusLabels[deliverable.status]}</small>
            <b>{deliverable.title}</b>
            <span className="today-summary__cta">
              {deliverable.feedback
                ? "Ver o retorno da mentora"
                : deliverable.status === "nao_iniciada"
                  ? "Começar a entrega"
                  : deliverable.status === "em_andamento"
                    ? "Continuar o rascunho"
                    : "Ver a entrega"}{" "}
              →
            </span>
          </button>
        ) : null}
      </div>
      <nav className="today-summary__shortcuts" aria-label="Atalhos">
        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event("rise:open-assessment"))}
        >
          Meu mapeamento
        </button>
        <button type="button" onClick={openDeliverables}>
          Minhas entregas
        </button>
        <button type="button" onClick={onMentors}>
          Falar com a mentora
        </button>
      </nav>
    </section>
  );
}
