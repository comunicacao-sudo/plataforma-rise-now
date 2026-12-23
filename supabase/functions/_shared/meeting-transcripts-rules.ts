/**
 * Regras puras das gravações do 1:1 (plano 2026-12-22-plataforma-rise-gravacoes-1a1-devolutiva, Fase 1).
 * Sem banco e sem rede: usadas pelo rise-cron e pelo rise-backend e testadas em
 * src/lib/meeting-transcripts-rules.test.ts. O fluxo com Drive e banco fica em
 * _shared/meeting-transcripts.ts.
 */

/** Busca no Drive só a partir daqui (início da Turma 1). */
export const TRANSCRIPT_SINCE = "2026-10-01T00:00:00Z";
/** Folga em volta do horário do encontro para ligar a gravação a ele. */
export const MATCH_MARGIN_MS = 30 * 60_000;
/** O Meet leva alguns minutos para pôr a transcrição no Drive depois que a reunião acaba. */
export const SCAN_AFTER_END_MS = 15 * 60_000;
/** Passado esse prazo sem arquivo, o 1:1 deixa de disparar leitura (vira "Colar transcrição"). */
export const SCAN_GIVE_UP_MS = 3 * 24 * 60 * 60_000;
/** Com 1:1 esperando transcrição, lê o Drive de novo a cada 30 min. */
export const SCAN_EVERY_MS = 30 * 60_000;
export const MAX_FILES_PER_SCAN = 200;
export const MAX_TRANSCRIPT_CHARS = 200_000;
export const MIN_TRANSCRIPT_CHARS = 200;
export const MAX_SUMMARY_ATTEMPTS = 3;
/** Resumos iniciados por rodada do cron. */
export const SUMMARIES_PER_RUN = 3;

export const TRANSCRIPT_STATUSES = [
  "nova",
  "resumindo",
  "resumida",
  "sem_mentorada",
  "ignorada",
  "erro",
] as const;
export type TranscriptStatus = (typeof TRANSCRIPT_STATUSES)[number];

/** Nome de arquivo do Drive que parece transcrição ou anotação do Meet (pt-BR e inglês). */
export function isTranscriptName(name: string) {
  return /transcri|anota[cç][oõ]es do gemini|notes by gemini/i.test(name);
}

/**
 * Título que é da RISE (Ana, 23/12): "RISE" em qualquer posição ou "Mapa de Clareza".
 * Arquivo sem isso só entra se o horário bater com um 1:1 marcado na plataforma;
 * reuniões de outros negócios no Drive da mentora nunca são abertas nem guardadas.
 */
export function isRiseTranscriptName(name: string) {
  return /\brise\b|mapa de clareza/i.test(name);
}

/** Consulta do Drive (files.list) para as transcrições e anotações do Meet desde uma data. */
export function driveQuery(since: string) {
  return [
    "mimeType = 'application/vnd.google-apps.document'",
    "trashed = false",
    `modifiedTime > '${since}'`,
    "(name contains 'Transcri' or name contains 'transcri' or name contains 'Anotações' or name contains 'Notes by Gemini')",
  ].join(" and ");
}

/**
 * Data da reunião a partir do nome que o Meet dá ao arquivo, por exemplo
 * "RISE NOW · Consolidação – 2026/12/22 14:00 GMT-03:00 – Transcrição". Sem data no nome: null.
 */
export function recordedAtFromName(name: string): Date | null {
  const match =
    /(\d{4})\/(\d{2})\/(\d{2})\s+(\d{1,2}):(\d{2})(?:\s*GMT([+-]\d{1,2})(?::?(\d{2}))?)?/.exec(
      name,
    );
  if (!match) return null;
  const [, y, mo, d, h, mi, tzh, tzm] = match;
  const offsetHours = tzh === undefined ? -3 : Number(tzh);
  const sign = offsetHours < 0 || tzh?.startsWith("-") ? -1 : 1;
  const offsetMinutes = (Math.abs(offsetHours) * 60 + Number(tzm ?? 0)) * sign;
  const utc =
    Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi)) - offsetMinutes * 60_000;
  const date = new Date(utc);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Limpa o texto exportado do Docs: sem BOM, sem espaços sobrando, com limite de tamanho. */
export function cleanTranscriptText(raw: string) {
  const text = raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text.length > MAX_TRANSCRIPT_CHARS
    ? `${text.slice(0, MAX_TRANSCRIPT_CHARS)}\n[…transcrição cortada no limite]`
    : text;
}

export type MeetingCandidate = {
  id: string;
  kind: "individual" | "grupo";
  enrollmentId: string | null;
  startsAt: Date;
  endsAt: Date;
};

export type MatchResult =
  | { kind: "um_a_um"; meetingId: string; enrollmentId: string }
  | { kind: "coletivo"; meetingId: string }
  | { kind: "nenhum" };

