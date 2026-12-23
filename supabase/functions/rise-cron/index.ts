// @ts-nocheck
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.117.2";
import {
  deliverDigest,
  deliverNotification,
  enqueueNotification,
  gatewayConfig,
  gatewayConfigured,
  getGatewaySession,
  sleep,
  whatsappSettings,
} from "../_shared/whatsapp-gateway.ts";
import { renderTemplate, stageReleasedMessage } from "../_shared/whatsapp-templates.ts";
import { saoPauloParts } from "../_shared/whatsapp-automations.ts";
import { runAutomations } from "./automations.ts";
import {
  isWithinMeetingReminderWindow,
  isWithinWindow,
  sendWindowFromSettings,
} from "../_shared/send-window.ts";
import {
  GATEWAY_SEND_TIMEOUT_MS,
  HOUR_MS,
  RUN_BUDGET_MS,
  gapThatFits,
  prioritizeBatches,
  privateSendBudget,
  privateSendsInLastHour,
  randomSendGap,
} from "../_shared/send-pacing.ts";
import { reconcileGoogleCancellations } from "../_shared/google-cancellations.ts";
import { purgeTrash } from "../_shared/trash-purge.ts";
import { runTranscriptStep } from "../_shared/meeting-transcripts.ts";

const env = (name: string) => Deno.env.get(name)?.trim() || null;
const keyFromJson = (name: string) => {
  try {
    return JSON.parse(env(name) ?? "{}").default ?? null;
  } catch {
    return null;
  }
};
const admin = createClient(
  env("SUPABASE_URL")!,
  keyFromJson("SUPABASE_SECRET_KEYS") ?? env("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

/** Etapas liberadas por data só geram aviso se a liberação aconteceu nesta janela. */
const STAGE_RELEASE_WINDOW_MS = 24 * 3_600_000;

const firstName = (user: any) =>
  String(user?.display_name || user?.full_name || "")
    .trim()
    .split(/\s+/)[0] || "";
const link = (params: Record<string, string>) => {
  const target = new URL("/", gatewayConfig().appBase);
  for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
  return target.toString();
};

async function queueStageReleases(settings: any, now: Date) {
  const { data: enrollments, error: enrollmentError } = await admin
    .from("enrollments")
    .select("id, mentee_id, program_id, cohort_id, current_month")
    .eq("status", "ativa");
  if (enrollmentError) throw new Error(enrollmentError.message);
  if (!enrollments?.length) return 0;
  const enrollmentIds = enrollments.map((row: any) => row.id);
  const programIds = [...new Set(enrollments.map((row: any) => row.program_id))];
  const [{ data: assignments }, { data: pillars, error: pillarError }] = await Promise.all([
    admin
      .from("enrollment_journey_versions")
      .select("enrollment_id, pillar_id, version_id")
      .in("enrollment_id", enrollmentIds),
    admin
      .from("journey_pillars")
      .select("id, program_id, current_published_version_id")
      .in("program_id", programIds),
  ]);
  if (pillarError) throw new Error(pillarError.message);
  const assigned = new Map(
    (assignments ?? []).map((row: any) => [
      `${row.enrollment_id}:${row.pillar_id}`,
      row.version_id,
    ]),
  );
  const versionsByEnrollment = new Map<string, Set<string>>();
  const allVersionIds = new Set<string>();
  for (const enrollment of enrollments) {
    const versions = new Set<string>();
    for (const pillar of pillars ?? []) {
      if (pillar.program_id !== enrollment.program_id) continue;
      const versionId =
        assigned.get(`${enrollment.id}:${pillar.id}`) ?? pillar.current_published_version_id;
      if (versionId) {
        versions.add(String(versionId));
        allVersionIds.add(String(versionId));
      }
    }
    versionsByEnrollment.set(enrollment.id, versions);
  }
  if (!allVersionIds.size) return 0;

  // Só etapas com data de liberação recente: evita disparar em massa o histórico
  // de etapas antigas na primeira vez que o aviso for ligado.
  const windowStart = new Date(now.getTime() - STAGE_RELEASE_WINDOW_MS).toISOString();
  // Também lê as etapas que ainda vão abrir HOJE: se houver, espera para avisar tudo junto.
  const today = saoPauloParts(now);
  const endOfToday = new Date(Date.UTC(today.year, today.month - 1, today.day + 1, 3, 0, 0));
  const { data: steps, error: stepError } = await admin
    .from("journey_steps")
    .select(
      "version_id, stable_key, title, month_number, release_at, access_scope, cohort_id, mentee_id",
    )
    .in("version_id", [...allVersionIds])
    .is("archived_at", null)
    .gt("release_at", windowStart)
    .lt("release_at", endOfToday.toISOString());
  if (stepError) throw new Error(stepError.message);
  if (!steps?.length) return 0;
  const releasedNow = (step: any) => Date.parse(step.release_at) <= now.getTime();
  const dayOf = (step: any) => saoPauloParts(new Date(step.release_at)).isoDate;

  const userIds = [...new Set(enrollments.map((row: any) => row.mentee_id))];
  const { data: users } = await admin
    .from("profiles")
    .select("id, display_name, full_name, phone")
    .in("id", userIds);
  const userById = new Map((users ?? []).map((user: any) => [user.id, user]));
  let queued = 0;
  for (const enrollment of enrollments) {
    const user = userById.get(enrollment.mentee_id);
    if (!user?.phone) continue;
    const versions = versionsByEnrollment.get(enrollment.id) ?? new Set<string>();
    const eligible = steps.filter((step: any) => {
      if (!versions.has(step.version_id) || step.month_number > enrollment.current_month)
        return false;
      if (step.access_scope === "cohort" && step.cohort_id !== enrollment.cohort_id) return false;
      if (step.access_scope === "mentee" && step.mentee_id !== enrollment.mentee_id) return false;
      return true;
    });
    // Ana, 29/11: etapas liberadas no mesmo dia para a mesma pessoa = UMA mensagem.
    const byDay = new Map<string, any[]>();
    for (const step of eligible.filter(releasedNow)) {
      const list = byDay.get(dayOf(step)) ?? [];
      list.push(step);
      byDay.set(dayOf(step), list);
    }
    const laterToday = eligible.some((step: any) => !releasedNow(step));
    for (const [day, released] of byDay) {
      if (day === today.isoDate && laterToday) continue; // avisa junto com a próxima de hoje
      // Etapas já avisadas não se repetem: confere a chave antiga (uma por etapa) e as
      // mensagens do dia (a chave lista as etapas que cada mensagem cobriu).
      const dayPrefix = `stage_released:${enrollment.id}:dia:${day}:`;
      const [legacy, grouped] = await Promise.all([
        admin
          .from("whatsapp_notifications")
          .select("idempotency_key")
          .in(
            "idempotency_key",
            released.map((step: any) => `stage_released:${enrollment.id}:${step.stable_key}`),
          ),
        admin
          .from("whatsapp_notifications")
          .select("idempotency_key")
          .like("idempotency_key", `${dayPrefix}%`),
      ]);
      if (legacy.error) throw new Error(legacy.error.message);
      if (grouped.error) throw new Error(grouped.error.message);
      const done = new Set<string>();
      for (const row of legacy.data ?? []) done.add(String(row.idempotency_key).split(":").pop()!);
      for (const row of grouped.data ?? [])
        for (const key of String(row.idempotency_key).slice(dayPrefix.length).split(","))
          done.add(key);
      const pending = released.filter((step: any) => !done.has(String(step.stable_key)));
      if (!pending.length) continue;
      const url =
        pending.length === 1
          ? link({ view: "jornada", step: pending[0].stable_key })
          : link({ view: "jornada" });
      const row = await enqueueNotification(admin, {
        eventType: "stage_released",
        recipientId: user.id,
        recipientRole: "mentee",
        phone: user.phone,
        referenceType: "journey_step",
        referenceId: pending[0].stable_key,
        idempotencyKey: `${dayPrefix}${pending
          .map((step: any) => String(step.stable_key))
          .sort()
          .join(",")}`,
        targetUrl: url,
        message: stageReleasedMessage(settings.message_templates, {
          nome: firstName(user),
          etapas: pending.map((step: any) => step.title),
          link: url,
        }),
      });
      queued += Number(!!row);
    }
  }
  return queued;
}

async function meetingEnrollmentIds(meeting: any) {
  if (meeting.enrollment_id) return [meeting.enrollment_id];
  if (meeting.audience === "selected") {
    const { data } = await admin
      .from("meeting_attendees")
      .select("enrollment_id")
      .eq("meeting_id", meeting.id);
    return (data ?? []).map((row: any) => row.enrollment_id);
  }
  let query = admin.from("enrollments").select("id").eq("status", "ativa");
  if (meeting.audience === "cohort" && meeting.cohort_id)
    query = query.eq("cohort_id", meeting.cohort_id);
  const { data } = await query;
  return (data ?? []).map((row: any) => row.id);
}

async function queueMeetingReminders(settings: any, now: Date) {
  const cutoff = new Date(
    now.getTime() + Number(settings.meeting_reminder_hours ?? 24) * 3_600_000,
  );
  const { data: meetings, error } = await admin
    .from("meetings")
    .select("id, title, scheduled_at, audience, cohort_id, enrollment_id, mentor_id, created_by")
    .is("deleted_at", null)
    .gt("scheduled_at", now.toISOString())
    .lte("scheduled_at", cutoff.toISOString());
  if (error) throw new Error(error.message);
  const when = (iso: string) =>
    new Intl.DateTimeFormat("pt-BR", {
      timeZone: "America/Sao_Paulo",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .format(new Date(iso))
      .replace(",", " às");
  const toMentees = !!settings.enabled_meeting_reminder;
  const toMentors = !!settings.enabled_meeting_reminder_mentor;
  let queued = 0;
  for (const meeting of meetings ?? []) {
    const ids = await meetingEnrollmentIds(meeting);
    const { data: rows } = ids.length
      ? await admin
          .from("enrollments")
          .select(
            "id, mentee:profiles!enrollments_mentee_id_fkey(id, display_name, full_name, phone)",
          )
          .in("id", ids)
          .eq("status", "ativa")
      : { data: [] };

    // Lembrete para a mentora responsável (ou quem criou o encontro).
    const mentorId = meeting.mentor_id ?? meeting.created_by;
    if (toMentors && mentorId) {
      const { data: mentor } = await admin
        .from("profiles")
        .select("id, display_name, full_name, phone")
        .eq("id", mentorId)
        .maybeSingle();
      if (mentor?.phone) {
        const url = link({ view: "agenda", meeting: meeting.id });
        const total = (rows ?? []).length;
        const created = await enqueueNotification(admin, {
          eventType: "meeting_reminder_mentor",
          recipientId: mentor.id,
          recipientRole: "mentor",
          phone: mentor.phone,
          referenceType: "meeting",
          referenceId: meeting.id,
          idempotencyKey: `meeting_reminder_mentor:${meeting.id}:${meeting.scheduled_at}:${mentor.id}`,
          targetUrl: url,
          timeSensitive: true,
          message: renderTemplate("meeting_reminder_mentor", settings.message_templates, {
            nome: firstName(mentor),
            encontro: meeting.title,
            data: when(meeting.scheduled_at),
            participantes: total === 1 ? "1 participante" : `${total} participantes`,
            link: url,
          }),
        });
        queued += Number(!!created);
      }
    }

    if (!toMentees) continue;
    for (const row of rows ?? []) {
      const user = row.mentee;
      if (!user?.phone) continue;
      const url = link({ view: "agenda", meeting: meeting.id });
      const created = await enqueueNotification(admin, {
        eventType: "meeting_reminder",
        recipientId: user.id,
        recipientRole: "mentee",
        phone: user.phone,
        referenceType: "meeting",
        referenceId: meeting.id,
        idempotencyKey: `meeting_reminder:${meeting.id}:${meeting.scheduled_at}:${user.id}`,
        targetUrl: url,
        timeSensitive: true,
        message: renderTemplate("meeting_reminder", settings.message_templates, {
          nome: firstName(user),
          encontro: meeting.title,
          data: when(meeting.scheduled_at),
          link: url,
        }),
      });
      queued += Number(!!created);
    }
  }
  return queued;
}

/**
 * Envia as pendentes em fila, uma por vez, com pausa aleatória de 20 a 90 s entre elas
 * (send-pacing.ts). No privado: no máximo 3 por execução e 30 por hora. Mensagens de
 * grupo saem primeiro e não contam no limite do privado.
 */
async function deliverPending(now: Date, settings: any, startedAt: number) {
  // Uma execução interrompida pode ter entregue antes de cair: não reenvia às cegas.
  const uncertain = await admin
    .from("whatsapp_notifications")
    .update({
      status: "failed",
      error_message: "Envio interrompido sem confirmação. Confira o WhatsApp antes de reenviar.",
    })
    .eq("status", "processing")
    .lt("updated_at", new Date(now.getTime() - 5 * 60_000).toISOString());
  if (uncertain.error) throw new Error(uncertain.error.message);
  const nowIso = now.toISOString();
  // Pendentes vencidas expiram pelo prazo de cada aviso (avisos guardados para o próximo
  // horário comercial têm prazo maior). Linhas antigas sem prazo expiram em 7 dias.
  await admin
    .from("whatsapp_notifications")
    .update({ status: "failed", error_message: "O prazo deste aviso encerrou." })
    .eq("status", "pending")
    .lt("expires_at", nowIso);
  await admin
    .from("whatsapp_notifications")
    .update({ status: "failed", error_message: "Expirou sem envio." })
    .eq("status", "pending")
    .is("expires_at", null)
    .lt("created_at", new Date(now.getTime() - 7 * 86_400_000).toISOString());

  const window = sendWindowFromSettings(settings);
  const inWindow = isWithinWindow(now, window);
  const { data: pending, error } = await admin
    .from("whatsapp_notifications")
    .select(
      "id, phone, chat_id, message, updated_at, created_at, send_after, recipient_user_id, automation_id, reference_type, reference_id, digest_line, source_scheduled_at",
    )
    .eq("status", "pending")
    .or(`send_after.is.null,send_after.lte.${nowIso}`)
    .order("created_at", { ascending: true })
    .limit(100);
  if (error) throw new Error(error.message);

  // Lembretes "X antes" de encontro/1:1 podem sair até as 21h no dia do encontro.
  const { data: meetingAutomations } = await admin
    .from("whatsapp_automations")
    .select("id")
    .in("trigger", ["group_meeting_before", "booking_before"]);
  const meetingAutomationIds = new Set<string>(
    (meetingAutomations ?? []).map((row: any) => String(row.id)),
  );
  const meetingReminderSendable = (row: any) =>
    !!row.automation_id &&
    meetingAutomationIds.has(row.automation_id) &&
    !!row.source_scheduled_at &&
    isWithinMeetingReminderWindow(now, new Date(row.source_scheduled_at), window);

  // Fora do horário comercial nada novo sai; só termina de entregar o que foi colocado
  // na fila dentro da janela há poucos minutos (ex.: link de aula das 17:00).
  const spillLimit = now.getTime() - 15 * 60_000;
  let rows = (pending ?? []).filter(
    (row: any) =>
      inWindow ||
      meetingReminderSendable(row) ||
      (!row.send_after && Date.parse(row.created_at) >= spillLimit),
  );

  // "Horários liberados" repetidos para a mesma pessoa: fica só o mais recente.
  const latestOffer = new Map<string, any>();
  const superseded: string[] = [];
  for (const row of rows) {
    if (row.reference_type !== "booking_offering") continue;
    const key = `${row.automation_id}:${row.recipient_user_id}:${row.reference_id}`;
    const previous = latestOffer.get(key);
    if (previous) superseded.push(previous.id);
    latestOffer.set(key, row);
  }
  if (superseded.length) {
    await admin
      .from("whatsapp_notifications")
      .update({ status: "failed", error_message: "Substituído por um aviso mais recente." })
      .in("id", superseded)
      .eq("status", "pending");
    rows = rows.filter((row: any) => !superseded.includes(row.id));
  }

  // Avisos com linha de resumo para a mesma pessoa saem juntos em uma mensagem só.
  const batches: any[][] = [];
  const digestByRecipient = new Map<string, any[]>();
  for (const row of rows) {
    if (row.digest_line && row.recipient_user_id && !row.chat_id) {
      const list = digestByRecipient.get(row.recipient_user_id) ?? [];
      if (!list.length) batches.push(list);
      list.push(row);
      digestByRecipient.set(row.recipient_user_id, list);
    } else batches.push([row]);
  }

  // Limite por hora no privado, somando as execuções anteriores.
  const { data: recent, error: recentError } = await admin
    .from("whatsapp_notifications")
    .select("id, provider_message_id, sent_at")
    .eq("status", "sent")
    .is("chat_id", null)
    .gt("sent_at", new Date(now.getTime() - HOUR_MS).toISOString());
  if (recentError) throw new Error(recentError.message);
  let privateBudget = privateSendBudget(privateSendsInLastHour(recent ?? [], now));

  const result = { sent: 0, failed: 0, held: (pending ?? []).length - rows.length };
  let attempted = 0;
  for (const batch of prioritizeBatches(batches, meetingAutomationIds)) {
    const isGroup = !!batch[0].chat_id;
    if (!isGroup && privateBudget <= 0) continue;
    if (attempted > 0) {
      const gap = gapThatFits(Date.now() - startedAt, randomSendGap());
      if (gap === null) break; // sem tempo nesta execução: o restante sai na próxima
      await sleep(gap);
    } else if (Date.now() - startedAt + GATEWAY_SEND_TIMEOUT_MS > RUN_BUDGET_MS) break;
    const outcome =
      batch.length > 1
        ? await deliverDigest(admin, batch)
        : await deliverNotification(admin, batch[0]);
    if (outcome === "skipped") continue;
    attempted += 1;
    if (!isGroup) privateBudget -= 1;
    if (outcome === "sent") result.sent += 1;
    if (outcome === "failed") result.failed += 1;
  }
  return result;
}

/**
 * Segredo do agendamento: usa o secret CRON_SECRET se existir; senão, o valor
 * guardado no Vault do banco (migration 0043), o mesmo que o pg_cron envia.
 */
let vaultSecret: string | null = null;
async function expectedCronSecret() {
  const fromEnv = env("CRON_SECRET");
  if (fromEnv) return fromEnv;
  if (vaultSecret) return vaultSecret;
  const { data, error } = await admin.rpc("rise_cron_secret");
  if (error) {
    console.error("[rise-cron] Falha ao ler o segredo do Vault", error.message);
    return null;
  }
  vaultSecret = typeof data === "string" && data.length >= 32 ? data : null;
  return vaultSecret;
}

function sameSecret(a: string, b: string) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

Deno.serve(async (request: Request) => {
  const startedAt = Date.now();
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const expected = await expectedCronSecret();
  const provided =
    request.headers.get("x-cron-secret") ??
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!expected || !provided || !sameSecret(provided, expected))
    return new Response("Unauthorized", { status: 401 });
  // Avança o mês da jornada de cada participante pela data de início (migration 0046).
  const months = await admin.rpc("refresh_journey_months");
  if (months.error) console.error("[rise-cron] mês da jornada", months.error.message);
  // Etapas de encontro terminam sozinhas quando o encontro vinculado acaba.
  const meetingSteps = await admin.rpc("complete_finished_meeting_steps");
  if (meetingSteps.error)
    console.error("[rise-cron] conclusão automática de encontros", meetingSteps.error.message);
  // Período do 1:1: abre 14 dias quando a etapa anterior é concluída e avisa no sino
  // (migration 20261221120000_periodo_do_1a1.sql).
  const oneToOne = await admin.rpc("refresh_one_to_one_windows");
  if (oneToOne.error) console.error("[rise-cron] período do 1:1", oneToOne.error.message);
  // Gravações do 1:1: lê o Drive das mentoras e anda com os resumos (migration 20261222120000).
  // Falha aqui nunca segura o resto da rodada.
  try {
    const transcripts = await runTranscriptStep(admin);
    if (transcripts.scanError || transcripts.summaryError)
      console.error(
        "[rise-cron] gravações do 1:1",
        transcripts.scanError ?? transcripts.summaryError,
      );
  } catch (error) {
    console.error("[rise-cron] gravações do 1:1", error);
  }
  // A retenção roda mesmo quando o WhatsApp está desligado.
  let trashCleanup = null;
  try {
    trashCleanup = await purgeTrash(admin, env("SUPABASE_URL")!);
  } catch {
    console.error(
      "[rise-cron] Falha na limpeza da lixeira; nova tentativa será feita automaticamente.",
    );
  }
  try {
    const recovered = await admin.rpc("recover_stale_bookings");
    if (recovered.error) throw new Error(recovered.error.message);
    await reconcileGoogleCancellations(admin);
    if (!gatewayConfigured())
      return Response.json({ ok: true, providerConfigured: false, queued: 0, sent: 0 });
    const settings = await whatsappSettings(admin);
    if (!settings) return Response.json({ ok: true, queued: 0, sent: 0 });
    const now = new Date();
    let queued = 0;
    if (settings.enabled_stage_released) queued += await queueStageReleases(settings, now);
    if (settings.enabled_meeting_reminder || settings.enabled_meeting_reminder_mentor)
      queued += await queueMeetingReminders(settings, now);
    let automationsFailed = false;
    try {
      queued += await runAutomations(admin, settings, now);
    } catch (error) {
      automationsFailed = true;
      console.error("[rise-cron] automações com falha; entregando os demais avisos válidos", error);
    }

    // Confere a conexão antes de enviar: se o número caiu, as mensagens ficam pendentes.
    const session = await getGatewaySession().catch(() => null);
    if (session?.status !== "ready")
      return Response.json(
        {
          ok: !automationsFailed,
          queued,
          sent: 0,
          sessionStatus: session?.status ?? "unreachable",
          message: "WhatsApp desconectado; mensagens mantidas na fila.",
        },
        { status: automationsFailed ? 500 : 200 },
      );
    const { sent, failed, held } = await deliverPending(now, settings, startedAt);
    return Response.json(
      {
        ok: !automationsFailed,
        queued,
        sent,
        failed,
        held,
        inBusinessHours: isWithinWindow(now, sendWindowFromSettings(settings)),
        sessionStatus: session.status,
      },
      { status: automationsFailed ? 500 : 200 },
    );
  } catch (error) {
    console.error(error);
    return Response.json({ ok: false, error: "Falha ao processar notificações." }, { status: 500 });
  }
});
