import { useEffect, useState } from "react";

import { useJourneyContentLibrary } from "@/components/journey-content";
import { JourneySprout } from "@/components/journey-sprout";
import { NextMeetingMini } from "@/components/rise-ops";
import { useMyProfile } from "@/components/rise-extras";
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
 * Onda 4 · tela "Hoje": saudação, próximo encontro, progresso com a semente e a
 * pergunta da semana do caderno. Fica logo abaixo do destaque do próximo passo.
 */
export function TodaySummary({
  onAgenda,
  onJourney,
}: {
  onAgenda: () => void;
  onJourney: () => void;
}) {
  const { data: profile } = useMyProfile();
  const firstName = (profile?.display_name || profile?.full_name || "").trim().split(/s+/)[0] ?? "";
  const library = useJourneyContentLibrary(true);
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

  const today = new Date();
  const dateLabel = today.toLocaleDateString("pt-BR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  return (
    <section className="today-summary page-width" aria-label="Seu dia na RISE">
      <p className="today-summary__hello">
        <span className="eyebrow eyebrow--gold">
          {dateLabel.charAt(0).toLocaleUpperCase("pt-BR") + dateLabel.slice(1)} · Mês {month} de 6
        </span>
        <strong>
          {greetingFor(today)}
          {firstName ? `, ${firstName}` : ""}.
        </strong>
      </p>
      <div className="today-summary__grid">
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
        {note ? (
          <article className="today-summary__card today-summary__note">
            <small>Do seu caderno · {note.stageTitle}</small>
            <p>{note.text.length > 150 ? `${note.text.slice(0, 150).trim()}…` : note.text}</p>
          </article>
        ) : null}
      </div>
    </section>
  );
}