/**
 * Liga a gravação ao encontro que estava acontecendo (folga de 30 min de cada lado). Mais de um
 * encontro na janela: vale o de início mais próximo. 1:1 sem mentorada ligada conta como "nenhum"
 * (a equipe escolhe). Nunca adivinha pelo nome do arquivo.
 */
export function matchTranscript(
  recordedAt: Date | null,
  candidates: MeetingCandidate[],
): MatchResult {
  if (!recordedAt) return { kind: "nenhum" };
  const at = recordedAt.getTime();
  const inside = candidates
    .filter(
      (item) =>
        at >= item.startsAt.getTime() - MATCH_MARGIN_MS &&
        at <= item.endsAt.getTime() + MATCH_MARGIN_MS,
    )
    .sort((a, b) => Math.abs(a.startsAt.getTime() - at) - Math.abs(b.startsAt.getTime() - at));
  const best = inside[0];
  if (!best) return { kind: "nenhum" };
  if (best.kind === "grupo") return { kind: "coletivo", meetingId: best.id };
  return best.enrollmentId
    ? { kind: "um_a_um", meetingId: best.id, enrollmentId: best.enrollmentId }
    : { kind: "nenhum" };
}

/** Do resultado da ligação para o que se grava na linha da transcrição. */
export function placementFromMatch(recordedAt: Date | null, match: MatchResult) {
  if (!recordedAt)
    return {
      status: "sem_mentorada" as TranscriptStatus,
      meetingId: null,
      enrollmentId: null,
      note: "Data da reunião não encontrada no nome do arquivo: escolha a mentorada.",
    };
  if (match.kind === "um_a_um")
    return {
      status: "nova" as TranscriptStatus,
      meetingId: match.meetingId,
      enrollmentId: match.enrollmentId,
      note: null,
    };
  if (match.kind === "coletivo")
    return {
      status: "ignorada" as TranscriptStatus,
      meetingId: match.meetingId,
      enrollmentId: null,
      note: "Encontro coletivo: não vira resumo de uma mentorada.",
    };
  return {
    status: "sem_mentorada" as TranscriptStatus,
    meetingId: null,
    enrollmentId: null,
    note: "Nenhum 1:1 da plataforma nesse horário: escolha a mentorada.",
  };
}

/* ───────────── Retrato do período na plataforma ───────────── */

export type PlatformActivity = {
  stepsCompleted: Array<{ title: string; completedAt: string }>;
  submissions: Array<{ title: string; status: string; updatedAt: string }>;
  rise90Checkins: Array<{ createdAt: string; mood: string | null; nextStep: string | null }>;
};

/** Texto curto e ordenado do que a mentorada fez na plataforma entre o 1:1 anterior e este. */
export function platformSnapshot(activity: PlatformActivity, since: Date | null, until: Date) {
  const inRange = (iso: string) => {
    const at = Date.parse(iso);
    return Number.isFinite(at) && at <= until.getTime() && (!since || at > since.getTime());
  };
  const day = (iso: string) => iso.slice(0, 10);
  const steps = activity.stepsCompleted
    .filter((item) => inRange(item.completedAt))
    .sort((a, b) => a.completedAt.localeCompare(b.completedAt))
    .map((item) => `${day(item.completedAt)}: concluiu "${item.title}"`);
  const submissions = activity.submissions
    .filter((item) => inRange(item.updatedAt))
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
    .map((item) => `${day(item.updatedAt)}: entrega "${item.title}" (${item.status})`);
  const checkins = activity.rise90Checkins
    .filter((item) => inRange(item.createdAt))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(
      (item) =>
        `${day(item.createdAt)}: check-in do RISE 90${item.mood ? ` (${item.mood})` : ""}${
          item.nextStep ? `, próximo passo: ${item.nextStep.slice(0, 200)}` : ""
        }`,
    );
  return {
    desde: since ? since.toISOString().slice(0, 10) : null,
    ate: until.toISOString().slice(0, 10),
    etapas_concluidas: steps,
    entregas: submissions,
    checkins_rise90: checkins,
    vazio: !steps.length && !submissions.length && !checkins.length,
  };
}

/* ───────────── Resumo (saída da IA) ───────────── */

export type CommitmentItem = { titulo: string; prazo: string | null };

export type TranscriptSummary = {
  discutido: string;
  decisoes: string[];
  combinados_mentorada: CommitmentItem[];
  combinados_equipe: CommitmentItem[];
  proximos_passos: string[];
  feito_na_plataforma: string;
};

const ITEM = {
  type: "object",
  additionalProperties: false,
  required: ["titulo", "prazo"],
  properties: {
    titulo: {
      type: "string",
      description: "Ação concreta, começando por verbo, até 120 caracteres.",
    },
    prazo: {
      type: ["string", "null"],
      description: "AAAA-MM-DD se um prazo foi dito na reunião; senão null.",
    },
  },
};

