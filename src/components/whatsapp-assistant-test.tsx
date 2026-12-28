import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import {
  listWhatsAppContacts,
  testAssistant,
  type AssistantAnswer,
  type AssistantTurn,
} from "@/lib/whatsapp.functions";
import { userErrorMessage } from "@/lib/user-error";

type Kind = "mentorada" | "equipe" | "desconhecido";

const kindLabels: Record<Kind, string> = {
  mentorada: "Mentorada (com cadastro)",
  equipe: "Equipe RISE",
  desconhecido: "Contato sem cadastro",
};

const actionLabels: Record<string, string> = {
  nenhuma: "Nenhuma",
  ver_horarios: "Ver horários livres",
  marcar: "Marcar 1:1",
  remarcar: "Remarcar 1:1",
  cancelar: "Cancelar 1:1",
};

/** Assistente, Fase A (plano de 22/12): a equipe conversa como se fosse a pessoa e vê a resposta. */
export function WhatsAppAssistantTest() {
  const contacts = useQuery({
    queryKey: ["whatsapp-contacts"],
    queryFn: () => listWhatsAppContacts(),
  });
  const [kind, setKind] = useState<Kind>("mentorada");
  const [userId, setUserId] = useState("");
  const [aboutId, setAboutId] = useState("");
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<AssistantTurn[]>([]);
  const [last, setLast] = useState<AssistantAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const people = contacts.data?.contacts ?? [];
  const mentees = people.filter((person) => person.audience === "participante");
  const staff = people.filter((person) => person.audience === "mentora");
  const ready = !busy && text.trim().length > 0 && (kind === "desconhecido" || userId !== "");

  function reset(nextKind = kind) {
    setKind(nextKind);
    setUserId("");
    setAboutId("");
    setTurns([]);
    setLast(null);
    setMessage("");
  }

  async function send() {
    const conversation: AssistantTurn[] = [...turns, { papel: "pessoa", texto: text.trim() }];
    setBusy(true);
    setMessage("");
    try {
      const answer = await testAssistant({
        data: {
          tipo: kind,
          mensagens: conversation,
          ...(kind === "desconhecido" ? {} : { userId }),
          ...(kind === "equipe" && aboutId ? { sobreUserId: aboutId } : {}),
        },
      });
      setTurns([...conversation, { papel: "assistente", texto: answer.resposta }]);
      setLast(answer);
      setText("");
    } catch (error) {
      setMessage(userErrorMessage(error, "Não foi possível testar a assistente agora."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="whatsapp-contacts-panel">
      <summary className="whatsapp-contacts-panel__summary">
        <span>
          <h2>Assistente · Testar</h2>
          <span className="whatsapp-muted">
            Escreva como se fosse a pessoa e veja a resposta. Nada é enviado nem marcado.
          </span>
        </span>
        <span className="whatsapp-contact__action">
          <span className="when-closed">Abrir</span>
          <span className="when-open">Recolher</span>
          <ChevronDown size={20} aria-hidden="true" />
        </span>
      </summary>
      <div className="whatsapp-contacts-panel__body ops-form assistant-test">
        <label className="ops-field">
          <span>Quem está escrevendo</span>
          <select value={kind} onChange={(event) => reset(event.target.value as Kind)}>
            {(Object.keys(kindLabels) as Kind[]).map((key) => (
              <option key={key} value={key}>
                {kindLabels[key]}
              </option>
            ))}
          </select>
        </label>
        {kind !== "desconhecido" ? (
          <label className="ops-field">
            <span>{kind === "mentorada" ? "Mentorada" : "Pessoa da equipe"}</span>
            <select
              value={userId}
              onChange={(event) => {
                setUserId(event.target.value);
                setTurns([]);
                setLast(null);
              }}
            >
              <option value="">Escolha…</option>
              {(kind === "mentorada" ? mentees : staff).map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name} · {person.email}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {kind === "equipe" ? (
          <label className="ops-field">
            <span>Sobre qual mentorada (opcional)</span>
            <select value={aboutId} onChange={(event) => setAboutId(event.target.value)}>
              <option value="">Nenhuma</option>
              {mentees.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name} · {person.email}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        {turns.length ? (
          <ol className="assistant-test__chat" aria-label="Conversa de teste">
            {turns.map((turn, index) => (
              <li key={index} className={`assistant-test__bubble is-${turn.papel}`}>
                <small>{turn.papel === "pessoa" ? "Pessoa" : "Assistente"}</small>
                <span>{turn.texto}</span>
              </li>
            ))}
          </ol>
        ) : null}

        {last ? (
          <dl className="assistant-test__meta">
            <div>
              <dt>Intenção</dt>
              <dd>{last.intencao}</dd>
            </div>
            <div>
              <dt>Passa para a Ana</dt>
              <dd>{last.precisaAna ? "Sim" : "Não"}</dd>
            </div>
            <div>
              <dt>Item da base</dt>
              <dd>{last.itemBase ?? "—"}</dd>
            </div>
            <div>
              <dt>Ação na agenda</dt>
              <dd>
                {actionLabels[last.acao.tipo] ?? last.acao.tipo}
                {last.acao.tipo !== "nenhuma"
                  ? last.acao.confirmado
                    ? " · a pessoa disse sim (no WhatsApp, a central executaria agora)"
                    : " · ainda pede o sim da pessoa"
                  : ""}
              </dd>
            </div>
            {last.motivo ? (
              <div>
                <dt>Motivo</dt>
                <dd>{last.motivo}</dd>
              </div>
            ) : null}
            {last.travas.length ? (
              <div>
                <dt>Travas aplicadas</dt>
                <dd>{last.travas.join(" · ")}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
        {last ? (
          <details className="assistant-test__facts">
            <summary>Dados que a assistente usou</summary>
            <pre>{JSON.stringify(last.fatos, null, 2)}</pre>
          </details>
        ) : null}

        <label className="ops-field">
          <span>Mensagem da pessoa</span>
          <textarea
            rows={3}
            maxLength={1200}
            value={text}
            disabled={busy}
            onChange={(event) => setText(event.target.value)}
            placeholder="Ex.: Quero marcar meu 1:1"
          />
        </label>
        <div className="assistant-test__buttons">
          <button
            type="button"
            className="button button--primary"
            disabled={!ready}
            onClick={() => void send()}
          >
            {busy ? "Pensando…" : "Enviar"}
          </button>
          <button
            type="button"
            className="button button--glass"
            disabled={busy || !turns.length}
            onClick={() => {
              setTurns([]);
              setLast(null);
              setMessage("");
            }}
          >
            Nova conversa
          </button>
        </div>
        {message ? (
          <p className="form-message" role="status">
            {message}
          </p>
        ) : null}
      </div>
    </details>
  );
}
