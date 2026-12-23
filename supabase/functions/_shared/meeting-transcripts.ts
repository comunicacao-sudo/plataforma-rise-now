// @ts-nocheck
/**
 * Gravações do 1:1 → resumo para a equipe (plano 2026-12-22-plataforma-rise-gravacoes-1a1-devolutiva, Fase 1).
 *  1. Leitura do Drive: de cada mentora que conectou o Google Drive na RISE (Conteúdos › Vídeos privados
 *     do Google Drive, escopo drive.readonly). O 1:1 nasce na agenda da mentora, então a transcrição do
 *     Meet cai no Drive dela. Só lê quando há 1:1 que terminou há 15 min ou mais (até 3 dias) e ainda
 *     está sem transcrição, no máximo a cada 30 min. "Buscar agora" força a leitura.
 *  2. Ligação pelo horário (±30 min): 1:1 → nova; coletivo → ignorada; nada bateu → sem_mentorada
 *     (a equipe escolhe a mentorada).
 *  3. Resumo pela OpenAI (modo background: começa numa rodada e é recolhido na seguinte), com um
 *     retrato do que a mentorada fez na plataforma desde o 1:1 anterior.
 * Nada aqui aparece para a mentorada nem envia mensagem.
 */
import { googleCalendarClient } from "./google-calendar.ts";
import { googleDriveScope } from "./google-drive.ts";
import {
  MAX_FILES_PER_SCAN,
  MAX_SUMMARY_ATTEMPTS,
  MIN_TRANSCRIPT_CHARS,
  SCAN_AFTER_END_MS,
  SCAN_EVERY_MS,
  SCAN_GIVE_UP_MS,
  SUMMARIES_PER_RUN,
  TRANSCRIPT_SCHEMA,
  TRANSCRIPT_SCHEMA_NAME,
  TRANSCRIPT_SINCE,
  TRANSCRIPT_TASK,
  cleanTranscriptText,
  driveQuery,
  isRiseTranscriptName,
  isTranscriptName,
  matchTranscript,
  parseTranscriptSummary,
  placementFromMatch,
  platformSnapshot,
  recordedAtFromName,
  summaryInput,
  summaryIsEmpty,
} from "./meeting-transcripts-rules.ts";

const DRIVE_API = "https://www.googleapis.com/drive/v3";
const OPENAI_RESPONSES_ENDPOINT = "https://api.openai.com/v1/responses";
const DAY_MS = 24 * 60 * 60_000;
const env = (name: string) => Deno.env.get(name)?.trim() || null;

class DriveScopeError extends Error {}

function googleReason(body: string) {
  try {
    const parsed = JSON.parse(body);
    const reason = parsed?.error?.errors?.[0]?.reason;
    return [reason, parsed?.error?.message].filter(Boolean).join(": ").slice(0, 250);
  } catch {
    return body.slice(0, 250);
  }
}