export const TRANSCRIPT_SCHEMA_NAME = "resumo_1a1_rise";

export const TRANSCRIPT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "discutido",
    "decisoes",
    "combinados_mentorada",
    "combinados_equipe",
    "proximos_passos",
    "feito_na_plataforma",
  ],
  properties: {
    discutido: {
      type: "string",
      description: "O que foi conversado no 1:1, em 3 a 6 frases, falando da mentorada.",
    },
    decisoes: {
      type: "array",
      items: { type: "string" },
      description: "Decisões e viradas da mentorada a partir desta conversa.",
    },
    combinados_mentorada: {
      type: "array",
      items: ITEM,
      description: "O que a mentorada ficou de fazer.",
    },
    combinados_equipe: {
      type: "array",
      items: ITEM,
      description: "O que a mentora ou a equipe RISE ficou de fazer ou enviar.",
    },
    proximos_passos: {
      type: "array",
      items: { type: "string" },
      description: "Próximos passos da jornada combinados para o período seguinte.",
    },
    feito_na_plataforma: {
      type: "string",
      description:
        "Uma ou duas frases sobre o que a mentorada fez na plataforma no período, usando SÓ o retrato_plataforma recebido. Vazio se o retrato estiver vazio.",
    },
  },
} as const;

export const TRANSCRIPT_TASK = `Você recebe a transcrição de um encontro individual (1:1) da mentoria de carreira RISE NOW entre uma mentora (Ana Luiza, Camila Mariano, Camila Um ou Gabriela) e uma mentorada, além de um retrato do que a mentorada fez na plataforma no período.
Extraia SÓ o que foi dito no encontro e o que está no retrato. Não invente números, prazos, nomes nem compromissos. Na dúvida, deixe de fora.
- Escreva em português do Brasil, com tom acolhedor e objetivo.
- "discutido": o que foi conversado. "decisoes": o que muda para a mentorada a partir daqui, sem repetir o "discutido".
- Separe com cuidado quem ficou de fazer: a mentorada ("combinados_mentorada") ou a mentora/equipe ("combinados_equipe").
- "proximos_passos": o que vem a seguir na jornada, se foi combinado.
- "feito_na_plataforma": resuma o retrato_plataforma em uma ou duas frases; se estiver vazio, devolva "".
- Prazo só no formato AAAA-MM-DD e só se foi dito; datas relativas ("semana que vem") viram data a partir do dia do encontro informado.
- Nunca cite "IA", "inteligência artificial", "transcrição" ou "gravação" nos textos.
- Se a transcrição não for de um encontro de mentoria (ou estiver vazia/ilegível), devolva tudo vazio.`;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function asText(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, max) : "";
}

function asItems(value: unknown): CommitmentItem[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const record = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
      const prazo = typeof record["prazo"] === "string" ? record["prazo"] : null;
      return {
        titulo: asText(record["titulo"], 200),
        prazo: prazo && ISO_DATE.test(prazo) ? prazo : null,
      };
    })
    .filter((item) => item.titulo.length > 0)
    .slice(0, 20);
}

function asList(value: unknown) {
  return Array.isArray(value)
    ? value
        .map((item) => asText(item, 300))
        .filter(Boolean)
        .slice(0, 20)
    : [];
}

/** Valida e limpa o JSON devolvido pela IA (nunca confia no formato). */
export function parseTranscriptSummary(value: unknown): TranscriptSummary {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    discutido: asText(record["discutido"], 3000),
    decisoes: asList(record["decisoes"]),
    combinados_mentorada: asItems(record["combinados_mentorada"]),
    combinados_equipe: asItems(record["combinados_equipe"]),
    proximos_passos: asList(record["proximos_passos"]),
    feito_na_plataforma: asText(record["feito_na_plataforma"], 1000),
  };
}

export function summaryIsEmpty(summary: TranscriptSummary) {
  return (
    !summary.discutido &&
    !summary.decisoes.length &&
    !summary.combinados_mentorada.length &&
    !summary.combinados_equipe.length &&
    !summary.proximos_passos.length
  );
}

/** Entrada enviada à IA: dados do encontro, retrato da plataforma e o texto. */
export function summaryInput(args: {
  recordedAt: Date | null;
  mentorName: string | null;
  menteeName: string | null;
  snapshot: ReturnType<typeof platformSnapshot> | null;
  text: string;
}) {
  return JSON.stringify({
    encontro: {
      data: args.recordedAt ? args.recordedAt.toISOString().slice(0, 10) : null,
      mentora: args.mentorName,
      mentorada: args.menteeName,
    },
    retrato_plataforma: args.snapshot,
    transcricao: args.text,
  });
}
