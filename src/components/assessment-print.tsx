import { FileDown } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import type {
  AIAssessmentInterpretation,
  AIAssessmentView,
  CalculatedAssessmentResult,
} from "@/lib/assessment";
import { assessmentPdfTitle } from "@/lib/assessment-pdf";

type PrintResult = Partial<CalculatedAssessmentResult>;
type PrintAttempt = { completed_at?: string | null; assessment_version?: string | null };
type PrintPlan = {
  id: string;
  priority_focus: string;
  objective: string;
  status: string;
  shared_with_mentee: boolean;
};

const PRINT_BODY_CLASS = "is-printing-assessment";
const planStatus: Record<string, string> = {
  draft: "Rascunho",
  agreed: "Acordado",
  in_progress: "Em andamento",
  completed: "Concluído",
};

function formatDate(value?: string | null) {
  if (!value) return "Não informado";
  return new Date(value).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "long",
    year: "numeric",
  });
}

function List({ title, items }: { title: string; items: string[] | undefined }) {
  const clean = (items ?? []).filter(Boolean);
  if (!clean.length) return null;
  return (
    <div className="assessment-print__block">
      <h3>{title}</h3>
      <ul>
        {clean.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Documento único para impressão/PDF, usado só pela equipe. Reúne todas as abas do
 * relatório e as leituras recomendadas. Orientações privadas da mentoria (roteiro de
 * devolutiva, orientações à mentora e evidências de revisão) ficam fora de propósito,
 * para que o arquivo possa ser repassado a quem participa sem expor notas internas.
 */
export function AssessmentPrintDocument({
  name,
  result,
  attempt,
  aiAnalysis,
  plans,
}: {
  name: string;
  result: PrintResult;
  attempt: PrintAttempt;
  aiAnalysis: AIAssessmentView | null;
  plans: PrintPlan[];
}) {
  const ai = (aiAnalysis?.output ?? null) as Partial<AIAssessmentInterpretation> | null;
  // O arquivo pode ser repassado a quem participa: plano não compartilhado fica fora.
  const sharedPlans = plans.filter((p) => p.shared_with_mentee);
  const readings = ai?.recommended_readings ?? [];
  const disc = result.disc;
  return (
    <div className="assessment-print">
      <header className="assessment-print__cover">
        <span>Mapeamento Comportamental RISE</span>
        <h1>{name}</h1>
        <p>
          Aplicação de {formatDate(attempt.completed_at)} · versão{" "}
          {attempt.assessment_version ?? "—"}
        </p>
        {result.summary?.headline ? <strong>{result.summary.headline}</strong> : null}
      </header>

      {disc ? (
        <section>
          <h2>Perfil comportamental</h2>
          <p className="assessment-print__muted">{disc.scaleExplanation}</p>
          <div className="assessment-print__disc">
            {[disc.natural, disc.adapted].map((p) => (
              <article key={p.perspective}>
                <h3>
                  Perfil {p.perspective === "natural" ? "Natural" : "Adaptado"}: {p.label}
                  {p.balanced ? " (equilibrado)" : ""}
                </h3>
                <table>
                  <tbody>
                    {p.factors.map((f) => (
                      <tr key={f.factor}>
                        <th>
                          {f.factor} · {f.name}
                        </th>
                        <td className="assessment-print__barcell">
                          <span className="assessment-print__bar">
                            <i style={{ width: `${f.score}%` }} />
                          </span>
                        </td>
                        <td className="assessment-print__num">{f.score}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {ai?.profile_essence || ai?.summary_for_mentee ? (
        <section>
          <h2>Leitura integrada do perfil</h2>
          {ai.profile_essence ? <p>{ai.profile_essence}</p> : null}
          {ai.summary_for_mentee ? <p>{ai.summary_for_mentee}</p> : null}
        </section>
      ) : null}

      <section>
        <h2>Visão geral</h2>
        {(result.summary?.highlights ?? []).map((line) => (
          <p key={line}>{line}</p>
        ))}
        {result.summary?.relevantDifference ? <p>{result.summary.relevantDifference}</p> : null}
        <List title="Motivadores em destaque" items={result.summary?.strongestMotivations} />
        <List
          title="Pontos fortes observados"
          items={(result.strengths ?? []).map((s) => `${s.name}: ${s.behavior}`)}
        />
        <List title="Forças em contexto" items={ai?.strengths} />
        <List title="Padrões observáveis" items={ai?.behavior_patterns} />
        <List title="Pontos de atenção" items={ai?.attention_points} />
      </section>

      {result.competencies?.length ? (
        <section>
          <h2>Mapeamento · Natural × Adaptado</h2>
          <table className="assessment-print__table">
            <thead>
              <tr>
                <th>Competência</th>
                <th className="assessment-print__num">Natural</th>
                <th className="assessment-print__num">Adaptado</th>
              </tr>
            </thead>
            <tbody>
              {result.competencies.map((c) => (
                <tr key={c.id}>
                  <td>
                    <strong>{c.name}</strong>
                    <small>{c.explanation}</small>
                  </td>
                  <td className="assessment-print__num">{c.natural.toFixed(1)}</td>
                  <td className="assessment-print__num">{c.adapted.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <List title="Leitura do perfil Natural" items={ai?.natural_profile_insights} />
          <List title="Leitura do perfil Adaptado" items={ai?.adapted_profile_insights} />
          <List title="Dinâmica de adaptação" items={ai?.adaptation_dynamics} />
          <List title="Competências em contexto" items={ai?.competencies} />
        </section>
      ) : null}

      {result.leadership?.length ? (
        <section>
          <h2>Liderança</h2>
          <table className="assessment-print__table">
            <tbody>
              {result.leadership.map((l) => (
                <tr key={l.id}>
                  <td>
                    <strong>{l.name}</strong>
                    <small>{l.reading}</small>
                  </td>
                  <td className="assessment-print__num">{l.score.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <List title="Leitura integrada de liderança" items={ai?.leadership_insights} />
          <List title="Eficácia da comunicação" items={ai?.communication_guidance} />
        </section>
      ) : null}

      {result.development?.length ? (
        <section>
          <h2>Pontos a desenvolver</h2>
          {result.development.map((d) => (
            <div className="assessment-print__block" key={d.id}>
              <h3>{d.name}</h3>
              <p>{d.reason}</p>
              <p>
                <strong>Pergunta de reflexão:</strong> {d.reflectionQuestion}
              </p>
              <p>
                <strong>Prática possível:</strong> {d.developmentPractice}
              </p>
            </div>
          ))}
          <List title="Hipóteses de desenvolvimento" items={ai?.development_points} />
          <List title="Plano de ação sugerido" items={ai?.development_recommendations} />
          <List title="Perguntas para a conversa" items={ai?.reflection_questions} />
        </section>
      ) : null}

      {sharedPlans.length ? (
        <section>
          <h2>Plano de desenvolvimento</h2>
          {sharedPlans.map((p) => (
            <div className="assessment-print__block" key={p.id}>
              <h3>
                {p.priority_focus} · {planStatus[p.status] ?? p.status}
              </h3>
              <p>{p.objective}</p>
            </div>
          ))}
        </section>
      ) : null}

      <section className="assessment-print__readings">
        <h2>Leituras recomendadas</h2>
        {readings.length ? (
          readings.map((r) => (
            <div className="assessment-print__block" key={`${r.title}-${r.author}`}>
              <h3>
                {r.title} <small>· {r.author}</small>
              </h3>
              <p>{r.rationale}</p>
              {r.sources.map((s) => (
                <p className="assessment-print__muted" key={s.url}>
                  {s.title}: {s.url}
                </p>
              ))}
            </div>
          ))
        ) : (
          <p className="assessment-print__muted">
            Nenhuma leitura foi validada nesta versão da interpretação.
          </p>
        )}
      </section>

      {result.limitations?.length ? (
        <section>
          <h2>Limites desta leitura</h2>
          {result.limitations.map((line) => (
            <p className="assessment-print__muted" key={line}>
              {line}
            </p>
          ))}
        </section>
      ) : null}

      <footer>
        RISE NOW · documento confidencial · gerado em {formatDate(new Date().toISOString())}
      </footer>
    </div>
  );
}

export function AssessmentPdfButton(props: {
  name: string;
  result: PrintResult;
  attempt: PrintAttempt;
  aiAnalysis: AIAssessmentView | null;
  plans: PrintPlan[];
}) {
  const [printing, setPrinting] = useState(false);

  useEffect(() => {
    if (!printing) return;
    const previousTitle = document.title;
    // O Chrome usa o título da página como nome sugerido do arquivo PDF.
    document.title = assessmentPdfTitle(props.name);
    document.body.classList.add(PRINT_BODY_CLASS);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      document.body.classList.remove(PRINT_BODY_CLASS);
      document.title = previousTitle;
      setPrinting(false);
    };
    window.addEventListener("afterprint", finish, { once: true });
    const frame = window.requestAnimationFrame(() => window.print());
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("afterprint", finish);
      finish();
    };
  }, [printing, props.name]);

  return (
    <>
      <button
        type="button"
        className="assessment-pdf-button"
        disabled={printing}
        onClick={() => setPrinting(true)}
      >
        <FileDown size={17} />
        {printing ? "Preparando PDF…" : "Baixar PDF do mapeamento"}
      </button>
      {printing ? createPortal(<AssessmentPrintDocument {...props} />, document.body) : null}
    </>
  );
}