async function drive(path: string, token: string) {
  const response = await fetch(`${DRIVE_API}/${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 401 || response.status === 403) {
    const body = (await response.text()).slice(0, 600);
    if (/accessNotConfigured|has not been used|SERVICE_DISABLED/i.test(body))
      throw new DriveScopeError("A API do Google Drive não está ativada no Google Cloud da RISE.");
    if (
      response.status === 401 ||
      /insufficientScopes|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient authentication scopes/i.test(
        body,
      )
    )
      throw new DriveScopeError(
        "Reconecte o Google Drive em Conteúdos para a RISE ler as gravações.",
      );
    throw new Error(`Drive ${response.status}: ${googleReason(body)}`);
  }
  if (!response.ok)
    throw new Error(`Drive ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return response;
}

async function listTranscriptFiles(token: string) {
  const files: Array<{ id: string; name: string }> = [];
  let pageToken = "";
  do {
    const params = new URLSearchParams({
      q: driveQuery(TRANSCRIPT_SINCE),
      fields: "nextPageToken, files(id,name,createdTime)",
      pageSize: "100",
      orderBy: "modifiedTime desc",
      corpora: "allDrives",
      includeItemsFromAllDrives: "true",
      supportsAllDrives: "true",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const data = await (await drive(`files?${params}`, token)).json();
    files.push(
      ...(data.files ?? []).filter((file: any) => isTranscriptName(String(file.name ?? ""))),
    );
    pageToken = data.nextPageToken ?? "";
  } while (pageToken && files.length < MAX_FILES_PER_SCAN);
  return files.slice(0, MAX_FILES_PER_SCAN);
}

async function exportText(token: string, fileId: string) {
  const response = await drive(
    `files/${encodeURIComponent(fileId)}/export?mimeType=text/plain`,
    token,
  );
  return cleanTranscriptText(await response.text());
}

function meetingEnd(row: any) {
  if (row.ends_at) return new Date(row.ends_at);
  return new Date(Date.parse(row.scheduled_at) + Number(row.duration_minutes ?? 60) * 60_000);
}

/** Encontros não apagados ao redor de uma data, no formato das regras. */
async function candidatesAround(admin: any, at: Date) {
  const { data, error } = await admin
    .from("meetings")
    .select("id, kind, enrollment_id, scheduled_at, ends_at, duration_minutes")
    .is("deleted_at", null)
    .gte("scheduled_at", new Date(at.getTime() - DAY_MS).toISOString())
    .lte("scheduled_at", new Date(at.getTime() + DAY_MS).toISOString());
  if (error) throw new Error(error.message);
  return (data ?? []).map((row: any) => ({
    id: row.id,
    kind: row.kind === "individual" ? "individual" : "grupo",
    enrollmentId: row.enrollment_id ?? null,
    startsAt: new Date(row.scheduled_at),
    endsAt: meetingEnd(row),
  }));
}

export async function placeTranscript(admin: any, recordedAt: Date | null) {
  if (!recordedAt) return placementFromMatch(null, { kind: "nenhum" });
  return placementFromMatch(
    recordedAt,
    matchTranscript(recordedAt, await candidatesAround(admin, recordedAt)),
  );
}

/** Há 1:1 que terminou (15 min a 3 dias atrás) e ainda está sem transcrição? */
async function oneToOneWaiting(admin: any, now: number) {
  const { data, error } = await admin
    .from("meetings")
    .select("id, scheduled_at, ends_at, duration_minutes")
    .is("deleted_at", null)
    .eq("kind", "individual")
    .not("enrollment_id", "is", null)
    .gte("scheduled_at", new Date(now - SCAN_GIVE_UP_MS - DAY_MS).toISOString())
    .lte("scheduled_at", new Date(now).toISOString());
  if (error) throw new Error(error.message);
  const ended = (data ?? []).filter((row: any) => {
    const end = meetingEnd(row).getTime();
    return end < now - SCAN_AFTER_END_MS && end > now - SCAN_GIVE_UP_MS;
  });
  if (!ended.length) return false;
  const { data: known } = await admin
    .from("meeting_transcripts")
    .select("meeting_id")
    .in(
      "meeting_id",
      ended.map((row: any) => row.id),
    );
  const done = new Set((known ?? []).map((row: any) => row.meeting_id));
  return ended.some((row: any) => !done.has(row.id));
}

async function lastScan(admin: any) {
  const { data } = await admin
    .from("meeting_transcript_scans")
    .select("last_scan_at, last_result")
    .eq("id", 1)
    .maybeSingle();
  return data ?? null;
}

async function saveScan(admin: any, result: unknown) {
  const now = new Date().toISOString();
  await admin
    .from("meeting_transcript_scans")
    .upsert({ id: 1, last_scan_at: now, last_result: result, updated_at: now });
}

export type ScanResult = {
  pulada?: boolean;
  contas: Array<{
    mentora: string;
    arquivos?: number;
    novas?: number;
    foraDaRise?: number;
    erro?: string;
  }>;
};

/** Lê o Drive das mentoras conectadas e guarda as transcrições novas (sem resumir). */
export async function scanDriveTranscripts(admin: any, force = false): Promise<ScanResult> {
  const now = Date.now();
  if (!force) {
    if (!(await oneToOneWaiting(admin, now))) return { pulada: true, contas: [] };
    const previous = await lastScan(admin);
    if (previous?.last_scan_at && Date.parse(previous.last_scan_at) > now - SCAN_EVERY_MS)
      return { pulada: true, contas: [] };
  }
  const { data: connections, error } = await admin
    .from("app_user_connections")
    .select("user_id")
    .eq("connector_id", "google_drive");
  if (error) throw new Error(error.message);
  const names = await profileNames(
    admin,
    (connections ?? []).map((row: any) => row.user_id),
  );
  const client = googleCalendarClient(admin, "google_drive");
  const result: ScanResult = { contas: [] };
  for (const connection of connections ?? []) {
    const mentora = names.get(connection.user_id) ?? "Mentora";
    try {
      const tokens = await client.googleTokens(connection.user_id);
      if (
        !String(tokens?.scope ?? "")
          .split(/\s+/)
          .includes(googleDriveScope)
      )
        throw new DriveScopeError(
          "Reconecte o Google Drive em Conteúdos para a RISE ler as gravações.",
        );
      const token = await client.googleAccess(connection.user_id);
      if (!token)
        throw new DriveScopeError(
          "Reconecte o Google Drive em Conteúdos para a RISE ler as gravações.",
        );
      const files = await listTranscriptFiles(token);
      const { data: known } = await admin
        .from("meeting_transcripts")
        .select("source_ref")
        .in(
          "source_ref",
          files.map((file) => file.id),
        );
      const knownIds = new Set((known ?? []).map((row: any) => row.source_ref));
      let novas = 0;
      let foraDaRise = 0;
      for (const file of files.filter((item) => !knownIds.has(item.id))) {
        const recordedAt = recordedAtFromName(file.name);
        // Só reuniões da RISE: título da RISE ou horário de um 1:1 marcado na plataforma.
        // As demais não são abertas nem guardadas (Ana, 23/12).
        let timePlacement: Awaited<ReturnType<typeof placeTranscript>> | null = null;
        if (!isRiseTranscriptName(file.name)) {
          timePlacement = await placeTranscript(admin, recordedAt);
          if (timePlacement.status !== "nova") {
            foraDaRise += 1;
            continue;
          }
        }
        let text = "";
        let placement;
        try {
          text = await exportText(token, file.id);
          placement =
            text.length < MIN_TRANSCRIPT_CHARS
              ? {
                  status: "ignorada",
                  meetingId: null,
                  enrollmentId: null,
                  note: "Arquivo curto demais para ser um encontro.",
                }
              : (timePlacement ?? (await placeTranscript(admin, recordedAt)));
        } catch (fileError) {
          if (fileError instanceof DriveScopeError) throw fileError;
          placement = {
            status: "erro",
            meetingId: null,
            enrollmentId: null,
            note: `Não deu para ler o arquivo no Drive: ${
              fileError instanceof Error ? fileError.message : String(fileError)
            }`.slice(0, 300),
          };
        }
        const { error: insertError } = await admin.from("meeting_transcripts").insert({
          source_ref: file.id,
          source: "drive",
          title: String(file.name).slice(0, 300),
          mentor_user_id: connection.user_id,
          enrollment_id: placement.enrollmentId,
          meeting_id: placement.meetingId,
          recorded_at: recordedAt?.toISOString() ?? null,
          text,
          status: placement.status,
          note: placement.note,
        });
        if (!insertError) novas += 1;
      }
      result.contas.push({ mentora, arquivos: files.length, novas, foraDaRise });
    } catch (accountError) {
      result.contas.push({
        mentora,
        erro: (accountError instanceof Error ? accountError.message : String(accountError)).slice(
          0,
          300,
        ),
      });
    }
  }
  await saveScan(admin, result);
  return result;
}

/* ───────────── Resumo ───────────── */

function openAIConfiguration() {
  const apiKey = env("OPENAI_API_KEY");
  const model = env("OPENAI_MODEL");
  if (!apiKey || !model) throw new Error("OPENAI_API_KEY/OPENAI_MODEL não configurados.");
  return { apiKey, model };
}

function outputText(payload: any) {
  for (const item of payload?.output ?? [])
    for (const content of item?.content ?? []) {
      if (content?.type === "refusal") throw new Error("A OpenAI recusou o resumo.");
      if (content?.type === "output_text" && typeof content.text === "string") return content.text;
    }
  throw new Error("A OpenAI não devolveu o resumo estruturado.");
}

/** Nome de cada perfil (full_name, senão display_name). */
export async function profileNames(admin: any, ids: Array<string | null | undefined>) {
  const unique = [...new Set(ids.filter(Boolean))];
  const names = new Map<string, string>();
  if (!unique.length) return names;
  const { data } = await admin
    .from("profiles")
    .select("id, full_name, display_name")
    .in("id", unique);
  for (const row of data ?? []) {
    const name = row.full_name || row.display_name;
    if (name) names.set(row.id, name);
  }
  return names;
}

/** O que a mentorada fez na plataforma desde o 1:1 anterior (ou desde o início). */
async function snapshotFor(admin: any, row: any) {
  const until = row.recorded_at ? new Date(row.recorded_at) : new Date();
  const { data: previous } = await admin
    .from("meetings")
    .select("scheduled_at")
    .is("deleted_at", null)
    .eq("kind", "individual")
    .eq("enrollment_id", row.enrollment_id)
    .lt("scheduled_at", new Date(until.getTime() - 2 * 60 * 60_000).toISOString())
    .order("scheduled_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const since = previous?.scheduled_at ? new Date(previous.scheduled_at) : null;
  const [{ data: progress }, { data: submissions }, { data: checkins }] = await Promise.all([
    admin
      .from("journey_step_progress")
      .select("step_key, completed_at")
      .eq("enrollment_id", row.enrollment_id)
      .eq("status", "completed")
      .not("completed_at", "is", null),
    admin
      .from("submissions")
      .select("status, updated_at, deliverable:deliverables(title)")
      .eq("enrollment_id", row.enrollment_id),
    admin
      .from("rise90_checkins")
      .select("created_at, mood, next_step")
      .eq("enrollment_id", row.enrollment_id),
  ]);
  const keys = [...new Set((progress ?? []).map((item: any) => item.step_key))];
  const titles = new Map<string, string>();
  if (keys.length) {
    const { data: steps } = await admin
      .from("journey_steps")
      .select("stable_key, title, created_at")
      .in("stable_key", keys)
      .order("created_at", { ascending: true });
    for (const step of steps ?? []) titles.set(step.stable_key, step.title);
  }
  return platformSnapshot(
    {
      stepsCompleted: (progress ?? []).map((item: any) => ({
        title: titles.get(item.step_key) ?? "Etapa da jornada",
        completedAt: item.completed_at,
      })),
      submissions: (submissions ?? []).map((item: any) => ({
        title: item.deliverable?.title ?? "Entrega",
        status: String(item.status),
        updatedAt: item.updated_at,
      })),
      rise90Checkins: (checkins ?? []).map((item: any) => ({
        createdAt: item.created_at,
        mood: item.mood ?? null,
        nextStep: item.next_step ?? null,
      })),
    },
    since,
    until,
  );
}

async function startSummary(admin: any, row: any) {
  const { apiKey, model } = openAIConfiguration();
  const { data: enrollment } = await admin
    .from("enrollments")
    .select("mentee_id")
    .eq("id", row.enrollment_id)
    .maybeSingle();
  const names = await profileNames(admin, [enrollment?.mentee_id, row.mentor_user_id]);
  const snapshot = await snapshotFor(admin, row);
  const response = await fetch(OPENAI_RESPONSES_ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      background: true,
      store: false,
      reasoning: { effort: "low" },
      max_output_tokens: 6000,
      instructions: TRANSCRIPT_TASK,
      input: summaryInput({
        recordedAt: row.recorded_at ? new Date(row.recorded_at) : null,
        mentorName: names.get(row.mentor_user_id) ?? null,
        menteeName: names.get(enrollment?.mentee_id) ?? null,
        snapshot,
        text: row.text,
      }),
      text: {
        format: {
          type: "json_schema",
          name: TRANSCRIPT_SCHEMA_NAME,
          strict: true,
          schema: TRANSCRIPT_SCHEMA,
        },
      },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok)
    throw new Error(`A OpenAI retornou HTTP ${response.status} ao iniciar o resumo.`);
  const payload = await response.json();
  if (!payload?.id) throw new Error("A OpenAI não devolveu o identificador do resumo.");
  return { responseId: String(payload.id), snapshot };
}

async function retrieveSummary(responseId: string) {
  const { apiKey } = openAIConfiguration();
  const response = await fetch(`${OPENAI_RESPONSES_ENDPOINT}/${encodeURIComponent(responseId)}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok)
    throw new Error(`A OpenAI retornou HTTP ${response.status} ao buscar o resumo.`);
  return response.json();
}

async function failAttempt(admin: any, row: any, message: string) {
  const attempts = Number(row.attempts ?? 0) + 1;
  await admin
    .from("meeting_transcripts")
    .update({
      status: attempts >= MAX_SUMMARY_ATTEMPTS ? "erro" : "nova",
      attempts,
      ai_response_id: null,
      note: message.slice(0, 300),
      updated_at: new Date().toISOString(),
    })
    .eq("id", row.id);
}

/**
 * Recolhe os resumos em andamento e inicia até `limit` novos. Um resumo com falha volta para a
 * fila até 3 tentativas; depois fica como "erro" para a equipe ver.
 */
export async function summarizePending(admin: any, limit = SUMMARIES_PER_RUN) {
  let collected = 0;
  let started = 0;
  const { data: running } = await admin
    .from("meeting_transcripts")
    .select("id, attempts, ai_response_id, summary")
    .eq("status", "resumindo")
    .not("ai_response_id", "is", null)
    .limit(10);
  for (const row of running ?? []) {
    try {
      const payload = await retrieveSummary(row.ai_response_id);
      if (payload?.status === "queued" || payload?.status === "in_progress") continue;
      if (payload?.status !== "completed")
        throw new Error(
          `A OpenAI encerrou o resumo com status ${payload?.status ?? "desconhecido"}.`,
        );
      const summary = parseTranscriptSummary(JSON.parse(outputText(payload)));
      const empty = summaryIsEmpty(summary);
      await admin
        .from("meeting_transcripts")
        .update({
          status: empty ? "ignorada" : "resumida",
          summary: { ...summary, retrato_plataforma: row.summary?.retrato_plataforma ?? null },
          note: empty ? "O texto não parece um encontro de mentoria." : null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      collected += 1;
    } catch (error) {
      await failAttempt(admin, row, error instanceof Error ? error.message : String(error));
    }
  }
  const { data: queue } = await admin
    .from("meeting_transcripts")
    .select("id, enrollment_id, mentor_user_id, recorded_at, text, attempts")
    .eq("status", "nova")
    .not("enrollment_id", "is", null)
    .order("recorded_at", { ascending: true, nullsFirst: false })
    .limit(limit);
  for (const row of queue ?? []) {
    try {
      const { responseId, snapshot } = await startSummary(admin, row);
      await admin
        .from("meeting_transcripts")
        .update({
          status: "resumindo",
          ai_response_id: responseId,
          summary: { retrato_plataforma: snapshot },
          updated_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      started += 1;
    } catch (error) {
      await failAttempt(admin, row, error instanceof Error ? error.message : String(error));
    }
  }
  return { collected, started };
}

/** Etapa do rise-cron: lê o Drive quando faz sentido e anda com os resumos. Nunca lança erro. */
export async function runTranscriptStep(admin: any) {
  const outcome: Record<string, unknown> = {};
  try {
    outcome.scan = await scanDriveTranscripts(admin, false);
  } catch (error) {
    outcome.scanError = error instanceof Error ? error.message : String(error);
  }
  try {
    outcome.summaries = await summarizePending(admin);
  } catch (error) {
    outcome.summaryError = error instanceof Error ? error.message : String(error);
  }
  return outcome;
}
