import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { ChevronDown } from "lucide-react";
import {
  assignMeetingTranscript,
  ignoreMeetingTranscript,
  listMeetingTranscripts,
  pasteMeetingTranscript,
  scanMeetingTranscriptsNow,
  type MeetingTranscriptRow,
  type TranscriptStatus,
} from "@/lib/transcripts.functions";
import { userErrorMessage } from "@/lib/user-error";

const STATUS_LABEL: Record<TranscriptStatus, string> = {
  nova: "Na fila do resumo",
  resumindo: "Resumindo…",
  resumida: "Resumo pronto",
  sem_mentorada: "Escolha a mentorada",
  ignorada: "Ignorada",
  erro: "Com erro",
};

const dateLabel = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "America/Sao_Paulo",
      })
    : "Data não identificada";

function SummaryView({ row }: { row: MeetingTranscriptRow }) {
  const s = row.summary;
  if (!s) return null;
  const list = (title: string, items: string[]) =>
    items.length ? (
      <div>
        <strong>{title}</strong>
        <ul>
          {items.map((item, index) => (
            <li key={`${title}-${index}`}>{item}</li>
          ))}
        </ul>
      </div>
    ) : null;
  const withDue = (items: Array<{ titulo: string; prazo: string | null }>) =>
    items.map((item) =>
      item.prazo
        ? `${item.titulo} (até ${item.prazo.split("-").reverse().join("/")})`
        : item.titulo,
    );
  return (
    <div className="transcripts-card__summary">
      {s.discutido && <p>{s.discutido}</p>}
      {list("Decisões", s.decisoes)}
      {list("Combinados da mentorada", withDue(s.combinados_mentorada))}
      {list("Combinados da equipe", withDue(s.combinados_equipe))}
      {list("Próximos passos", s.proximos_passos)}
      {s.feito_na_plataforma && (
        <p>
          <strong>Na plataforma: </strong>
          {s.feito_na_plataforma}
        </p>
      )}
    </div>
  );
}

/** Caixa "Gravações do 1:1" na Agenda da equipe. Nada aqui aparece para a mentorada. */
export function MeetingTranscriptsCard() {
  const qc = useQueryClient();
  const listFn = useServerFn(listMeetingTranscripts);
  const scanFn = useServerFn(scanMeetingTranscriptsNow);
  const pasteFn = useServerFn(pasteMeetingTranscript);
  const assignFn = useServerFn(assignMeetingTranscript);
  const ignoreFn = useServerFn(ignoreMeetingTranscript);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [pasting, setPasting] = useState(false);
  const [pasteMentee, setPasteMentee] = useState("");
  const [pasteDate, setPasteDate] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [choice, setChoice] = useState<Record<string, string>>({});
  const query = useQuery({
    queryKey: ["meeting-transcripts"],
    queryFn: () => listFn(),
    enabled: expanded,
    staleTime: 30_000,
    retry: false,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["meeting-transcripts"] });

  async function run(action: () => Promise<unknown>, done: string, fallback: string) {
    setBusy(true);
    setMessage("");
    try {
      await action();
      await refresh();
      setMessage(done);
    } catch (error) {
      setMessage(userErrorMessage(error, fallback));
    } finally {
      setBusy(false);
    }
  }

  async function scanNow() {
    setBusy(true);
    setMessage("");
    try {
      const result = await scanFn();
      await refresh();
      const errors = result.scan.contas.filter((item) => item.erro);
      const novas = result.scan.contas.reduce((total, item) => total + (item.novas ?? 0), 0);
      setMessage(
        !result.scan.contas.length
          ? "Nenhuma mentora conectou o Google Drive ainda (Conteúdos › Vídeos privados do Google Drive)."
          : errors.length
            ? `${errors.map((item) => `${item.mentora}: ${item.erro}`).join(" · ")}`
            : `${novas} gravação(ões) nova(s). Os resumos ficam prontos em alguns minutos.`,
      );
    } catch (error) {
      setMessage(userErrorMessage(error, "Não foi possível ler o Drive agora."));
    } finally {
      setBusy(false);
    }
  }

  const data = query.data;
  const pending = (data?.transcripts ?? []).filter(
    (row) => row.status === "sem_mentorada" || row.status === "erro",
  );
  const others = (data?.transcripts ?? []).filter(
    (row) => row.status !== "sem_mentorada" && row.status !== "erro",
  );

  return (
    <details
      className="admin-card drive-connection transcripts-card"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        <strong>Gravações do 1:1</strong>
        <span>
          {pending.length ? `${pending.length} para revisar` : "Resumos dos encontros"}
          <ChevronDown size={18} aria-hidden="true" />
        </span>
      </summary>
      <div className="drive-connection__body">
        <p>
          A RISE lê as transcrições do Meet no Google Drive de cada mentora, liga cada uma ao 1:1
          pelo horário e prepara um resumo para a equipe. Só a equipe vê. Para entrar na leitura, a
          mentora conecta o Google Drive em Conteúdos e liga a transcrição no Meet.
        </p>
        {query.isError && (
          <p role="alert">
            Não foi possível carregar as gravações.{" "}
            <button type="button" onClick={() => void query.refetch()}>
              Tentar novamente
            </button>
          </p>
        )}
        <div className="drive-connection__actions">
          <button
            type="button"
            className="button button--gold"
            disabled={busy}
            onClick={() => void scanNow()}
          >
            {busy ? "Aguarde…" : "Buscar agora"}
          </button>
          <button
            type="button"
            className="button button--glass"
            disabled={busy}
            onClick={() => setPasting((value) => !value)}
          >
            Colar transcrição
          </button>
          <small>
            Última leitura: {data?.lastScanAt ? dateLabel(data.lastScanAt) : "ainda não houve"}
          </small>
        </div>

        {pasting && (
          <form
            className="transcripts-card__paste"
            onSubmit={(event) => {
              event.preventDefault();
              void run(
                async () => {
                  await pasteFn({
                    data: {
                      enrollmentId: pasteMentee,
                      text: pasteText,
                      ...(pasteDate ? { recordedAt: new Date(pasteDate).toISOString() } : {}),
                    },
                  });
                  setPasteText("");
                  setPasting(false);
                },
                "Transcrição recebida. O resumo fica pronto em alguns minutos.",
                "Não foi possível guardar a transcrição.",
              );
            }}
          >
            <label>
              Mentorada
              <select
                required
                value={pasteMentee}
                onChange={(event) => setPasteMentee(event.target.value)}
              >
                <option value="">Escolha…</option>
                {(data?.mentees ?? []).map((mentee) => (
                  <option key={mentee.enrollmentId} value={mentee.enrollmentId}>
                    {mentee.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Data e hora do encontro
              <input
                type="datetime-local"
                value={pasteDate}
                onChange={(event) => setPasteDate(event.target.value)}
              />
            </label>
            <label>
              Transcrição
              <textarea
                required
                rows={8}
                value={pasteText}
                onChange={(event) => setPasteText(event.target.value)}
              />
            </label>
            <button type="submit" className="button button--gold" disabled={busy}>
              Guardar e resumir
            </button>
          </form>
        )}

        {query.isLoading && <p role="status">Carregando gravações…</p>}

        {!!pending.length && (
          <ul className="drive-connection__videos">
            {pending.map((row) => (
              <li key={row.id}>
                <div>
                  <strong>{row.title || "Transcrição"}</strong>
                  <span>
                    {dateLabel(row.recordedAt)}
                    {row.mentorName ? ` · Drive de ${row.mentorName}` : ""}
                  </span>
                  <small>{row.note ?? STATUS_LABEL[row.status]}</small>
                </div>
                <div className="transcripts-card__assign">
                  <select
                    aria-label="Mentorada do encontro"
                    value={choice[row.id] ?? ""}
                    onChange={(event) =>
                      setChoice((current) => ({ ...current, [row.id]: event.target.value }))
                    }
                  >
                    <option value="">Escolha a mentorada…</option>
                    {(data?.mentees ?? []).map((mentee) => (
                      <option key={mentee.enrollmentId} value={mentee.enrollmentId}>
                        {mentee.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="button button--gold"
                    disabled={busy || !choice[row.id]}
                    onClick={() =>
                      void run(
                        () =>
                          assignFn({ data: { id: row.id, enrollmentId: choice[row.id] ?? "" } }),
                        "Mentorada escolhida. O resumo fica pronto em alguns minutos.",
                        "Não foi possível ligar a gravação.",
                      )
                    }
                  >
                    Resumir
                  </button>
                  <button
                    type="button"
                    className="button button--glass"
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () => ignoreFn({ data: { id: row.id } }),
                        "Gravação ignorada.",
                        "Não foi possível ignorar a gravação.",
                      )
                    }
                  >
                    Ignorar
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {!!others.length && (
          <ul className="drive-connection__videos">
            {others.map((row) => (
              <li key={row.id}>
                <div>
                  <strong>{row.menteeName ?? row.title ?? "Encontro"}</strong>
                  <span>
                    {dateLabel(row.recordedAt)}
                    {row.mentorName ? ` · ${row.mentorName}` : ""}
                  </span>
                  <small>{STATUS_LABEL[row.status]}</small>
                  {row.status === "resumida" && (
                    <details className="transcripts-card__details">
                      <summary>Ver resumo</summary>
                      <SummaryView row={row} />
                    </details>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        {data && !data.transcripts.length && (
          <p>Nenhuma gravação ainda. Depois de cada 1:1, a leitura acontece sozinha.</p>
        )}
        {message && <p role="status">{message}</p>}
      </div>
    </details>
  );
}
