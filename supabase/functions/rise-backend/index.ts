// @ts-nocheck
import { WHATSAPP_CONSENT_VERSION } from "../_shared/whatsapp-consent-text.ts";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {
  saveStageContentRecord,
  visibleStageQuestionnaires,
  allStageQuestionnairesSubmitted,
} from "../_shared/stage-questionnaires.ts";
import { requireApprovedAccount } from "../_shared/approved-access.ts";
import {
  createMediaTicket,
  driveFileId,
  mediaSessionId,
  readDriveVideo,
  validVideoDuration,
} from "../_shared/video-media.ts";
import {
  isJourneyContentLocked,
  visibleStageQuestionnaire,
} from "../_shared/content-visibility.ts";
import { reconcileGoogleCancellations } from "../_shared/google-cancellations.ts";
import { googleCalendarClient } from "../_shared/google-calendar.ts";
import { protectedOperations } from "../_shared/protected-operations.ts";
import { proofHash } from "../_shared/protected-resources.ts";
import { authorizedDriveAccess, googleDriveScope, hasDriveScope } from "../_shared/google-drive.ts";
import { computeBookingSlots } from "../_shared/booking-slots.ts";
import { bookingEmptyReason } from "../_shared/booking-empty-reason.ts";
import { contentRequestAllowed } from "../_shared/content-access.ts";
import { journeyProgressByEnrollment } from "../_shared/journey-progress.ts";
import { listRise90Stale } from "../_shared/rise90-stale.ts";
import { publicErrorMessage, withAllowedOrigin } from "../_shared/http-guard.ts";
import { createClient } from "npm:@supabase/supabase-js@2.117.2";
import {
  AI_ASSESSMENT_OUTPUT_JSON_SCHEMA,
  AI_MENTEE_RELEASE_SECTIONS,
  AI_MENTOR_SECTIONS,
  AI_OUTPUT_SCHEMA_VERSION,
  ASSESSMENT_QUESTIONS,
  ASSESSMENT_VERSION,
  PROMPT_VERSION,
  SCORING_VERSION,
  calculateAssessment,
  filterAssessmentResultForAudience,
  parseAIAssessmentInterpretation,
  projectAIAssessmentSections,
} from "./assessment.ts";
import {
  WHATSAPP_ENGINE,
  enqueueNotification,
  gatewayConfig,
  gatewayConfigured,
  getGatewayQrCode,
  getGatewaySession,
  listGatewayGroups,
  sendGatewayText,
  startGatewaySession,
  toChatId,
  whatsappSettings,
  type NotificationInput,
} from "../_shared/whatsapp-gateway.ts";
import {
  WHATSAPP_TEMPLATE_DEFINITIONS,
  WHATSAPP_TEMPLATE_KEYS,
  renderTemplate,
  sanitizeTemplates,
  templateFor,
} from "../_shared/whatsapp-templates.ts";
import {
  DEFAULT_AUTOMATIONS,
  TRIGGER_DEFINITIONS,
  automationRetiredReason,
  renderAutomation,
  sanitizeAutomation,
} from "../_shared/whatsapp-automations.ts";
import { sanitizeSendWindow, sendWindowFromSettings } from "../_shared/send-window.ts";
import {
  placeTranscript,
  profileNames,
  scanDriveTranscripts,
  summarizePending,
} from "../_shared/meeting-transcripts.ts";
import { MIN_TRANSCRIPT_CHARS, cleanTranscriptText } from "../_shared/meeting-transcripts-rules.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
const fail = (message: string, status = 400) => json({ error: message }, status);
const env = (name: string) => Deno.env.get(name)?.trim() || null;

function keyFromJson(name: string) {
  const raw = env(name);
  if (!raw) return null;
  try {
    return JSON.parse(raw).default ?? null;
  } catch {
    return null;
  }
}
const url = env("SUPABASE_URL")!;
const publicKey = keyFromJson("SUPABASE_PUBLISHABLE_KEYS") ?? env("SUPABASE_ANON_KEY")!;
const secretKey = keyFromJson("SUPABASE_SECRET_KEYS") ?? env("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(url, secretKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

type Context = { userId: string; user: any; db: any; admin: any; request: Request };

async function context(request: Request): Promise<Context> {
  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) throw new Error("Não autenticado.");
  const db = createClient(url, publicKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db.auth.getUser(authorization.slice(7));
  if (error || !data.user) throw new Error("Sessão inválida ou expirada.");
  await requireApprovedAccount(db);
  return { userId: data.user.id, user: data.user, db, admin, request };
}

async function isStaff(c: Context) {
  const [{ data: a }, { data: m }] = await Promise.all([
    c.db.rpc("has_role", { _user_id: c.userId, _role: "admin" }),
    c.db.rpc("has_role", { _user_id: c.userId, _role: "mentor" }),
  ]);
  return !!a || !!m;
}
async function requireStaff(c: Context) {
  if (!(await isStaff(c))) throw new Error("Acesso restrito à administração RISE NOW.");
}
function protectedService(c: Context) {
  return protectedOperations(c, () =>
    createClient(url, publicKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    }),
  );
}
async function trashResource(c: Context, d: any) {
  const result = await protectedService(c).trash(d);
  const googleWarning =
    d.type === "meeting" ? !(await reconcileGoogleCancellations(c.admin)) : false;
  return { ...result, googleWarning };
}
async function protectedAction(c: Context, action: string, d: any) {
  if (action === "authorizeProtectedOperation") return protectedService(c).authorize(d);
  if (action === "listTrash") return protectedService(c).list(d);
  if (action === "moveResourceToTrash") return trashResource(c, d);
  if (action === "restoreTrashResource") return protectedService(c).restore(d);
  throw new Error("Operação inválida.");
}
async function audit(c: Context, action: string, target: string, payload: unknown = null) {
  await c.admin.from("audit_log").insert({ actor_id: c.userId, action, target, payload });
}
const officialMentors = new Set([
  "camilaum@pamarisdigital.com",
  "comunicacao@pamarisdigital.com",
  "ana@pamarisdigital.com",
  "camila@pamarisdigital.com",
]);

const officialMentorDirectory = [
  {
    email: "camilaum@pamarisdigital.com",
    pillar: "Reflexão",
    summary: "Escuta ativa para transformar dilemas em escolhas mais claras.",
    instagram: "https://www.instagram.com/camila.k.um/",
    linkedin: "https://www.linkedin.com/in/camilaum/",
  },
  {
    email: "comunicacao@pamarisdigital.com",
    pillar: "Identidade",
    summary: "Posicionamento e marca pessoal para tornar valor visível.",
    // Ana (29/11): redes da Gabriela entram depois de ela confirmar.
    instagram: null,
    linkedin: null,
  },
  {
    email: "ana@pamarisdigital.com",
    pillar: "Segurança",
    summary: "IA e produtividade traduzidas em ferramentas possíveis.",
    instagram: "https://www.instagram.com/luizamendesemkt/",
    linkedin: "https://www.linkedin.com/in/luiza-mendes-274100431/",
  },
  {
    email: "camila@pamarisdigital.com",
    pillar: "Evolução",
    summary: "Direção, liderança e execução para o próximo nível.",
    instagram: "https://www.instagram.com/camilalrmariano/",
    linkedin: "https://www.linkedin.com/in/camila-lopes-ruiz-mariano-4748598/",
  },
] as const;

async function getMentorDirectory(c: Context) {
  const emails = officialMentorDirectory.map((mentor) => mentor.email);
  const { data, error } = await c.admin
    .from("profiles")
    .select("id, email, display_name, full_name, avatar_url, phone, contact_email, mentor_summary")
    .in("email", emails);
  if (error) throw new Error(error.message);

  const profileByEmail = new Map(
    (data ?? []).map((profile: any) => [String(profile.email).toLowerCase(), profile]),
  );
  return {
    mentors: officialMentorDirectory.flatMap((mentor) => {
      const profile = profileByEmail.get(mentor.email);
      if (!profile) return [];
      return [
        {
          id: profile.id,
          name: profile.display_name || profile.full_name,
          email: profile.contact_email || profile.email,
          phone: profile.phone ?? null,
          avatarUrl: profile.avatar_url ?? null,
          pillar: mentor.pillar,
          summary: String(profile.mentor_summary ?? "").trim() || mentor.summary,
          instagram: mentor.instagram,
          linkedin: mentor.linkedin,
        },
      ];
    }),
  };
}

/**
 * Avanço de cada matrícula na jornada nova. Falha aqui nunca derruba o painel: sem os
 * dados, o painel volta ao campo antigo (`progress_pct`).
 */
async function journeyProgressForDirectory(c: Context, enrollments: any[]) {
  try {
    const ids = enrollments.map((e: any) => e.id);
    if (!ids.length) return new Map<string, { pct: number }>();
    // Auditoria 2: o PostgREST devolve no máximo 1000 linhas; lê o progresso em páginas.
    const readCompleted = async () => {
      const rows: any[] = [];
      for (let from = 0; ; from += 1000) {
        const page = await c.admin
          .from("journey_step_progress")
          .select("enrollment_id, step_key")
          .in("enrollment_id", ids)
          .eq("status", "completed")
          .order("enrollment_id")
          .order("step_key")
          .range(from, from + 999);
        if (page.error) return { data: null, error: page.error };
        rows.push(...(page.data ?? []));
        if ((page.data ?? []).length < 1000) return { data: rows, error: null };
      }
    };
    const [pillars, assignments, completed] = await Promise.all([
      c.admin.from("journey_pillars").select("id, current_published_version_id"),
      c.admin
        .from("enrollment_journey_versions")
        .select("enrollment_id, pillar_id, version_id")
        .in("enrollment_id", ids),
      readCompleted(),
    ]);
    if (pillars.error || assignments.error || completed.error) return new Map();
    const versionIds = new Set<string>();
    for (const p of pillars.data ?? [])
      if (p.current_published_version_id) versionIds.add(p.current_published_version_id);
    for (const a of assignments.data ?? []) versionIds.add(a.version_id);
    if (!versionIds.size) return new Map();
    const steps = await c.admin
      .from("journey_steps")
      .select("version_id, stable_key, required, month_number, access_scope, cohort_id, mentee_id")
      .in("version_id", [...versionIds])
      .is("archived_at", null);
    if (steps.error) return new Map();
    return journeyProgressByEnrollment(
      enrollments.map((e: any) => ({
        id: e.id,
        menteeId: e.mentee?.id ?? null,
        cohortId: e.cohort_id ?? null,
        currentMonth: e.current_month ?? 1,
      })),
      (pillars.data ?? []).map((p: any) => ({
        id: p.id,
        currentPublishedVersionId: p.current_published_version_id ?? null,
      })),
      (assignments.data ?? []).map((a: any) => ({
        enrollmentId: a.enrollment_id,
        pillarId: a.pillar_id,
        versionId: a.version_id,
      })),
      (steps.data ?? []).map((s: any) => ({
        versionId: s.version_id,
        stableKey: s.stable_key,
        required: s.required !== false,
        monthNumber: s.month_number ?? null,
        accessScope: s.access_scope ?? "general",
        cohortId: s.cohort_id ?? null,
        menteeId: s.mentee_id ?? null,
      })),
      (completed.data ?? []).map((r: any) => ({
        enrollmentId: r.enrollment_id,
        stepKey: r.step_key,
      })),
    );
  } catch {
    return new Map();
  }
}

/**
 * Painel da mentora, "RISE 90 parado": participantes ativas sem check-in e sem mudança
 * em metas ou marcos há 14 dias, ou ainda sem objetivo a partir do mês 4. Falha aqui
 * nunca derruba o painel: sem os dados, a seção simplesmente não aparece.
 */
async function rise90StaleForDirectory(c: Context, enrollments: any[]) {
  try {
    const active = enrollments.filter((e: any) => e.status === "ativa" && e.mentee?.id);
    const ids = active.map((e: any) => e.id);
    if (!ids.length) return [];
    const [goals, checkins] = await Promise.all([
      c.admin
        .from("rise90_goals")
        .select(
          "enrollment_id, created_at, updated_at, milestones:rise90_milestones(created_at, updated_at, deleted_at)",
        )
        .in("enrollment_id", ids)
        .is("deleted_at", null),
      c.admin
        .from("rise90_checkins")
        .select("enrollment_id, created_at")
        .in("enrollment_id", ids)
        .order("created_at", { ascending: false })
        .limit(1000),
    ]);
    if (goals.error) return [];
    const dates = new Map<string, string[]>();
    const add = (id: string, ...values: Array<string | null | undefined>) => {
      const list = dates.get(id) ?? [];
      for (const value of values) if (value) list.push(value);
      dates.set(id, list);
    };
    for (const goal of goals.data ?? []) {
      add(goal.enrollment_id, goal.created_at, goal.updated_at);
      for (const milestone of goal.milestones ?? [])
        if (!milestone.deleted_at)
          add(goal.enrollment_id, milestone.created_at, milestone.updated_at);
    }
    const hasGoal = new Set((goals.data ?? []).map((goal: any) => goal.enrollment_id));
    // Sem a tabela de check-ins (migração ainda não aplicada), vale só metas e marcos.
    for (const checkin of checkins.error ? [] : (checkins.data ?? []))
      add(checkin.enrollment_id, checkin.created_at);
    return listRise90Stale(
      active.map((e: any) => ({
        enrollmentId: e.id,
        name: e.mentee?.full_name || e.mentee?.display_name || "Participante",
        month: typeof e.current_month === "number" ? e.current_month : null,
        hasGoal: hasGoal.has(e.id),
        activityDates: dates.get(e.id) ?? [],
      })),
    );
  } catch {
    return [];
  }
}

/**
 * LGPD (F6): a própria pessoa consulta e RETIRA a autorização de WhatsApp, sem depender
 * da equipe. Auditoria 3 (F15, decisão da Ana 27/11): ela também pode VOLTAR a receber,
 * aceitando o texto versionado (WHATSAPP_CONSENT_VERSION), só para o número que a equipe
 * já tinha registrado. A prova fica em `consents` (versão + data) e no histórico.
 */
async function myWhatsAppConsent(c: Context, action: string, d: any = {}) {
  const { data: current, error } = await c.admin
    .from("whatsapp_contact_permissions")
    .select("phone, authorized, recorded_at")
    .eq("user_id", c.userId)
    .maybeSingle();
  if (error) throw new Error("Não foi possível consultar sua autorização de WhatsApp.");
  if (action === "getMyWhatsAppConsent")
    return {
      authorized: current?.authorized === true,
      recordedAt: current?.recorded_at ?? null,
      phone: current?.phone ?? null,
      consentVersion: WHATSAPP_CONSENT_VERSION,
    };
  if (action === "grantMyWhatsAppConsent") {
    if (d?.version !== WHATSAPP_CONSENT_VERSION)
      throw new Error("O texto da autorização mudou. Recarregue a página e leia de novo.");
    if (current?.authorized) return { authorized: true, recordedAt: current.recorded_at ?? null };
    if (!current?.phone)
      throw new Error("Não há número de WhatsApp cadastrado. Fale com a equipe RISE.");
    const grantedAt = new Date().toISOString();
    const failure = new Error("Não foi possível registrar sua autorização agora. Tente novamente.");
    // Ordem segura: primeiro a prova do consentimento, depois o histórico, por último a
    // autorização em si. Se algo falhar, nada é enviado e a pessoa pode tentar de novo.
    const proof = await c.admin.from("consents").insert({
      user_id: c.userId,
      kind: WHATSAPP_CONSENT_VERSION,
      granted: true,
      granted_at: grantedAt,
    });
    if (proof.error) throw failure;
    const history = await c.admin.from("whatsapp_contact_permission_history").insert({
      user_id: c.userId,
      phone: current.phone,
      authorized: true,
      recorded_by: c.userId,
    });
    if (history.error) throw failure;
    const update = await c.admin
      .from("whatsapp_contact_permissions")
      .update({ authorized: true, recorded_by: c.userId, recorded_at: grantedAt })
      .eq("user_id", c.userId);
    if (update.error) throw failure;
    await audit(c, "whatsapp_consent_granted", c.userId, { version: WHATSAPP_CONSENT_VERSION });
    return { authorized: true, recordedAt: grantedAt };
  }
  if (!current?.authorized) return { authorized: false, recordedAt: current?.recorded_at ?? null };
  const now = new Date().toISOString();
  const failure = new Error("Não foi possível retirar a autorização agora. Tente novamente.");
  // Auditoria 2: ordem segura e com erro verificado em cada passo. Primeiro trava os
  // envios pendentes e registra o histórico; só então marca a autorização como retirada.
  // Se algo falhar no meio, a pessoa vê o erro e pode tentar de novo.
  const pending = await c.admin
    .from("whatsapp_notifications")
    .update({
      status: "failed",
      error_message: "Envio bloqueado: autorização de WhatsApp retirada pela pessoa.",
    })
    .eq("recipient_user_id", c.userId)
    .eq("status", "pending");
  if (pending.error) throw failure;
  const history = await c.admin.from("whatsapp_contact_permission_history").insert({
    user_id: c.userId,
    phone: current.phone,
    authorized: false,
    recorded_by: c.userId,
  });
  if (history.error) throw failure;
  const update = await c.admin
    .from("whatsapp_contact_permissions")
    .update({ authorized: false, recorded_by: c.userId, recorded_at: now })
    .eq("user_id", c.userId);
  if (update.error) throw failure;
  return { authorized: false, recordedAt: now };
}

async function getDirectory(c: Context) {
  await requireStaff(c);
  const [mentorRoles, cohorts, phases, specialties, enrollments, allowed, authUsers, accessTrash] =
    await Promise.all([
      c.admin
        .from("user_roles")
        .select(
          "role, profile:profiles(id, full_name, email, title, staff_type, primary_specialty_id, avatar_url, phone, contact_email)",
        )
        .in("role", ["mentor", "admin"]),
      c.admin.from("cohorts").select("*").is("deleted_at", null).order("created_at"),
      c.admin
        .from("phases")
        .select("id, month_number, title, pillar, lessons(id, title, kind, position)")
        .order("month_number"),
      c.admin
        .from("mentor_specialties")
        .select("id, name, category")
        .order("category")
        .order("name"),
      c.admin
        .from("enrollments")
        .select(
          "id, status, progress_pct, current_month, cohort_id, mentee:profiles!enrollments_mentee_id_fkey(id, display_name, full_name, email, profession, profession_visible, avatar_url, phone, contact_email)",
        )
        .order("created_at"),
      c.admin
        .from("allowed_emails")
        .select("id, email, full_name, role, status, created_at, archived_at")
        .order("created_at"),
      c.admin.rpc("directory_auth_metadata"),
      c.admin
        .from("admin_trash")
        .select("id,resource_id")
        .eq("resource_type", "access")
        .is("restored_at", null),
    ]);
  if (mentorRoles.error) throw new Error(mentorRoles.error.message);
  if (cohorts.error) throw new Error(cohorts.error.message);
  if (phases.error) throw new Error(phases.error.message);
  if (specialties.error) throw new Error(specialties.error.message);
  if (enrollments.error) throw new Error(enrollments.error.message);
  const [journeyProgress, rise90Stale] = await Promise.all([
    journeyProgressForDirectory(c, enrollments.data ?? []),
    rise90StaleForDirectory(c, enrollments.data ?? []),
  ]);
  if (allowed.error) throw new Error(allowed.error.message);
  if (authUsers.error) throw new Error(authUsers.error.message);
  if (accessTrash.error) throw new Error("Não foi possível conferir os acessos na lixeira.");
  const specialtyById = new Map((specialties.data ?? []).map((x: any) => [x.id, x.name]));
  const staff = (mentorRoles.data ?? [])
    .flatMap((row: any) => {
      const p = row.profile;
      if (!p || !officialMentors.has(String(p.email).toLowerCase())) return [];
      return [
        {
          id: p.id,
          name: p.full_name,
          email: p.email,
          isAdmin: true,
          staffType: p.staff_type,
          specialtyId: p.primary_specialty_id,
          specialty: specialtyById.get(p.primary_specialty_id) ?? p.title ?? null,
          avatarUrl: p.avatar_url ?? null,
          phone: p.phone ?? null,
          contactEmail: p.contact_email ?? null,
        },
      ];
    })
    .sort((a: any, b: any) => a.name.localeCompare(b.name));
  const authByEmail = new Map(
    (authUsers.data ?? []).map((entry: any) => [String(entry.email).toLowerCase(), entry]),
  );
  return {
    isAdmin: true,
    me: c.userId,
    staff,
    access: (allowed.data ?? []).map((entry: any) => {
      const user = authByEmail.get(String(entry.email).toLowerCase());
      return {
        id: entry.id,
        userId: user?.id ?? null,
        name: entry.full_name || String(entry.email).split("@")[0],
        email: entry.email,
        role: entry.role,
        status:
          entry.status !== "approved" ||
          (user?.banned_until && Date.parse(user.banned_until) > Date.now())
            ? "revogado"
            : user?.confirmed_at
              ? "ativo"
              : "aguardando",
        createdAt: entry.created_at,
        archivedAt: entry.archived_at ?? null,
        trashId: accessTrash.data?.find((item: any) => item.resource_id === entry.id)?.id ?? null,
        phone:
          enrollments.data?.find((item: any) => item.mentee?.id === user?.id)?.mentee?.phone ??
          staff.find((item: any) => item.id === user?.id)?.phone ??
          null,
        cohortId:
          enrollments.data?.find((item: any) => item.mentee?.id === user?.id)?.cohort_id ?? null,
      };
    }),
    specialties: specialties.data ?? [],
    cohorts: cohorts.data ?? [],
    phases: (phases.data ?? []).map((p: any) => ({
      ...p,
      lessons: [...(p.lessons ?? [])].sort((a, b) => a.position - b.position),
    })),
    enrollments: (enrollments.data ?? []).map((e: any) => ({
      id: e.id,
      status: e.status,
      progress: journeyProgress.get(e.id)?.pct ?? e.progress_pct,
      month: e.current_month,
      cohortId: e.cohort_id,
      menteeId: e.mentee?.id,
      name: e.mentee?.full_name || e.mentee?.display_name || "",
      email: e.mentee?.email ?? "",
      profession: e.mentee?.profession_visible ? (e.mentee?.profession ?? "") : "",
      avatarUrl: e.mentee?.avatar_url ?? null,
      phone: e.mentee?.phone ?? null,
      contactEmail: e.mentee?.contact_email ?? null,
    })),
    rise90Stale,
  };
}

/** Erros do convite (Supabase Auth, em inglês) em português claro. */
function inviteErrorMessage(error: any) {
  const code = String(error?.code ?? "");
  const message = String(error?.message ?? "");
  const status = Number(error?.status ?? 0);
  if (code === "email_exists" || /already (been )?registered|already exists/i.test(message))
    return "Este email já tem uma conta na plataforma. Use “Enviar nova senha” para a pessoa entrar.";
  if (code === "over_email_send_rate_limit" || status === 429 || /rate limit/i.test(message))
    return "Muitos convites enviados em pouco tempo. Aguarde alguns minutos e tente de novo.";
  if (code === "email_address_invalid" || /invalid.*email|email.*invalid/i.test(message))
    return "Este email não é válido. Confira o endereço e tente de novo.";
  return "Não foi possível enviar o convite agora. Tente de novo em instantes.";
}

async function createMember(c: Context, d: any) {
  await requireStaff(c);
  if (!["mentee", "mentor"].includes(d.memberType)) throw new Error("Tipo de acesso inválido.");
  const email = String(d.email ?? "")
    .trim()
    .toLowerCase();
  if (d.memberType === "mentor" && !officialMentors.has(email))
    return {
      ok: false,
      error: "Por enquanto, somente as quatro mentoras oficiais podem receber acesso.",
    };
  const { data: existing } = await c.admin
    .from("profiles")
    .select("id, claimed")
    .eq("email", email)
    .maybeSingle();
  if (existing?.claimed) return { ok: false, error: "Este email já tem acesso à plataforma." };
  const role = d.memberType === "mentee" ? "mentee" : "admin";
  const { error: inviteRowError } = await c.admin.from("allowed_emails").upsert(
    {
      email,
      full_name: String(d.fullName).trim(),
      role,
      status: "approved",
      invited_by: c.userId,
    },
    { onConflict: "email" },
  );
  if (inviteRowError) throw new Error(inviteRowError.message);
  const appBase = env("APP_BASE_URL") ?? "https://board.mentoriarisenow.com.br";
  // ?invited=1: a tela de senha mostra "Primeiro acesso" em vez de "Recuperação de acesso".
  const inviteRedirect = new URL("/reset-password", appBase);
  inviteRedirect.searchParams.set("invited", "1");
  const { data: created, error } = await c.admin.auth.admin.inviteUserByEmail(email, {
    redirectTo: inviteRedirect.toString(),
    data: {
      full_name: d.fullName,
      phone: d.phone ?? null,
      member_type: d.memberType,
      staff_type: d.memberType === "mentee" ? null : "mentor",
    },
  });
  if (error || !created.user) {
    await c.admin.from("allowed_emails").update({ status: "revoked" }).eq("email", email);
    return { ok: false, error: inviteErrorMessage(error) };
  }
  const { error: profileContactError } = await c.admin
    .from("profiles")
    .update({ phone: d.phone ?? null })
    .eq("id", created.user.id);
  if (profileContactError) throw new Error(profileContactError.message);
  if (d.memberType === "mentee") {
    const { data: program, error: programError } = await c.admin
      .from("programs")
      .select("id")
      .limit(1)
      .maybeSingle();
    if (programError) throw new Error(programError.message);
    if (program) {
      const { error: enrollmentError } = await c.admin.from("enrollments").insert({
        mentee_id: created.user.id,
        program_id: program.id,
        cohort_id: d.cohortId ?? null,
        mentor_id: null,
      });
      if (enrollmentError) throw new Error(enrollmentError.message);
    }
  } else {
    const { data: specialty, error: specialtyError } = d.specialtyId
      ? await c.admin
          .from("mentor_specialties")
          .select("name")
          .eq("id", d.specialtyId)
          .maybeSingle()
      : { data: null, error: null };
    if (specialtyError) throw new Error(specialtyError.message);
    const { error: profileRoleError } = await c.admin
      .from("profiles")
      .update({
        staff_type: "mentor",
        primary_specialty_id: d.specialtyId ?? null,
        pillar: specialty?.name ?? null,
        title: specialty?.name ? `Mentora de ${specialty.name}` : "Mentora",
      })
      .eq("id", created.user.id);
    if (profileRoleError) throw new Error(profileRoleError.message);
  }
  await audit(c, "member_invited", email, {
    memberType: d.memberType,
    specialtyId: d.specialtyId ?? null,
  });
  // "Conta criada" por WhatsApp foi removido: no convite a pessoa ainda não autorizou o
  // WhatsApp, então a mensagem nunca saía. O e-mail de convite cobre esse aviso.
  return { ok: true };
}

async function createMentorSpecialty(c: Context, d: any) {
  await requireStaff(c);
  const { data, error } = await c.admin
    .from("mentor_specialties")
    .insert({ name: String(d.name).trim(), category: d.category, created_by: c.userId })
    .select("id, name, category")
    .single();
  if (error)
    return {
      ok: false,
      error: error.code === "23505" ? "Este pilar ou assunto já está cadastrado." : error.message,
    };
  await audit(c, "mentor_specialty_created", data.id, d);
  return { ok: true, specialty: data };
}

async function updateEnrollment(c: Context, d: any) {
  await requireStaff(c);
  const patch: any = {};
  if (d.cohortId !== undefined) patch.cohort_id = d.cohortId;
  if (d.status) patch.status = d.status;
  const { data, error } = await c.admin
    .from("enrollments")
    .update(patch)
    .eq("id", d.enrollmentId)
    .select("mentee_id")
    .single();
  if (error) throw new Error(error.message);
  if (d.status) {
    const { error: authError } = await c.admin.auth.admin.updateUserById(data.mentee_id, {
      ban_duration: d.status === "ativa" ? "none" : "876000h",
    });
    if (authError) throw new Error(authError.message);
  }
  await audit(c, "enrollment_updated", d.enrollmentId, patch);
  return { ok: true };
}

async function updateAccess(c: Context, d: any) {
  await requireStaff(c);
  const enabled = d.enabled === true;
  const { data: invite, error } = await c.admin
    .from("allowed_emails")
    .update({ status: enabled ? "approved" : "revoked" })
    .eq("id", d.accessId)
    .is("archived_at", null)
    .select("email")
    .single();
  if (error)
    throw new Error(
      error.code === "PGRST116"
        ? "Este acesso está excluído. Restaure-o antes de alterar o status."
        : error.message,
    );
  const { data: users, error: usersError } = await c.admin.auth.admin.listUsers({
    page: 1,
    perPage: 1000,
  });
  if (usersError) throw new Error(usersError.message);
  const user = users.users.find(
    (candidate: any) =>
      String(candidate.email).toLowerCase() === String(invite.email).toLowerCase(),
  );
  if (user) {
    const { error: authError } = await c.admin.auth.admin.updateUserById(user.id, {
      ban_duration: enabled ? "none" : "876000h",
    });
    if (authError) throw new Error(authError.message);
  }
  await audit(c, enabled ? "access_activated" : "access_revoked", d.accessId);
  return { ok: true };
}

/**
 * Retorno salvo em uma entrega → aviso dentro da plataforma para a participante
 * (Ana, 29/11). "Aprovar" e "Solicitar ajustes" já avisam pelo gatilho do banco
 * (on_submission_reviewed); isto cobre o "Salvar retorno", que não muda o status.
 * Sem WhatsApp.
 */
async function notifySubmissionFeedback(c: Context, d: any) {
  await requireStaff(c);
  const id = String(d?.submissionId ?? "");
  if (!id) throw new Error("Entrega não informada.");
  // Lê com a sessão de quem pediu: só avisa sobre entregas que essa pessoa pode ver.
  const { data: sub, error } = await c.db
    .from("submissions")
    .select("id, feedback, enrollment:enrollments(mentee_id), deliverable:deliverables(title)")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error("Não foi possível conferir a entrega.");
  if (!sub) throw new Error("Entrega não encontrada.");
  const menteeId = sub.enrollment?.mentee_id;
  if (!menteeId || !String(sub.feedback ?? "").trim()) return { ok: true, notified: false };
  const title = "Sua entrega recebeu retorno da mentora";
  const body = sub.deliverable?.title ?? "Entrega";
  // Vários cliques em "Salvar retorno" não viram vários avisos: um aviso não lido basta.
  const { data: unread, error: unreadError } = await c.admin
    .from("notifications")
    .select("id")
    .eq("user_id", menteeId)
    .eq("type", "submission")
    .eq("title", title)
    .eq("body", body)
    .is("read_at", null)
    .limit(1);
  if (unreadError) throw new Error("Retorno salvo, mas não foi possível avisar a participante.");
  if (unread?.length) return { ok: true, notified: false };
  const { error: insertError } = await c.admin
    .from("notifications")
    .insert({ user_id: menteeId, type: "submission", title, body, link: "entregas" });
  if (insertError) throw new Error("Retorno salvo, mas não foi possível avisar a participante.");
  await audit(c, "submission_feedback_notified", id);
  return { ok: true, notified: true };
}

type ArchivedEnrollmentState = { id: string; status: string };

async function setAccessArchived(c: Context, d: any) {
  await requireStaff(c);
  const id = String(d.accessId ?? "");
  if (d.archived === true) return trashResource(c, { type: "access", id, proof: d.proof });
  const target = await c.admin
    .from("admin_trash")
    .select("id")
    .eq("resource_type", "access")
    .eq("resource_id", id)
    .is("restored_at", null)
    .single();
  if (target.error || !target.data) throw new Error("Este acesso não está na lixeira.");
  return protectedService(c).restore({ id: target.data.id, proof: d.proof });
}

/**
 * F1: definir a senha de outra pessoa direto pelo servidor permitia que qualquer
 * pessoa da equipe entrasse na conta de outra (inclusive mentoras e administradora).
 * Nenhuma tela usa esta ação: a equipe envia o LINK de recuperação, e a própria pessoa
 * cria a senha. A ação fica desligada e a tentativa é registrada na auditoria.
 */
async function resetMemberPassword(c: Context, d: any) {
  await requireStaff(c);
  await audit(c, "password_reset_blocked", String(d?.userId ?? ""));
  throw new Error(
    "Por segurança, a senha não é mais definida pela equipe. Use “Enviar nova senha”: a pessoa recebe um link para criar a própria senha.",
  );
}

/**
 * Registra as notificações na fila. O envio fica só com o rise-cron, que respeita o
 * ritmo anti-bloqueio (pausa aleatória de 20 a 90 s e no máximo 30 por hora no privado).
 * Ana, 29/11: nada de rajadas saindo direto daqui.
 */
async function queueNotifications(inputs: NotificationInput[]) {
  if (!gatewayConfigured() || !inputs.length) return;
  for (const input of inputs) await enqueueNotification(admin, input);
}

async function whatsappProfile(userId: string) {
  const { data } = await admin
    .from("profiles")
    .select("id, full_name, display_name, phone")
    .eq("id", userId)
    .maybeSingle();
  return data
    ? {
        id: data.id,
        name: (data.display_name || data.full_name || "").trim().split(/\s+/)[0] || "",
        fullName: data.display_name || data.full_name || "Uma pessoa participante",
        phone: data.phone,
      }
    : null;
}

async function notifyStageCompleted(enrollmentId: string, menteeId: string, stepKey: string) {
  try {
    if (!gatewayConfigured()) return;
    const settings = await whatsappSettings(admin);
    // O parabéns à própria participante (enabled_stage_completed_mentee) foi desligado.
    // Ana, 29/11: ruído e cara de spam. Só as mentoras recebem o aviso.
    const toMentors = !!settings?.enabled_stage_completed_mentor;
    if (!toMentors) return;

    const [{ data: step }, mentee] = await Promise.all([
      admin
        .from("journey_steps")
        .select("title")
        .eq("stable_key", stepKey)
        .is("archived_at", null)
        .limit(1)
        .maybeSingle(),
      whatsappProfile(menteeId),
    ]);
    const title = step?.title ?? "Etapa da jornada";
    const base = gatewayConfig().appBase;
    const mentorLink = buildLink(base, { view: "gestao-jornada", step: stepKey });
    const inputs: NotificationInput[] = [];

    if (toMentors) {
      const mentorIds = new Set<string>();
      const [{ data: enrollment }, { data: steps }] = await Promise.all([
        admin.from("enrollments").select("mentor_id").eq("id", enrollmentId).maybeSingle(),
        admin
          .from("journey_steps")
          .select("version:journey_versions!inner(pillar:journey_pillars!inner(mentor_id))")
          .eq("stable_key", stepKey)
          .limit(20),
      ]);
      if (enrollment?.mentor_id) mentorIds.add(enrollment.mentor_id);
      for (const row of steps ?? [])
        if (row.version?.pillar?.mentor_id) mentorIds.add(row.version.pillar.mentor_id);
      for (const mentorId of mentorIds) {
        const mentor = await whatsappProfile(mentorId);
        if (!mentor) continue;
        inputs.push({
          eventType: "stage_completed_mentor",
          recipientId: mentor.id,
          recipientRole: "mentor",
          phone: mentor.phone,
          referenceType: "journey_step",
          referenceId: stepKey,
          idempotencyKey: `stage_completed_mentor:${enrollmentId}:${stepKey}:${mentor.id}`,
          targetUrl: mentorLink,
          message: renderTemplate("stage_completed_mentor", settings?.message_templates, {
            nome: mentor.name,
            participante: mentee?.fullName ?? "Uma pessoa participante",
            etapa: title,
            link: mentorLink,
          }),
        });
      }
    }
    await queueNotifications(inputs);
  } catch (error) {
    console.error("[WhatsApp] Stage completion notification failed", error);
  }
}

function buildLink(base: string, params: Record<string, string>) {
  const target = new URL("/", base);
  for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
  return target.toString();
}

async function linkedJourneyDates(c: Context, keys: string[]) {
  const dates = new Map<string, string>();
  if (!keys.length) return dates;
  const result = await c.db
    .from("meetings")
    .select("journey_step_key,scheduled_at")
    .is("deleted_at", null)
    .in("journey_step_key", keys)
    .order("scheduled_at");
  if (result.error) throw new Error("Não foi possível atualizar as datas da Agenda.");
  for (const meeting of result.data ?? []) {
    const old = dates.get(meeting.journey_step_key);
    if (!old || Date.parse(old) < Date.now())
      dates.set(meeting.journey_step_key, meeting.scheduled_at);
  }
  return dates;
}

/** Previsão da etapa ("14 a 23/12") na versão da jornada que a participante segue. */
async function nextStepForecast(c: Context, step: any): Promise<string | null> {
  try {
    if (!step?.pillarId || !step?.enrollmentId) return null;
    const [assignment, pillar] = await Promise.all([
      c.admin
        .from("enrollment_journey_versions")
        .select("version_id")
        .eq("enrollment_id", step.enrollmentId)
        .eq("pillar_id", step.pillarId)
        .maybeSingle(),
      c.admin
        .from("journey_pillars")
        .select("current_published_version_id")
        .eq("id", step.pillarId)
        .maybeSingle(),
    ]);
    const versionId =
      assignment.data?.version_id ?? pillar.data?.current_published_version_id ?? null;
    if (!versionId) return null;
    const { data } = await c.admin
      .from("journey_steps")
      .select("forecast_label")
      .eq("version_id", versionId)
      .eq("stable_key", step.stepKey)
      .maybeSingle();
    return data?.forecast_label ?? null;
  } catch {
    return null;
  }
}

/**
 * Período do 1:1 de cada etapa da participante (migration 20261221120000_periodo_do_1a1).
 * Abre quando a etapa anterior é concluída e dura 14 dias. Falha aqui não derruba a tela.
 */
async function oneToOneWindows(
  admin: any,
  enrollmentId: string | null | undefined,
): Promise<Map<string, { opensOn: string; closesOn: string }>> {
  const windows = new Map<string, { opensOn: string; closesOn: string }>();
  if (!enrollmentId) return windows;
  try {
    const { data, error } = await admin
      .from("one_to_one_windows")
      .select("step_key, opens_on, closes_on")
      .eq("enrollment_id", enrollmentId);
    if (error) return windows;
    for (const w of data ?? [])
      windows.set(String(w.step_key), { opensOn: w.opens_on, closesOn: w.closes_on });
  } catch {
    // A tabela pode ainda não existir enquanto a migration não for aplicada.
  }
  return windows;
}

async function journeyAction(c: Context, action: string, d: any) {
  if (action === "updateJourneyPillar") {
    await requireStaff(c);
    const name = String(d.name ?? "")
      .trim()
      .slice(0, 100);
    if (!name) throw new Error("Informe o nome do pilar.");
    const result = await c.admin
      .from("journey_pillars")
      .update({ name })
      .eq("id", String(d.pillarId ?? ""))
      .eq("name", String(d.expectedName ?? ""))
      .select("id")
      .maybeSingle();
    if (result.error) throw new Error("Não foi possível salvar o pilar.");
    if (!result.data)
      throw new Error("Este pilar foi alterado. Atualize a página e tente novamente.");
    await audit(c, "journey_pillar_updated", String(d.pillarId), { name });
    return { ok: true };
  }
  if (action === "getNextJourneyStep") {
    const { data, error } = await c.db.rpc("get_next_journey_step");
    if (error) throw new Error(error.message);
    if (data?.stepKey) {
      const linked = await c.db
        .from("meetings")
        .select("scheduled_at")
        .is("deleted_at", null)
        .eq("journey_step_key", data.stepKey)
        .order("scheduled_at");
      if (linked.error) throw new Error(linked.error.message);
      let date: string | null = null;
      for (const m of linked.data ?? []) {
        if (!date || Date.parse(date) < Date.now()) date = m.scheduled_at;
      }
      if (date) data.scheduledAt = date;
      if (!data.scheduledAt) {
        data.forecastLabel = await nextStepForecast(c, data);
        data.bookingWindow =
          (await oneToOneWindows(c.admin, data.enrollmentId)).get(String(data.stepKey)) ?? null;
      }
    }
    return data;
  }
  if (action === "saveJourneyDraft") {
    await requireStaff(c);
    const expectedRevision = Number(d.expectedRevision ?? d.revision);
    if (!Number.isInteger(expectedRevision))
      throw new Error("Revisão do rascunho inválida. Recarregue a página e tente novamente.");
    const { data, error } = await c.db.rpc("save_journey_draft", {
      p_pillar_id: d.pillarId,
      p_expected_revision: expectedRevision,
      p_steps: d.steps,
      p_proof_hash: d.proof ? await proofHash(d.proof) : null,
    });
    if (error) throw new Error(error.message);
    return { ok: true, revision: data };
  }
  if (action === "publishJourneyDraft") {
    await requireStaff(c);
    const expectedRevision = Number(d.expectedRevision ?? d.revision);
    if (!Number.isInteger(expectedRevision))
      throw new Error("Revisão da publicação inválida. Recarregue a página e tente novamente.");
    const { data, error } = await c.db.rpc("publish_journey_draft", {
      p_pillar_id: d.pillarId,
      p_expected_revision: expectedRevision,
      p_apply_active: !!d.applyActive,
    });
    if (error) throw new Error(error.message);
    return { ok: true, versionId: data };
  }
  if (action === "startJourneyStep") {
    const { data: enrollment } = await c.db
      .from("enrollments")
      .select("id")
      .eq("id", d.enrollmentId)
      .eq("mentee_id", c.userId)
      .maybeSingle();
    if (!enrollment) throw new Error("Matrícula não encontrada.");
    const { error } = await c.db.from("journey_step_progress").upsert(
      {
        enrollment_id: d.enrollmentId,
        step_key: d.stepKey,
        status: "in_progress",
        started_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "enrollment_id,step_key" },
    );
    if (error) throw new Error(error.message);
    return { ok: true };
  }
  if (action === "confirmJourneyStep") {
    await requireStaff(c);
    const now = new Date().toISOString();
    const [{ data: previous }, { data: enrollment }] = await Promise.all([
      c.admin
        .from("journey_step_progress")
        .select("status")
        .eq("enrollment_id", d.enrollmentId)
        .eq("step_key", d.stepKey)
        .maybeSingle(),
      c.admin.from("enrollments").select("mentee_id").eq("id", d.enrollmentId).single(),
    ]);
    const { error } = await c.admin.from("journey_step_progress").upsert(
      {
        enrollment_id: d.enrollmentId,
        step_key: d.stepKey,
        status: "completed",
        completed_at: now,
        confirmed_by: c.userId,
        confirmation_source: "mentor",
        updated_at: now,
      },
      { onConflict: "enrollment_id,step_key" },
    );
    if (error) throw new Error(error.message);
    if (previous?.status !== "completed" && enrollment?.mentee_id)
      await notifyStageCompleted(d.enrollmentId, enrollment.mentee_id, d.stepKey);
    return { ok: true };
  }
  if (action === "reopenJourneyStep") {
    // A mentora desfaz uma conclusão (ex.: a pessoa faltou ao encontro). A marcação
    // mentor_reopened impede que a conclusão automática do encontro refaça a conclusão.
    await requireStaff(c);
    const { data, error } = await c.admin
      .from("journey_step_progress")
      .update({
        status: "not_started",
        completed_at: null,
        confirmed_by: c.userId,
        confirmation_source: "mentor_reopened",
        updated_at: new Date().toISOString(),
      })
      .eq("enrollment_id", String(d.enrollmentId ?? ""))
      .eq("step_key", String(d.stepKey ?? ""))
      .eq("status", "completed")
      .select("enrollment_id")
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return { ok: false, error: "Esta etapa não está concluída para essa pessoa." };
    await audit(c, "journey_step_reopened", `${d.enrollmentId}:${d.stepKey}`);
    return { ok: true };
  }
  if (action !== "getJourneyEditor") throw new Error("Ação de jornada inválida.");
  await requireStaff(c);
  const { data: pillars, error: pe } = await c.admin
    .from("journey_pillars")
    .select(
      "id, program_id, name, position, mentor_id, current_published_version_id, mentor:profiles!journey_pillars_mentor_id_fkey(full_name)",
    )
    .order("position");
  if (pe) throw new Error(pe.message);
  const selected = (pillars ?? []).find((p: any) => p.id === d?.pillarId) ?? pillars?.[0];
  if (!selected)
    return {
      isAdmin: true,
      pillars: [],
      selected: null,
      revision: 0,
      steps: [],
      affectedActive: 0,
      publishedStepKeys: [],
      confirmations: [],
    };
  const { data: draft, error: de } = await c.admin
    .from("journey_versions")
    .select("id, revision, updated_at")
    .eq("pillar_id", selected.id)
    .eq("status", "draft")
    .single();
  if (de) throw new Error(de.message);
  const [{ data: steps }, { data: publishedSteps }, { count: affectedActive }] = await Promise.all([
    c.admin
      .from("journey_steps")
      .select("*")
      .eq("version_id", draft.id)
      .is("archived_at", null)
      .order("position"),
    selected.current_published_version_id
      ? c.admin
          .from("journey_steps")
          .select("*")
          .eq("version_id", selected.current_published_version_id)
          .is("archived_at", null)
          .order("position")
      : Promise.resolve({ data: [] }),
    c.admin
      .from("enrollments")
      .select("id", { count: "exact", head: true })
      .eq("program_id", selected.program_id)
      .eq("status", "ativa"),
  ]);
  const cleanText = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const cleanNullableText = (value: unknown) => cleanText(value) || null;
  const comparable = (s: any) =>
    JSON.stringify({
      stable_key: s?.stable_key ?? null,
      title: cleanText(s?.title),
      format: s?.format ?? null,
      impact_lead: cleanText(s?.impact_lead),
      impact_highlight: cleanText(s?.impact_highlight),
      impact_tail: cleanText(s?.impact_tail),
      description: cleanText(s?.description),
      responsible_name: cleanNullableText(s?.responsible_name),
      duration_minutes: s?.duration_minutes ?? null,
      resource_type: cleanNullableText(s?.resource_type),
      resource_id: cleanNullableText(s?.resource_id),
      resource_url: cleanNullableText(s?.resource_url),
      scheduled_at: s?.scheduled_at ?? null,
      forecast_label: cleanNullableText(s?.forecast_label),
      release_at: s?.release_at ?? null,
      completion_rule: s?.completion_rule ?? null,
      required: s?.required ?? true,
      month_number: s?.month_number ?? 1,
      cover_path: s?.cover_path ?? null,
      cover_path_light: s?.cover_path_light ?? null,
      cover_path_dark: s?.cover_path_dark ?? null,
      media_path: s?.media_path ?? null,
      summary: cleanText(s?.summary),
      topics: Array.isArray(s?.topics)
        ? s.topics.map((topic: unknown) => cleanText(topic)).filter(Boolean)
        : [],
      materials: Array.isArray(s?.materials)
        ? s.materials.map((material: any) => ({
            id: material?.id ?? null,
            title: cleanText(material?.title),
            url: cleanNullableText(material?.url),
            filePath: material?.filePath ?? material?.file_path ?? null,
          }))
        : [],
      access_scope: s?.access_scope ?? "general",
      cohort_id: s?.cohort_id ?? null,
      mentee_id: s?.mentee_id ?? null,
    });
  const publishedByKey = new Map(
    (publishedSteps ?? []).map((s: any, index: number) => [
      s.stable_key,
      { signature: comparable(s), order: index },
    ]),
  );
  const publishedStepKeys = (steps ?? [])
    .filter((s: any, index: number) => {
      const published = publishedByKey.get(s.stable_key) as
        { signature: string; order: number } | undefined;
      return !!published && published.order === index && published.signature === comparable(s);
    })
    .map((s: any) => s.stable_key);
  const confirmableKeys = (steps ?? [])
    .filter((s: any) => s.completion_rule === "mentor_confirmation")
    .map((s: any) => s.stable_key);
  let confirmations: any[] = [];
  let autoCompleted: any[] = [];
  if (confirmableKeys.length) {
    const { data: automatic, error: automaticError } = await c.admin
      .from("journey_step_progress")
      .select(
        "enrollment_id, step_key, completed_at, enrollment:enrollments!inner(mentee:profiles!enrollments_mentee_id_fkey(full_name))",
      )
      .in("step_key", confirmableKeys)
      .eq("status", "completed")
      .in("confirmation_source", ["meeting_auto", "onboarding_backfill"])
      .gt("completed_at", new Date(Date.now() - 30 * 86_400_000).toISOString())
      .order("completed_at", { ascending: false });
    if (automaticError) throw new Error(automaticError.message);
    const stepTitles = new Map((steps ?? []).map((s: any) => [s.stable_key, s.title]));
    autoCompleted = (automatic ?? []).map((x: any) => ({
      enrollmentId: x.enrollment_id,
      stepKey: x.step_key,
      completedAt: x.completed_at,
      menteeName: x.enrollment?.mentee?.full_name ?? "Participante",
      stepTitle: stepTitles.get(x.step_key) ?? "Etapa",
    }));
    const { data: pending } = await c.admin
      .from("journey_step_progress")
      .select(
        "enrollment_id, step_key, status, updated_at, enrollment:enrollments!inner(mentee:profiles!enrollments_mentee_id_fkey(full_name))",
      )
      .in("step_key", confirmableKeys)
      .in("status", ["in_progress", "awaiting_confirmation"])
      .order("updated_at");
    const titles = new Map((steps ?? []).map((s: any) => [s.stable_key, s.title]));
    confirmations = (pending ?? []).map((x: any) => ({
      enrollmentId: x.enrollment_id,
      stepKey: x.step_key,
      status: x.status,
      updatedAt: x.updated_at,
      menteeName: x.enrollment?.mentee?.full_name ?? "Participante",
      stepTitle: titles.get(x.step_key) ?? "Etapa",
    }));
  }
  const [coverUrls, calendarDates] = await Promise.all([
    signedBatch(
      (steps ?? []).flatMap((s: any) => [s.cover_path, s.cover_path_light, s.cover_path_dark]),
    ),
    linkedJourneyDates(
      c,
      (steps ?? []).map((s: any) => s.stable_key),
    ),
  ]);
  const mapped = (steps ?? []).map((s: any) => ({
    stableKey: s.stable_key,
    title: s.title,
    format: s.format,
    impactLead: s.impact_lead ?? "",
    impactHighlight: s.impact_highlight ?? "",
    impactTail: s.impact_tail ?? "",
    description: s.description ?? "",
    responsibleName: s.responsible_name,
    durationMinutes: s.duration_minutes,
    resourceType: s.resource_type,
    resourceId: s.resource_id,
    resourceUrl: s.resource_url,
    scheduledAt: s.scheduled_at,
    calendarScheduledAt: calendarDates.get(s.stable_key) ?? null,
    forecastLabel: s.forecast_label ?? null,
    releaseAt: s.release_at,
    completionRule: s.completion_rule,
    required: s.required,
    monthNumber: s.month_number,
    coverPath: s.cover_path,
    coverUrl: typeof s.cover_path === "string" ? (coverUrls.get(s.cover_path) ?? null) : null,
    coverPathLight: s.cover_path_light,
    coverUrlLight:
      typeof s.cover_path_light === "string" ? (coverUrls.get(s.cover_path_light) ?? null) : null,
    coverPathDark: s.cover_path_dark,
    coverUrlDark:
      typeof s.cover_path_dark === "string" ? (coverUrls.get(s.cover_path_dark) ?? null) : null,
    mediaPath: s.media_path,
    summary: s.summary ?? "",
    topics: s.topics ?? [],
    materials: s.materials ?? [],
    accessScope: s.access_scope ?? "general",
    cohortId: s.cohort_id,
    menteeId: s.mentee_id,
  }));
  return {
    isAdmin: true,
    pillars: (pillars ?? []).map((p: any) => ({
      id: p.id,
      name: p.name,
      mentorName: p.mentor?.full_name ?? "Responsável ainda não vinculada",
    })),
    selected: {
      id: selected.id,
      name: selected.name,
      mentorName: selected.mentor?.full_name ?? "Responsável ainda não vinculada",
      publishedVersionId: selected.current_published_version_id,
    },
    revision: draft.revision,
    updatedAt: draft.updated_at,
    steps: mapped,
    affectedActive: affectedActive ?? 0,
    publishedStepKeys,
    confirmations,
    autoCompleted,
  };
}

const videoFormats = new Set([
  "recorded_class",
  "collective_recording",
  "cohort_onboarding",
  "individual_1_1",
]);
async function signed(path: string | null) {
  if (!path) return null;
  const { data, error } = await admin.storage.from("journey-content").createSignedUrl(path, 3600);
  if (error) throw new Error("Não foi possível preparar o acesso ao arquivo. Tente novamente.");
  return data?.signedUrl ?? null;
}

async function signedBatch(paths: Array<string | null | undefined>) {
  const unique = [
    ...new Set(paths.filter((path): path is string => typeof path === "string" && path.length > 0)),
  ];
  const urls = new Map<string, string | null>();
  if (!unique.length) return urls;

  const { data, error } = await admin.storage
    .from("journey-content")
    .createSignedUrls(unique, 3600);
  if (error || !data) throw new Error("Não foi possível carregar as capas. Tente novamente.");

  data.forEach((item: any, index: number) => {
    const path = typeof item.path === "string" ? item.path : unique[index];
    urls.set(path, typeof item.signedUrl === "string" ? item.signedUrl : null);
  });
  return urls;
}
async function drivePlaybackUrl(
  userId: string,
  authorization: string,
  contentId: string,
  revision: number,
) {
  const ticket = await createMediaTicket(
    {
      userId,
      contentId,
      revision,
      sessionId: mediaSessionId(authorization),
      expiresAt: Date.now() + 6 * 3600_000,
    },
    env("APP_USER_CONNECTION_KEY_SECRET") ?? env("SUPABASE_SERVICE_ROLE_KEY")!,
  );
  return `${url}/functions/v1/rise-media?ticket=${encodeURIComponent(ticket)}`;
}

async function loadLibrary(
  c: Context,
  includeAssets = true,
  selection?: { stepKey: string; contentId?: string },
) {
  const userId = c.userId;
  const authorization = c.request.headers.get("Authorization") ?? "";
  const { data: enrollment, error } = await admin
    .from("enrollments")
    .select("id, program_id, cohort_id, mentee_id, current_month, status, created_at")
    .eq("mentee_id", userId)
    .neq("status", "desativada")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!enrollment) return null;
  const [pillarsResult, assignmentsResult, progressResult, stepDoneResult] = await Promise.all([
    admin
      .from("journey_pillars")
      .select("id, name, position, current_published_version_id")
      .eq("program_id", enrollment.program_id)
      .order("position"),
    admin
      .from("enrollment_journey_versions")
      .select("pillar_id, version_id")
      .eq("enrollment_id", enrollment.id),
    admin
      .from("journey_content_progress")
      .select("step_key, current_seconds, duration_seconds, completed")
      .eq("enrollment_id", enrollment.id)
      .eq("user_id", userId),
    admin
      .from("journey_step_progress")
      .select("step_key")
      .eq("enrollment_id", enrollment.id)
      .eq("status", "completed"),
  ]);
  for (const result of [pillarsResult, assignmentsResult, progressResult, stepDoneResult])
    if (result.error) throw new Error(result.error.message);
  // Etapa concluída na jornada (mentora, encontro, mapeamento) conta como concluída
  // em todas as telas, mesmo sem progresso de conteúdo.
  const stepDone = new Set((stepDoneResult.data ?? []).map((x: any) => String(x.step_key)));
  const pillars = pillarsResult.data;
  const assignments = assignmentsResult.data;
  const progress = progressResult.data;
  const assigned = new Map((assignments ?? []).map((x: any) => [x.pillar_id, x.version_id]));
  const versions = new Map<string, any>();
  for (const p of pillars ?? []) {
    const id = assigned.get(p.id) ?? p.current_published_version_id;
    if (id) versions.set(id, p);
  }
  if (!versions.size)
    return { enrollmentId: enrollment.id, currentMonth: enrollment.current_month, items: [] };
  const { data: steps, error: se } = await admin
    .from("journey_steps")
    .select(
      "version_id, stable_key, title, format, description, summary, responsible_name, duration_minutes, month_number, position, cover_path, cover_path_light, cover_path_dark, media_path, resource_type, resource_url, scheduled_at, forecast_label, release_at, topics, materials, access_scope, cohort_id, mentee_id",
    )
    .in("version_id", [...versions.keys()])
    .is("archived_at", null)
    .order("position");
  if (se) throw new Error(se.message);
  const byStep = new Map((progress ?? []).map((x: any) => [x.step_key, x]));
  const now = Date.now();
  const allowed = (steps ?? []).filter(
    (s: any) =>
      s.access_scope === "general" ||
      (s.access_scope === "cohort" && s.cohort_id === enrollment.cohort_id) ||
      (s.access_scope === "mentee" && s.mentee_id === userId),
  );

  const allowedStepKeys = allowed.map((step: any) => step.stable_key);
  const { data: stageContentRows, error: stageContentError } = allowedStepKeys.length
    ? await admin
        .from("journey_stage_contents")
        .select("*")
        .is("deleted_at", null)
        .in("step_key", allowedStepKeys)
        .eq("active", true)
        .order("position")
    : { data: [], error: null };
  if (stageContentError) throw new Error(stageContentError.message);

  const scopedStageRows = (stageContentRows ?? []).filter((row: any) =>
    stageScopeAllowed(row, enrollment, userId),
  );
  const stageByStep = new Map<string, any[]>();
  for (const row of scopedStageRows) {
    const list = stageByStep.get(row.step_key) ?? [];
    list.push(row);
    stageByStep.set(row.step_key, list);
  }
  const chooseStage = (rows: any[], type: string) =>
    rows
      .filter((row: any) => row.content_type === type)
      .sort(
        (a: any, b: any) =>
          stageScopeRank(b) - stageScopeRank(a) ||
          (a.position ?? 0) - (b.position ?? 0) ||
          String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")),
      )[0] ?? null;

  const assetPaths: string[] = [];
  for (const s of allowed) {
    const stageRows = stageByStep.get(s.stable_key) ?? [];
    const stageVideo = chooseStage(stageRows, "video");
    const stageMaterials = stageRows.filter((row: any) => row.content_type === "material");
    if (typeof s.cover_path === "string" && s.cover_path) assetPaths.push(s.cover_path);
    if (typeof s.cover_path_light === "string" && s.cover_path_light)
      assetPaths.push(s.cover_path_light);
    if (typeof s.cover_path_dark === "string" && s.cover_path_dark)
      assetPaths.push(s.cover_path_dark);
    const locked = isJourneyContentLocked(s, enrollment.current_month, now);
    for (const video of stageRows.filter((r: any) => r.content_type === "video"))
      if (typeof video.cover_path === "string" && video.cover_path)
        assetPaths.push(video.cover_path);
    if (!locked)
      for (const video of stageRows.filter((r: any) => r.content_type === "video")) {
        if (video.media_path && !video.media_path.startsWith("r2:"))
          assetPaths.push(video.media_path);
      }
    if (!locked && stageMaterials.length) {
      for (const material of stageMaterials) {
        if (typeof material?.file_path === "string" && material.file_path) {
          assetPaths.push(material.file_path);
        }
      }
    }
  }
  const signedUrls = includeAssets
    ? await signedBatch(assetPaths)
    : new Map<string, string | null>();
  const [meetingResult, videoProgressResult, questionnaireResult] = await Promise.all([
    c.db
      .from("meetings")
      .select("journey_step_key,scheduled_at,ends_at,duration_minutes")
      .is("deleted_at", null)
      .in(
        "journey_step_key",
        allowedStepKeys.length ? allowedStepKeys : ["00000000-0000-0000-0000-000000000000"],
      )
      .order("scheduled_at"),
    c.admin
      .from("journey_video_progress")
      .select("content_id,source_revision,current_seconds,duration_seconds,completed,updated_at")
      .eq("enrollment_id", enrollment.id)
      .eq("user_id", userId),
    c.admin
      .from("journey_stage_questionnaire_responses")
      .select("content_id,submitted_at")
      .eq("enrollment_id", enrollment.id),
  ]);
  if (meetingResult.error || videoProgressResult.error || questionnaireResult.error)
    throw new Error("Não foi possível atualizar a jornada.");
  const submittedQuestionnaires = new Set(
    (questionnaireResult.data ?? [])
      .filter((row: any) => row.submitted_at)
      .map((row: any) => row.content_id),
  );
  const dates = new Map<string, string>();
  for (const meeting of meetingResult.data ?? []) {
    const key = meeting.journey_step_key;
    const old = dates.get(key);
    if (!old || Date.parse(old) < Date.now()) dates.set(key, meeting.scheduled_at);
  }
  const bookingWindows = await oneToOneWindows(admin, enrollment.id);

  const items = await Promise.all(
    allowed.map(async (s: any) => {
      const p = versions.get(s.version_id) ?? { name: "Jornada", position: 999 };
      const locked = isJourneyContentLocked(s, enrollment.current_month, now);
      const stageRows = stageByStep.get(s.stable_key) ?? [];
      const videos = sortByModule(stageRows.filter((r: any) => r.content_type === "video"));
      // Etapa com aulas: aulas e questionários formam uma sequência única, na ordem da
      // equipe. O questionário aparece sozinho, no lugar do player, na vez dele.
      const lessonRows = videos.length
        ? sortByModule(
            stageRows.filter(
              (r: any) => r.content_type === "video" || r.content_type === "questionnaire",
            ),
          )
        : [];
      const selectionHere = selection?.stepKey === s.stable_key;
      const selectedLesson = selectionHere
        ? ((selection?.contentId
            ? lessonRows.find((r: any) => r.id === selection.contentId)
            : lessonRows[0]) ?? null)
        : null;
      const stageVideo = selectedLesson
        ? selectedLesson.content_type === "video"
          ? selectedLesson
          : null
        : ((selectionHere ? videos.find((v: any) => v.id === selection?.contentId) : null) ??
          videos[0] ??
          null);
      const stageQuestionnaire = chooseStage(stageRows, "questionnaire");
      const stageMaterials = stageRows
        .filter((row: any) => row.content_type === "material")
        .sort((a: any, b: any) => (a.position ?? 0) - (b.position ?? 0));
      const effectiveMediaPath =
        typeof stageVideo?.media_path === "string" && stageVideo.media_path
          ? stageVideo.media_path
          : null;
      const effectiveExternalVideo =
        typeof stageVideo?.external_url === "string" && stageVideo.external_url
          ? stageVideo.external_url
          : null;
      const r2Media =
        !locked && typeof effectiveMediaPath === "string" && effectiveMediaPath.startsWith("r2:");
      const mediaUrl = locked
        ? null
        : ((includeAssets && driveFileId(effectiveExternalVideo ?? "") && stageVideo?.id
            ? await drivePlaybackUrl(
                userId,
                authorization,
                stageVideo.id,
                stageVideo.source_revision ?? 1,
              )
            : effectiveExternalVideo) ??
          (typeof effectiveMediaPath === "string" && effectiveMediaPath && !r2Media
            ? (signedUrls.get(effectiveMediaPath) ?? null)
            : null));
      // Material ligado a outra aula fica só nela; sem aula (ou aula que saiu da etapa),
      // aparece em todas as aulas.
      const videoIds = new Set(videos.map((video: any) => video.id));
      const lessonMaterials = stageMaterials.filter(
        (m: any) => !m.lesson_id || !videoIds.has(m.lesson_id) || m.lesson_id === stageVideo?.id,
      );
      const materials = locked
        ? []
        : lessonMaterials.map((m: any) => ({
            id: String(m.id),
            title: String(m.title ?? "Material de apoio"),
            url: typeof m.external_url === "string" ? m.external_url : null,
            filePath: typeof m.file_path === "string" ? m.file_path : null,
            fileUrl: typeof m.file_path === "string" ? (signedUrls.get(m.file_path) ?? null) : null,
          }));
      const specificState = (videoProgressResult.data ?? []).find(
        (v: any) =>
          v.content_id === stageVideo?.id && v.source_revision === stageVideo.source_revision,
      );
      const state =
        specificState ??
        (videos.length !== 1 || (stageVideo?.source_revision ?? 1) > 1
          ? null
          : byStep.get(s.stable_key));
      const videoDone = (video: any) =>
        (videoProgressResult.data ?? []).find(
          (v: any) => v.content_id === video.id && v.source_revision === video.source_revision,
        )?.completed ??
        (videos.length === 1 && video.source_revision === 1
          ? !!byStep.get(s.stable_key)?.completed
          : false);
      const questionnaireUrl =
        !locked && stageQuestionnaire ? (stageQuestionnaire.external_url ?? null) : null;
      const hasStageContent = !!stageVideo || !!stageQuestionnaire || stageMaterials.length > 0;
      const hasResource = videoFormats.has(s.format)
        ? hasStageContent || r2Media || !!mediaUrl
        : ["questionnaire", "form"].includes(s.format)
          ? !!stageQuestionnaire || s.resource_type === "rise_assessment" || !!s.resource_url
          : hasStageContent || true;
      return {
        stepKey: s.stable_key,
        videoTitle: stageVideo?.title ?? null,
        reflectionPrompt: locked ? null : (stageVideo?.reflection_prompt ?? null),
        videos: videos.map((video: any) => ({
          id: video.id,
          title: video.title,
          module: cleanModuleTitle(video.module_title),
          durationMinutes: video.duration_minutes,
          completed: videoDone(video),
          coverUrl: video.cover_path ? (signedUrls.get(video.cover_path) ?? null) : null,
        })),
        lessons: lessonRows.length
          ? lessonRows.map((row: any) =>
              row.content_type === "video"
                ? {
                    id: row.id,
                    kind: "video",
                    title: row.title,
                    module: cleanModuleTitle(row.module_title),
                    durationMinutes: row.duration_minutes,
                    completed: videoDone(row),
                    coverUrl: row.cover_path ? (signedUrls.get(row.cover_path) ?? null) : null,
                  }
                : {
                    id: row.id,
                    kind: "questionnaire",
                    title: row.title,
                    module: cleanModuleTitle(row.module_title),
                    durationMinutes: null,
                    completed: submittedQuestionnaires.has(row.id),
                    coverUrl: null,
                  },
            )
          : undefined,
        selectedContentId: selectedLesson?.id ?? stageVideo?.id ?? null,
        currentQuestionnaire:
          !locked && selectedLesson?.content_type === "questionnaire"
            ? {
                id: selectedLesson.id,
                title: selectedLesson.title,
                description: selectedLesson.description ?? "",
                questions: Array.isArray(selectedLesson.questionnaire?.questions)
                  ? selectedLesson.questionnaire.questions
                  : [],
              }
            : null,
        videoCoverUrl: stageVideo?.cover_path
          ? (signedUrls.get(stageVideo.cover_path) ?? null)
          : null,
        videoCompleted: !!state?.completed,
        videoContentId: stageVideo?.id ?? null,
        videoRevision: stageVideo?.source_revision ?? null,
        title: s.title,
        resourceType: stageVideo
          ? r2Media
            ? "r2"
            : "external"
          : s.resource_type === "rise_assessment"
            ? "rise_assessment"
            : null,
        format: s.format,
        description: s.description ?? "",
        // Resumo e temas da própria aula; sem eles, os da etapa.
        summary: String(stageVideo?.description ?? "").trim() || s.summary || s.description || "",
        responsibleName: s.responsible_name,
        durationMinutes:
          typeof stageVideo?.duration_minutes === "number"
            ? stageVideo.duration_minutes
            : s.duration_minutes,
        monthNumber: s.month_number,
        pillarName: p.name,
        position: p.position * 1000 + s.position,
        coverUrl: typeof s.cover_path === "string" ? (signedUrls.get(s.cover_path) ?? null) : null,
        coverUrlLight:
          typeof s.cover_path_light === "string"
            ? (signedUrls.get(s.cover_path_light) ?? null)
            : typeof s.cover_path === "string"
              ? (signedUrls.get(s.cover_path) ?? null)
              : null,
        coverUrlDark:
          typeof s.cover_path_dark === "string"
            ? (signedUrls.get(s.cover_path_dark) ?? null)
            : typeof s.cover_path === "string"
              ? (signedUrls.get(s.cover_path) ?? null)
              : null,
        mediaUrl: !locked ? mediaUrl : null,
        questionnaireUrl,
        ...visibleStageQuestionnaire(locked, stageQuestionnaire),
        questionnaires:
          selection?.stepKey === s.stable_key
            ? visibleStageQuestionnaires(locked, stageRows)
            : undefined,
        scheduledAt: dates.get(s.stable_key) ?? s.scheduled_at,
        forecastLabel: s.forecast_label ?? null,
        bookingWindow: dates.get(s.stable_key)
          ? null
          : (bookingWindows.get(String(s.stable_key)) ?? null),
        releaseAt: s.release_at,
        topics:
          Array.isArray(stageVideo?.topics) && stageVideo.topics.length
            ? stageVideo.topics
            : Array.isArray(s.topics)
              ? s.topics
              : [],
        materials,
        accessScope: s.access_scope,
        availability: locked ? "coming_soon" : hasResource ? "available" : "missing_resource",
        completed: videos.length
          ? videos.every((video: any) =>
              (videoProgressResult.data ?? []).some(
                (v: any) =>
                  v.content_id === video.id &&
                  v.source_revision === video.source_revision &&
                  v.completed,
              ),
            ) ||
            (videos.length === 1 &&
              stageVideo.source_revision === 1 &&
              !!byStep.get(s.stable_key)?.completed) ||
            stepDone.has(s.stable_key)
          : !!byStep.get(s.stable_key)?.completed || stepDone.has(s.stable_key),
        currentSeconds: state?.current_seconds ?? 0,
        durationSeconds: state?.duration_seconds ?? stageVideo?.duration_seconds ?? null,
      };
    }),
  );
  const sorted = items.sort((a, b) => a.position - b.position);
  if (selection)
    return { enrollmentId: enrollment.id, currentMonth: enrollment.current_month, items: sorted };
  return {
    enrollmentId: enrollment.id,
    currentMonth: enrollment.current_month,
    items: sorted,
    resume: journeyResume(sorted, videoProgressResult.data ?? []),
    recentNotes: await recentNotebookEntries(enrollment.id, userId, sorted),
  };
}

/**
 * "Continue de onde parou": a aula assistida por último que ainda não terminou; se ela
 * terminou, a próxima aula da mesma etapa; sem histórico, a primeira aula pendente.
 */
function journeyResume(items: any[], progressRows: any[]) {
  const open = items.filter((it: any) => it.availability === "available" && it.videos?.length);
  const shape = (it: any, index: number, row: any) => {
    const video = it.videos[index];
    return {
      stepKey: it.stepKey,
      contentId: video.id,
      title: video.title,
      module: video.module ?? null,
      stageTitle: it.title,
      monthNumber: it.monthNumber,
      pillarName: it.pillarName,
      index: index + 1,
      total: it.videos.length,
      durationMinutes: video.durationMinutes ?? null,
      coverUrl: video.coverUrl ?? it.coverUrlDark ?? it.coverUrl ?? null,
      currentSeconds: row?.current_seconds ?? 0,
      durationSeconds: row?.duration_seconds ?? null,
    };
  };
  const recent = [...progressRows].sort(
    (a, b) => Date.parse(b.updated_at ?? 0) - Date.parse(a.updated_at ?? 0),
  );
  for (const row of recent) {
    const it = open.find((entry: any) => entry.videos.some((v: any) => v.id === row.content_id));
    if (!it) continue;
    const index = it.videos.findIndex((v: any) => v.id === row.content_id);
    if (!row.completed && !it.videos[index].completed) return shape(it, index, row);
    const next = it.videos.findIndex((v: any, i: number) => i > index && !v.completed);
    if (next >= 0) return shape(it, next, null);
    break;
  }
  const pending = open.find((it: any) => it.videos.some((v: any) => !v.completed));
  return pending
    ? shape(
        pending,
        pending.videos.findIndex((v: any) => !v.completed),
        null,
      )
    : null;
}

/** Últimas anotações e momentos marcados do caderno (só da própria pessoa). */
async function recentNotebookEntries(enrollmentId: string, userId: string, items: any[]) {
  const [notes, markers] = await Promise.all([
    admin
      .from("journey_content_notes")
      .select("step_key, content, updated_at")
      .eq("enrollment_id", enrollmentId)
      .eq("user_id", userId)
      .order("updated_at", { ascending: false })
      .limit(6),
    admin
      .from("journey_content_markers")
      .select("id, step_key, content_id, timestamp_seconds, reflection, created_at")
      .eq("enrollment_id", enrollmentId)
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(6),
  ]);
  if (notes.error || markers.error) return [];
  const byStep = new Map(items.map((it: any) => [it.stepKey, it]));
  const entries = [
    ...(notes.data ?? [])
      .filter((n: any) => String(n.content ?? "").trim() && byStep.has(n.step_key))
      .map((n: any) => ({
        id: "note:" + n.step_key,
        kind: "note",
        stepKey: n.step_key,
        contentId: null,
        stageTitle: byStep.get(n.step_key).title,
        lessonTitle: null,
        seconds: null,
        text: String(n.content).trim().slice(0, 280),
        at: n.updated_at,
      })),
    ...(markers.data ?? [])
      .filter((m: any) => String(m.reflection ?? "").trim() && byStep.has(m.step_key))
      .map((m: any) => {
        const it = byStep.get(m.step_key);
        return {
          id: "marker:" + m.id,
          kind: "marker",
          stepKey: m.step_key,
          contentId: m.content_id ?? null,
          stageTitle: it.title,
          lessonTitle: it.videos?.find((v: any) => v.id === m.content_id)?.title ?? null,
          seconds: m.timestamp_seconds,
          text: String(m.reflection).trim().slice(0, 280),
          at: m.created_at,
        };
      }),
  ];
  return entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 4);
}
async function requireContent(c: Context, stepKey: string, contentId?: string) {
  const library = await loadLibrary(c, true, { stepKey, contentId });
  const item = library?.items.find((x: any) => x.stepKey === stepKey);
  if (!library || !contentRequestAllowed(item, contentId))
    throw new Error("Você não tem permissão para acessar este conteúdo.");
  return { library, item };
}

function stageScopeAllowed(row: any, enrollment: any, userId: string) {
  return (
    row.access_scope === "general" ||
    (row.access_scope === "cohort" &&
      !!enrollment.cohort_id &&
      row.cohort_id === enrollment.cohort_id) ||
    (row.access_scope === "mentee" && row.mentee_id === userId)
  );
}

function stageScopeRank(row: any) {
  return row.access_scope === "mentee" ? 3 : row.access_scope === "cohort" ? 2 : 1;
}

function stageContentShape(row: any) {
  return {
    id: row.id,
    pillarId: row.pillar_id,
    stepKey: row.step_key,
    contentType: row.content_type,
    title: row.title,
    description: row.description ?? "",
    durationMinutes: row.duration_minutes,
    durationSeconds: row.duration_seconds ?? null,
    sourceRevision: row.source_revision ?? 1,
    mediaPath: row.media_path,
    filePath: row.file_path,
    externalUrl: row.external_url,
    questionnaire:
      row.questionnaire && typeof row.questionnaire === "object"
        ? row.questionnaire
        : { questions: [] },
    accessScope: row.access_scope,
    cohortId: row.cohort_id,
    menteeId: row.mentee_id,
    position: row.position ?? 0,
    active: row.active !== false,
    moduleTitle: cleanModuleTitle(row.module_title),
    topics: Array.isArray(row.topics) ? row.topics : [],
    lessonId: row.lesson_id ?? null,
    reflectionPrompt: row.reflection_prompt ?? null,
    coverPath: row.cover_path ?? null,
  };
}

/** Principais temas de uma aula: até 12 linhas curtas, sem repetição. */
function cleanTopics(value: unknown): string[] {
  const list = Array.isArray(value) ? value : String(value ?? "").split(/\r?\n/);
  const seen = new Set<string>();
  const topics: string[] = [];
  for (const entry of list) {
    const topic = String(entry ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160);
    if (!topic || seen.has(topic.toLowerCase())) continue;
    seen.add(topic.toLowerCase());
    topics.push(topic);
    if (topics.length >= 12) break;
  }
  return topics;
}

/** Extensões recusadas no envio de materiais (executáveis e páginas com script). */
const BLOCKED_UPLOAD_EXTENSIONS = new Set([
  "exe",
  "msi",
  "bat",
  "cmd",
  "com",
  "scr",
  "ps1",
  "vbs",
  "js",
  "mjs",
  "jar",
  "sh",
  "app",
  "dmg",
  "apk",
  "html",
  "htm",
  "xhtml",
  "svg",
  "php",
]);

/** Nome do módulo: espaços normalizados, até 120 caracteres; vazio = sem módulo. */
function cleanModuleTitle(value: unknown) {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return text || null;
}

/**
 * Ordena conteúdos agrupando por módulo: cada módulo aparece na posição do seu
 * primeiro conteúdo e, dentro dele, vale a ordem definida pela equipe.
 */
function sortByModule<T extends { module_title?: unknown; position?: unknown; id?: unknown }>(
  rows: T[],
) {
  const pos = (row: T) => (typeof row.position === "number" ? row.position : 0);
  const key = (row: T) => cleanModuleTitle(row.module_title) ?? "";
  const start = new Map<string, number>();
  for (const row of rows) {
    const current = start.get(key(row));
    if (current === undefined || pos(row) < current) start.set(key(row), pos(row));
  }
  return [...rows].sort(
    (a, b) =>
      start.get(key(a))! - start.get(key(b))! ||
      key(a).localeCompare(key(b), "pt-BR") ||
      pos(a) - pos(b) ||
      String(a.id ?? "").localeCompare(String(b.id ?? "")),
  );
}

function sanitizeStageQuestions(input: unknown) {
  const source =
    input && typeof input === "object" && Array.isArray((input as any).questions)
      ? (input as any).questions
      : [];
  const questions = source.slice(0, 50).flatMap((question: any, index: number) => {
    const prompt = String(question?.prompt ?? "")
      .trim()
      .slice(0, 1000);
    if (!prompt) return [];
    const type = ["short_text", "long_text", "single_choice"].includes(question?.type)
      ? question.type
      : "short_text";
    const options =
      type === "single_choice" && Array.isArray(question?.options)
        ? question.options
            .map((value: unknown) => String(value).trim().slice(0, 300))
            .filter(Boolean)
            .slice(0, 20)
        : [];
    return [
      {
        id: String(question?.id ?? crypto.randomUUID()),
        prompt,
        type,
        required: question?.required !== false,
        options,
        position: index,
      },
    ];
  });
  return { questions };
}

async function activeJourneyEnrollment(userId: string) {
  const { data, error } = await admin
    .from("enrollments")
    .select("id, program_id, cohort_id, mentee_id, current_month, status, created_at")
    .eq("mentee_id", userId)
    .neq("status", "desativada")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

async function visibleStageContents(c: Context, contentType?: string) {
  const enrollment = await activeJourneyEnrollment(c.userId);
  if (!enrollment) return { enrollment: null, rows: [] as any[] };

  const [{ data: pillars }, { data: assignments }] = await Promise.all([
    admin
      .from("journey_pillars")
      .select("id, name, position, current_published_version_id")
      .eq("program_id", enrollment.program_id)
      .order("position"),
    admin
      .from("enrollment_journey_versions")
      .select("pillar_id, version_id")
      .eq("enrollment_id", enrollment.id),
  ]);
  const assigned = new Map((assignments ?? []).map((x: any) => [x.pillar_id, x.version_id]));
  const versionToPillar = new Map<string, any>();
  for (const pillar of pillars ?? []) {
    const versionId = assigned.get(pillar.id) ?? pillar.current_published_version_id;
    if (versionId) versionToPillar.set(versionId, pillar);
  }
  if (!versionToPillar.size) return { enrollment, rows: [] as any[] };

  const { data: steps, error: stepError } = await admin
    .from("journey_steps")
    .select(
      "version_id, stable_key, title, resource_type, month_number, release_at, position, access_scope, cohort_id, mentee_id",
    )
    .in("version_id", [...versionToPillar.keys()])
    .is("archived_at", null)
    .order("position");
  if (stepError) throw new Error(stepError.message);

  const now = Date.now();
  const visibleSteps = (steps ?? []).filter(
    (step: any) =>
      step.month_number <= enrollment.current_month &&
      (!step.release_at || Date.parse(step.release_at) <= now) &&
      (step.access_scope === "general" ||
        (step.access_scope === "cohort" && step.cohort_id === enrollment.cohort_id) ||
        (step.access_scope === "mentee" && step.mentee_id === c.userId)),
  );
  if (!visibleSteps.length) return { enrollment, rows: [] as any[] };

  const stepByKey = new Map(visibleSteps.map((step: any) => [step.stable_key, step]));
  const pillarByStepKey = new Map(
    visibleSteps.map((step: any) => [step.stable_key, versionToPillar.get(step.version_id)]),
  );

  let query = admin
    .from("journey_stage_contents")
    .select("*")
    .is("deleted_at", null)
    .in(
      "step_key",
      visibleSteps.map((step: any) => step.stable_key),
    )
    .eq("active", true)
    .order("position");
  if (contentType) query = query.eq("content_type", contentType);
  const { data: contents, error: contentError } = await query;
  if (contentError) throw new Error(contentError.message);

  const rows = (contents ?? [])
    .filter((row: any) => stageScopeAllowed(row, enrollment, c.userId))
    .map((row: any) => ({
      ...row,
      step: stepByKey.get(row.step_key),
      pillar: pillarByStepKey.get(row.step_key),
    }));
  return { enrollment, rows };
}

async function contentAction(c: Context, action: string, d: any) {
  if (action === "getMentorContentOverview") {
    await requireStaff(c);
    const [{ data: pillars, error: pe }, { data: versions, error: ve }, { data: rows, error: ce }] =
      await Promise.all([
        c.admin.from("journey_pillars").select("id,name,position").order("position"),
        c.admin.from("journey_versions").select("id,pillar_id").eq("status", "draft"),
        c.admin
          .from("journey_stage_contents")
          .select("*")
          .is("deleted_at", null)
          .eq("active", true)
          .order("position"),
      ]);
    if (pe || ve || ce) throw new Error("Não foi possível carregar os conteúdos da jornada.");
    const ids = (versions ?? []).map((v: any) => v.id);
    const stepResult = ids.length
      ? await c.admin
          .from("journey_steps")
          .select(
            "stable_key,version_id,title,format,month_number,scheduled_at,forecast_label,release_at,position",
          )
          .in("version_id", ids)
          .is("archived_at", null)
          .order("position")
      : { data: [], error: null };
    if (stepResult.error) throw new Error("Não foi possível carregar as etapas.");
    const calendarDates = await linkedJourneyDates(
      c,
      (stepResult.data ?? []).map((s: any) => s.stable_key),
    );
    return {
      pillars: (pillars ?? []).map((p: any) => ({
        id: p.id,
        name: p.name,
        steps: (stepResult.data ?? [])
          .filter((s: any) =>
            (versions ?? []).some((v: any) => v.id === s.version_id && v.pillar_id === p.id),
          )
          .map((s: any) => ({
            stableKey: s.stable_key,
            title: s.title,
            format: s.format,
            monthNumber: s.month_number,
            scheduledAt: calendarDates.get(s.stable_key) ?? s.scheduled_at,
            forecastLabel: s.forecast_label ?? null,
            releaseAt: s.release_at,
            position: s.position,
            items: (rows ?? [])
              .filter((r: any) => r.pillar_id === p.id && r.step_key === s.stable_key)
              .map(stageContentShape),
          })),
      })),
    };
  }
  if (action === "saveJourneyContentProgress" && d.contentId) {
    if (await isStaff(c)) return { completed: false, preview: true };
    if (!Number.isFinite(d.currentSeconds) || d.currentSeconds < 0 || d.currentSeconds > 86400)
      throw new Error("Progresso inválido.");
    const result = await c.admin.rpc("record_stage_video_progress", {
      p_user_id: c.userId,
      p_content_id: String(d.contentId),
      p_current: Math.floor(d.currentSeconds),
      p_duration: validVideoDuration(d.durationSeconds),
      p_ended: d.ended === true,
      p_revision: Number(d.sourceRevision),
    });
    if (result.error)
      throw new Error(
        "Não foi possível salvar o progresso. Se a gravação foi alterada, reabra a aula.",
      );
    const saved = result.data;
    if (
      saved?.stepCompleted &&
      (await completeAutomaticStep(saved.enrollmentId, saved.stepKey, "player_ended"))
    )
      await notifyStageCompleted(saved.enrollmentId, c.userId, saved.stepKey);
    return { completed: saved?.completed === true };
  }
  if (action === "getJourneyContentLibrary") {
    const library = await loadLibrary(c);
    // Mapeamento respondido fora da etapa (por "Meu mapeamento") não marcava a etapa.
    // Corrige aqui, uma vez, para quem já respondeu.
    const pending = (library?.items ?? []).filter(
      (item: any) => item.resourceType === "rise_assessment" && !item.completed,
    );
    if (library?.enrollmentId && pending.length) {
      const { data: done } = await c.admin
        .from("assessment_attempts")
        .select("id")
        .eq("enrollment_id", library.enrollmentId)
        .eq("mentee_id", c.userId)
        .eq("status", "completed")
        .limit(1)
        .maybeSingle();
      if (done) {
        await markAssessmentSteps(
          c,
          library.enrollmentId,
          pending.map((item: any) => item.stepKey),
        );
        for (const item of pending) item.completed = true;
      }
    }
    return library;
  }

  if (action === "inspectStageVideo") {
    await requireStaff(c);
    const source = String(d.sourceUrl ?? "");
    if (!driveFileId(source)) return { durationSeconds: null };
    return readDriveVideo(
      source,
      env("GOOGLE_DRIVE_API_KEY"),
      env("APP_BASE_URL") ?? "https://board.mentoriarisenow.com.br",
      fetch,
      await ownDriveAccess(c.userId),
    );
  }
  if (action === "getStageVideoEngagement") {
    await requireStaff(c);
    const { data, error } = await c.admin.rpc("stage_video_engagement", {
      p_content_ids: [String(d.contentId ?? "")],
    });
    if (error) throw new Error("Não foi possível carregar o acompanhamento deste vídeo.");
    return { viewers: data ?? [] };
  }
  if (action === "updateStageVideoMetadata") {
    await requireStaff(c);
    const seconds = validVideoDuration(d.durationSeconds);
    if (!seconds) throw new Error("Duração de vídeo inválida.");
    const { error } = await c.admin
      .from("journey_stage_contents")
      .update({ duration_seconds: seconds, duration_minutes: Math.ceil(seconds / 60) })
      .is("deleted_at", null)
      .eq("id", String(d.contentId ?? ""))
      .eq("source_revision", Number(d.revision))
      .eq("content_type", "video");
    if (error) throw new Error("Não foi possível atualizar a duração.");
    return { ok: true };
  }
  if (action === "getStageVideoPlayback" || action === "getProtectedDrivePlayback") {
    let contentId = String(d.contentId ?? "");
    if (action === "getProtectedDrivePlayback") {
      const source = String(d.sourceUrl ?? "");
      if (!driveFileId(source)) throw new Error("Link de vídeo inválido.");
      const { data: matches, error } = await c.admin
        .from("journey_stage_contents")
        .select("id")
        .is("deleted_at", null)
        .eq("external_url", source)
        .eq("active", true)
        .eq("content_type", "video")
        .limit(100);
      if (error) throw new Error("Não foi possível verificar o vídeo.");
      contentId = "";
      for (const match of matches ?? []) {
        const allowed = await c.admin.rpc("authorize_stage_video", {
          p_user_id: c.userId,
          p_content_id: match.id,
        });
        if (allowed.error) throw new Error("Não foi possível verificar seu acesso.");
        if (allowed.data) {
          contentId = match.id;
          break;
        }
      }
    } else await requireStaff(c);
    if (!contentId) throw new Error("Este vídeo não está liberado para o seu acesso.");
    const { data: source, error } = await c.admin.rpc("authorize_stage_video", {
      p_user_id: c.userId,
      p_content_id: contentId,
    });
    if (error) throw new Error("Não foi possível verificar o acesso ao vídeo.");
    if (!source) throw new Error("Vídeo não disponível para este acesso.");
    if (source.mediaPath?.startsWith("r2:"))
      return { r2: true, contentId, url: null, revision: source.revision };
    if (driveFileId(source.externalUrl ?? "")) {
      const metadata = await readDriveVideo(
        source.externalUrl,
        env("GOOGLE_DRIVE_API_KEY"),
        env("APP_BASE_URL") ?? "https://board.mentoriarisenow.com.br",
        fetch,
        await authorizedDriveAccess(c.admin, contentId, source.revision),
      );
      if (metadata.durationSeconds && metadata.durationSeconds !== source.durationSeconds) {
        const updated = await c.admin
          .from("journey_stage_contents")
          .update({
            duration_seconds: metadata.durationSeconds,
            duration_minutes: Math.ceil(metadata.durationSeconds / 60),
          })
          .is("deleted_at", null)
          .eq("id", contentId)
          .eq("source_revision", source.revision);
        if (updated.error) throw new Error("Não foi possível atualizar a duração deste vídeo.");
      }
      return {
        r2: false,
        contentId,
        url: await drivePlaybackUrl(
          c.userId,
          c.request.headers.get("Authorization") ?? "",
          contentId,
          source.revision,
        ),
        revision: source.revision,
      };
    }
    const media = source.externalUrl || (source.mediaPath ? await signed(source.mediaPath) : null);
    if (!media) throw new Error("Esta aula ainda não tem vídeo disponível.");
    return { r2: false, contentId, url: media, revision: source.revision };
  }

  if (action === "getStageContents") {
    await requireStaff(c);
    const pillarId = String(d.pillarId ?? "");
    const { data, error } = await c.admin
      .from("journey_stage_contents")
      .select("*")
      .is("deleted_at", null)
      .eq("pillar_id", pillarId)
      .eq("active", true)
      .order("step_key")
      .order("position");
    if (error) throw new Error(error.message);
    const ids = (data ?? [])
      .filter((row: any) => row.content_type === "video")
      .map((row: any) => row.id);
    const engagement = ids.length
      ? await c.admin.rpc("stage_video_engagement", { p_content_ids: ids })
      : { data: [], error: null };
    if (engagement.error) throw new Error("Não foi possível carregar o acompanhamento dos vídeos.");
    const covers = await signedBatch((data ?? []).map((row: any) => row.cover_path));
    return {
      items: (data ?? []).map((row: any) => {
        const viewers = (engagement.data ?? []).filter((v: any) => v.content_id === row.id);
        return {
          ...stageContentShape(row),
          coverUrl: row.cover_path ? (covers.get(row.cover_path) ?? null) : null,
          engagement:
            row.content_type === "video"
              ? {
                  eligible: viewers.length,
                  started: viewers.filter((v: any) => v.first_viewed_at).length,
                  completed: viewers.filter((v: any) => v.completed).length,
                }
              : undefined,
        };
      }),
    };
  }

  if (action === "saveStageContent") {
    await requireStaff(c);
    if (d.active === false)
      throw new Error(
        "Use a opção Excluir para enviar o conteúdo à lixeira com confirmação de identidade.",
      );
    const contentType = String(d.contentType ?? "");
    if (!["video", "material", "questionnaire"].includes(contentType))
      throw new Error("Tipo de conteúdo inválido.");

    const title = String(d.title ?? "")
      .trim()
      .slice(0, 180);
    if (!title) throw new Error("Informe o título do conteúdo.");

    const pillarId = String(d.pillarId ?? "");
    const stepKey = String(d.stepKey ?? "");
    const { data: draftVersion, error: versionError } = await c.admin
      .from("journey_versions")
      .select("id")
      .eq("pillar_id", pillarId)
      .eq("status", "draft")
      .maybeSingle();
    if (versionError || !draftVersion) throw new Error("Pilar inválido.");
    const { data: validStep, error: stepError } = await c.admin
      .from("journey_steps")
      .select("stable_key")
      .eq("version_id", draftVersion.id)
      .eq("stable_key", stepKey)
      .is("archived_at", null)
      .maybeSingle();
    if (stepError || !validStep) throw new Error("Etapa inválida para este pilar.");

    const accessScope = ["general", "cohort", "mentee"].includes(d.accessScope)
      ? d.accessScope
      : "general";
    const cohortId = accessScope === "cohort" ? String(d.cohortId ?? "") || null : null;
    const menteeId = accessScope === "mentee" ? String(d.menteeId ?? "") || null : null;
    if (accessScope === "cohort" && !cohortId) throw new Error("Selecione a turma.");
    if (accessScope === "mentee" && !menteeId) throw new Error("Selecione a pessoa participante.");

    const externalVideo = contentType === "video" ? String(d.externalUrl ?? "").trim() : "";
    if (d.externalUrl) {
      let parsed: URL;
      try {
        parsed = new URL(String(d.externalUrl));
      } catch {
        throw new Error("Informe um link válido.");
      }
      if (parsed.protocol !== "https:") throw new Error("O link precisa começar com https://");
    }
    const ownDriveToken = driveFileId(externalVideo) ? await ownDriveAccess(c.userId) : null;
    let sourceDriveToken = ownDriveToken;
    if (!sourceDriveToken && d.id && driveFileId(externalVideo)) {
      const existing = await c.admin
        .from("journey_stage_contents")
        .select("external_url,source_revision")
        .is("deleted_at", null)
        .eq("id", d.id)
        .maybeSingle();
      if (existing.error) throw new Error("Não foi possível verificar o vídeo existente.");
      if (existing.data?.external_url === externalVideo)
        sourceDriveToken = await authorizedDriveAccess(
          c.admin,
          d.id,
          existing.data.source_revision,
        );
    }
    const remoteVideo = driveFileId(externalVideo)
      ? await readDriveVideo(
          externalVideo,
          env("GOOGLE_DRIVE_API_KEY"),
          env("APP_BASE_URL") ?? "https://board.mentoriarisenow.com.br",
          fetch,
          sourceDriveToken,
        )
      : null;
    const detectedDuration =
      contentType === "video"
        ? (remoteVideo?.durationSeconds ?? validVideoDuration(d.durationSeconds))
        : null;
    // Material ligado a uma aula: precisa ser uma aula gravada desta mesma etapa.
    let lessonId: string | null = null;
    if (contentType === "material" && d && typeof d === "object" && d.lessonId) {
      const lesson = await c.admin
        .from("journey_stage_contents")
        .select("id")
        .is("deleted_at", null)
        .eq("id", String(d.lessonId))
        .eq("step_key", stepKey)
        .eq("content_type", "video")
        .maybeSingle();
      if (lesson.error || !lesson.data) throw new Error("Escolha uma aula desta etapa.");
      lessonId = lesson.data.id;
    }
    const payload = {
      pillar_id: pillarId,
      step_key: stepKey,
      content_type: contentType,
      title,
      description: String(d.description ?? "")
        .trim()
        .slice(0, 5000),
      duration_seconds: detectedDuration,
      duration_minutes: detectedDuration
        ? Math.ceil(detectedDuration / 60)
        : contentType === "video" &&
            d.durationMinutes !== null &&
            d.durationMinutes !== undefined &&
            String(d.durationMinutes).trim() !== "" &&
            Number.isFinite(Number(d.durationMinutes))
          ? Math.max(1, Math.min(1440, Number(d.durationMinutes)))
          : null,
      media_path:
        contentType === "video" && !externalVideo ? String(d.mediaPath ?? "") || null : null,
      file_path: contentType === "material" ? String(d.filePath ?? "") || null : null,
      external_url: ["video", "material"].includes(contentType)
        ? String(d.externalUrl ?? "") || null
        : null,
      questionnaire:
        contentType === "questionnaire"
          ? sanitizeStageQuestions(d.questionnaire)
          : { questions: [] },
      access_scope: accessScope,
      cohort_id: cohortId,
      mentee_id: menteeId,
      // Só mexe no módulo quando a tela manda o campo (telas antigas não apagam o módulo).
      ...(d && typeof d === "object" && "moduleTitle" in d
        ? { module_title: cleanModuleTitle(d.moduleTitle) }
        : {}),
      ...(d && typeof d === "object" && "topics" in d
        ? { topics: contentType === "video" ? cleanTopics(d.topics) : [] }
        : {}),
      ...(d && typeof d === "object" && "lessonId" in d ? { lesson_id: lessonId } : {}),
      ...(d && typeof d === "object" && "coverPath" in d
        ? {
            cover_path:
              contentType === "video" &&
              typeof d.coverPath === "string" &&
              /^covers\/[0-9a-f-]+\/[0-9a-f-]+\.[a-z0-9]+$/i.test(d.coverPath)
                ? d.coverPath
                : null,
          }
        : {}),
      ...(d && typeof d === "object" && "reflectionPrompt" in d
        ? {
            reflection_prompt:
              contentType === "video"
                ? String(d.reflectionPrompt ?? "")
                    .replace(/\s+/g, " ")
                    .trim()
                    .slice(0, 300) || null
                : null,
          }
        : {}),
      position: Number.isFinite(Number(d.position)) ? Math.max(0, Number(d.position)) : 0,
      active: d.active !== false,
      created_by: c.userId,
      updated_at: new Date().toISOString(),
    };

    const id = String(d.id ?? "").trim();

    const data = await saveStageContentRecord(c.admin, payload, id);
    if (ownDriveToken && remoteVideo) await bindDriveVideo(c, data);
    return { item: stageContentShape(data) };
  }

  if (action === "orderStageContents") {
    await requireStaff(c);
    const result = await c.admin.rpc("order_stage_contents", {
      p_pillar: d.pillarId,
      p_step: d.stepKey,
      p_expected: d.expectedIds,
      p_ids: d.ids,
    });
    if (result.error) throw new Error(result.error.message);
    return { ok: true };
  }
  if (action === "renameStageModule") {
    // Renomeia (ou desfaz, com nome vazio) um módulo inteiro da etapa de uma vez.
    await requireStaff(c);
    const from = cleanModuleTitle(d.from);
    const to = cleanModuleTitle(d.to);
    if (!from) throw new Error("Escolha o módulo que será renomeado.");
    const { data, error } = await c.admin
      .from("journey_stage_contents")
      .update({ module_title: to, updated_at: new Date().toISOString() })
      .eq("pillar_id", String(d.pillarId ?? ""))
      .eq("step_key", String(d.stepKey ?? ""))
      .eq("module_title", from)
      .is("deleted_at", null)
      .select("id");
    if (error) throw new Error("Não foi possível renomear o módulo.");
    if (!data?.length) throw new Error("Este módulo não foi encontrado. Atualize a página.");
    await audit(c, "stage_module_renamed", `${d.stepKey}:${from}`);
    return { ok: true, updated: data.length };
  }
  if (action === "assignStageModule") {
    // Coloca vários conteúdos da etapa no mesmo módulo (nome vazio = sem módulo).
    await requireStaff(c);
    const ids = Array.isArray(d.ids)
      ? [...new Set(d.ids.map((id: unknown) => String(id ?? "")).filter(Boolean))].slice(0, 200)
      : [];
    if (!ids.length) throw new Error("Selecione pelo menos um conteúdo.");
    const { data, error } = await c.admin
      .from("journey_stage_contents")
      .update({
        module_title: cleanModuleTitle(d.moduleTitle),
        updated_at: new Date().toISOString(),
      })
      .eq("pillar_id", String(d.pillarId ?? ""))
      .eq("step_key", String(d.stepKey ?? ""))
      .in("id", ids)
      .is("deleted_at", null)
      .select("id");
    if (error) throw new Error("Não foi possível mover os conteúdos para o módulo.");
    await audit(c, "stage_module_assigned", `${d.stepKey}:${data?.length ?? 0}`);
    return { ok: true, updated: data?.length ?? 0 };
  }
  if (action === "deleteStageContent") {
    await requireStaff(c);
    return trashResource(c, { type: "content", id: String(d.id ?? ""), proof: d.proof });
  }

  if (action === "getMyAgendaMaterials") {
    const { rows } = await visibleStageContents(c, "material");
    const paths = rows
      .map((row: any) => row.file_path)
      .filter((value: unknown): value is string => typeof value === "string" && !!value);
    const signed = await signedBatch(paths);
    return {
      items: rows
        .sort(
          (a: any, b: any) =>
            (a.step?.month_number ?? 0) - (b.step?.month_number ?? 0) ||
            (a.pillar?.position ?? 0) - (b.pillar?.position ?? 0) ||
            (a.position ?? 0) - (b.position ?? 0),
        )
        .map((row: any) => ({
          id: row.id,
          title: row.title,
          description: row.description ?? "",
          fileUrl: typeof row.file_path === "string" ? (signed.get(row.file_path) ?? null) : null,
          externalUrl: row.external_url ?? null,
          stepTitle: row.step?.title ?? "Etapa",
          pillarName: row.pillar?.name ?? "Jornada",
          monthNumber: row.step?.month_number ?? 1,
        })),
    };
  }

  if (action === "getStageQuestionnaireResponse") {
    const contentId = String(d.contentId ?? "");
    const visible = await visibleStageContents(c, "questionnaire");
    const row = visible.rows.find((item: any) => item.id === contentId);
    if (!row || !visible.enrollment) throw new Error("Questionário indisponível.");
    const { data, error } = await c.admin
      .from("journey_stage_questionnaire_responses")
      .select("answers, submitted_at")
      .eq("content_id", contentId)
      .eq("enrollment_id", visible.enrollment.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data
      ? { answers: data.answers ?? {}, submitted: !!data.submitted_at }
      : { answers: {}, submitted: false };
  }

  if (action === "submitStageQuestionnaire") {
    const contentId = String(d.contentId ?? "");
    const visible = await visibleStageContents(c, "questionnaire");
    const row = visible.rows.find((item: any) => item.id === contentId);
    if (!row || !visible.enrollment) throw new Error("Questionário indisponível.");

    const questionnaire =
      row.questionnaire && typeof row.questionnaire === "object"
        ? row.questionnaire
        : { questions: [] };
    const questions = Array.isArray(questionnaire.questions) ? questionnaire.questions : [];
    const rawAnswers =
      d.answers && typeof d.answers === "object" && !Array.isArray(d.answers) ? d.answers : {};
    const answers: Record<string, string> = {};

    for (const question of questions) {
      const id = String(question?.id ?? "");
      if (!id) continue;
      const value = String((rawAnswers as any)[id] ?? "")
        .trim()
        .slice(0, 10000);
      if (question?.required !== false && !value)
        throw new Error("Responda todas as perguntas obrigatórias.");
      if (
        question?.type === "single_choice" &&
        value &&
        Array.isArray(question?.options) &&
        !question.options.includes(value)
      )
        throw new Error("Uma das respostas selecionadas é inválida.");
      answers[id] = value;
    }

    const { error } = await c.admin.from("journey_stage_questionnaire_responses").upsert(
      {
        content_id: contentId,
        enrollment_id: visible.enrollment.id,
        user_id: c.userId,
        answers,
        submitted_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "content_id,enrollment_id" },
    );
    if (error) throw new Error(error.message);

    // Questionários complementares nunca substituem o envio do perfil comportamental.
    if (row.step?.resource_type === "rise_assessment")
      return { ok: true, submitted: true, stepCompleted: false };
    const allSubmitted = await allStageQuestionnairesSubmitted(
      c.admin,
      visible.rows,
      row,
      visible.enrollment.id,
      c.userId,
    );
    if (!allSubmitted) return { ok: true, submitted: true, stepCompleted: false };

    const { data: previous, error: previousError } = await c.admin
      .from("journey_content_progress")
      .select("completed, completed_at, current_seconds, duration_seconds")
      .eq("enrollment_id", visible.enrollment.id)
      .eq("step_key", row.step_key)
      .maybeSingle();
    if (previousError)
      throw new Error(
        "Suas respostas foram salvas, mas não foi possível atualizar o progresso. Tente enviar novamente.",
      );
    const { error: progressError } = await c.admin.from("journey_content_progress").upsert(
      {
        enrollment_id: visible.enrollment.id,
        step_key: row.step_key,
        user_id: c.userId,
        current_seconds: previous?.current_seconds ?? 0,
        duration_seconds: previous?.duration_seconds ?? null,
        completed: true,
        completed_at: previous?.completed_at ?? new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "enrollment_id,step_key" },
    );
    if (progressError) throw new Error(progressError.message);
    if (await completeAutomaticStep(visible.enrollment.id, row.step_key, "final_submission"))
      await notifyStageCompleted(visible.enrollment.id, c.userId, row.step_key);

    return { ok: true, submitted: true, stepCompleted: true };
  }

  if (action === "createJourneyUpload") {
    await requireStaff(c);
    const image = ["image/png", "image/jpeg", "image/webp"].includes(d.contentType);
    const video = ["video/mp4", "video/webm", "video/quicktime"].includes(d.contentType);
    if (d.kind === "cover" && (!image || d.size > 12_000_000))
      throw new Error("A capa deve ser PNG, JPG ou WebP e ter no máximo 12 MB.");
    if (d.kind === "media" && !video) throw new Error("A gravação deve ser MP4, WebM ou MOV.");
    const ext =
      String(d.fileName)
        .split(".")
        .pop()
        ?.toLowerCase()
        .replace(/[^a-z0-9]/g, "") || "bin";
    // Materiais: até 100 MB e sem arquivos que rodam código no navegador ou no computador.
    if (d.kind !== "cover" && d.kind !== "media") {
      if (!(Number(d.size) > 0) || Number(d.size) > 100_000_000)
        throw new Error("O material deve ter no máximo 100 MB.");
      if (BLOCKED_UPLOAD_EXTENSIONS.has(ext))
        throw new Error(
          "Este tipo de arquivo não é aceito. Envie PDF, documento, planilha, imagem ou áudio.",
        );
    }
    const folder = d.kind === "cover" ? "covers" : d.kind === "media" ? "media" : "materials";
    const path = `${folder}/${c.userId}/${crypto.randomUUID()}.${ext}`;
    const { data, error } = await c.admin.storage
      .from("journey-content")
      .createSignedUploadUrl(path, { upsert: false });
    if (error || !data) throw new Error(error?.message ?? "Não foi possível preparar o upload.");
    return { path, token: data.token };
  }
  const { library, item } = await requireContent(c, d.stepKey, d.contentId);
  if (action === "getJourneyContent") {
    const available = library.items.filter(
      (x: any) => videoFormats.has(x.format) && x.availability !== "coming_soon",
    );
    const i = available.findIndex((x: any) => x.stepKey === item.stepKey);
    return {
      item,
      enrollmentId: library.enrollmentId,
      previous: i > 0 ? available[i - 1].stepKey : null,
      next: i >= 0 && i < available.length - 1 ? available[i + 1].stepKey : null,
      nextTitle: i >= 0 && i < available.length - 1 ? available[i + 1].title : null,
    };
  }
  if (action === "getJourneyStudyState") {
    const [{ data: note }, { data: markers }, { data: progress }] = await Promise.all([
      c.admin
        .from("journey_content_notes")
        .select("content, updated_at")
        .eq("user_id", c.userId)
        .eq("step_key", d.stepKey)
        .maybeSingle(),
      c.admin
        .from("journey_content_markers")
        .select("id, timestamp_seconds, reflection, created_at")
        .eq("user_id", c.userId)
        .eq("step_key", d.stepKey)
        .filter("content_id", d.contentId ? "eq" : "is", d.contentId ?? null)
        .order("timestamp_seconds"),
      c.admin
        .from("journey_content_progress")
        .select("current_seconds, duration_seconds, completed")
        .eq("enrollment_id", library.enrollmentId)
        .eq("step_key", d.stepKey)
        .maybeSingle(),
    ]);
    return {
      note: note?.content ?? "",
      markers: markers ?? [],
      currentSeconds: item.currentSeconds ?? progress?.current_seconds ?? 0,
      durationSeconds: item.durationSeconds ?? null,
      completed: !!(item.videoCompleted ?? item.completed),
    };
  }
  if (action === "saveJourneyContentNote") {
    const { error } = await c.admin.from("journey_content_notes").upsert(
      {
        enrollment_id: library.enrollmentId,
        step_key: d.stepKey,
        user_id: c.userId,
        content: String(d.content ?? "").slice(0, 30000),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id,step_key" },
    );
    if (error) throw new Error(error.message);
    return { ok: true };
  }
  if (action === "addJourneyContentMarker") {
    const { data, error } = await c.admin
      .from("journey_content_markers")
      .insert({
        enrollment_id: library.enrollmentId,
        step_key: d.stepKey,
        user_id: c.userId,
        content_id: d.contentId || null,
        timestamp_seconds: d.timestampSeconds,
        reflection: d.reflection,
      })
      .select("id, timestamp_seconds, reflection, created_at")
      .single();
    if (error) throw new Error(error.message);
    return data;
  }
  if (action === "saveJourneyContentProgress") {
    if (await isStaff(c)) return { completed: false, preview: true };
    if (
      !Number.isFinite(d.currentSeconds) ||
      d.currentSeconds < 0 ||
      (d.durationSeconds != null && (!Number.isFinite(d.durationSeconds) || d.durationSeconds <= 0))
    )
      throw new Error("Progresso de vídeo inválido.");
    const { data: old } = await c.admin
      .from("journey_content_progress")
      .select("completed, completed_at")
      .eq("enrollment_id", library.enrollmentId)
      .eq("step_key", d.stepKey)
      .maybeSingle();
    const completed =
      !!old?.completed ||
      (d.ended === true && d.durationSeconds > 0 && d.currentSeconds >= d.durationSeconds * 0.9);
    const { error } = await c.admin.from("journey_content_progress").upsert(
      {
        enrollment_id: library.enrollmentId,
        step_key: d.stepKey,
        user_id: c.userId,
        current_seconds: d.currentSeconds,
        duration_seconds: d.durationSeconds ?? null,
        completed,
        // Mantém a data real da primeira conclusão.
        completed_at: completed ? (old?.completed_at ?? new Date().toISOString()) : null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "enrollment_id,step_key" },
    );
    if (error) throw new Error(error.message);
    if (completed && (await completeAutomaticStep(library.enrollmentId, d.stepKey, "player_ended")))
      await notifyStageCompleted(library.enrollmentId, c.userId, d.stepKey);
    return { completed };
  }
  throw new Error("Ação de conteúdo inválida.");
}

/**
 * Etapas com conclusão automática (vídeo assistido ou questionário enviado)
 * precisam ser marcadas em journey_step_progress, que é o que move a "próxima etapa".
 * Só conclui se a regra da etapa for a esperada e ela ainda não estiver concluída.
 * Retorna true quando a etapa acabou de ser concluída.
 */
async function completeAutomaticStep(
  enrollmentId: string,
  stepKey: string,
  rule: "player_ended" | "final_submission",
) {
  const { data, error } = await admin.rpc("complete_automatic_journey_step", {
    p_enrollment_id: enrollmentId,
    p_step_key: stepKey,
    p_rule: rule,
  });
  if (error) throw new Error(error.message);
  return data === true;
}

/** Marca como concluídas as etapas do mapeamento comportamental e avisa a equipe. */
async function markAssessmentSteps(
  c: Context,
  enrollmentId: string,
  stepKeys: string[],
  now = new Date().toISOString(),
) {
  for (const stepKey of stepKeys) {
    const writes = await Promise.all([
      c.admin.from("journey_content_progress").upsert(
        {
          enrollment_id: enrollmentId,
          user_id: c.userId,
          step_key: stepKey,
          current_seconds: 0,
          completed: true,
          completed_at: now,
          updated_at: now,
        },
        { onConflict: "enrollment_id,step_key" },
      ),
      c.admin.from("journey_step_progress").upsert(
        {
          enrollment_id: enrollmentId,
          step_key: stepKey,
          status: "completed",
          completed_at: now,
          confirmation_source: "assessment_system",
          updated_at: now,
        },
        { onConflict: "enrollment_id,step_key" },
      ),
    ]);
    for (const write of writes) if (write.error) throw new Error(write.error.message);
    await notifyStageCompleted(enrollmentId, c.userId, stepKey);
  }
}

async function ownEnrollment(c: Context) {
  const { data, error } = await c.admin
    .from("enrollments")
    .select("id, mentee_id")
    .eq("mentee_id", c.userId)
    .neq("status", "desativada")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Sua jornada ainda não possui uma matrícula ativa.");
  return data;
}
async function ownAttempt(c: Context, id: string) {
  const { data, error } = await c.admin
    .from("assessment_attempts")
    .select("*")
    .eq("id", id)
    .eq("mentee_id", c.userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Aplicação não encontrada.");
  return data;
}
const publicAssessment = (result: any, full: boolean) =>
  filterAssessmentResultForAudience(result, full ? "mentee_full" : "mentee_summary");
async function plans(c: Context, attemptId: string, includePrivate: boolean) {
  const { data, error } = await c.admin
    .from("assessment_development_plans")
    .select("*")
    .eq("attempt_id", attemptId)
    .order("created_at");
  if (error) throw new Error(error.message);
  const visible = includePrivate
    ? (data ?? [])
    : (data ?? []).filter((x: any) => x.shared_with_mentee);
  if (!includePrivate || !visible.length) return visible;
  const { data: notes } = await c.admin
    .from("assessment_development_private_notes")
    .select("plan_id, content")
    .in(
      "plan_id",
      visible.map((x: any) => x.id),
    );
  const byId = new Map((notes ?? []).map((x: any) => [x.plan_id, x.content]));
  return visible.map((x: any) => ({ ...x, internal_notes: byId.get(x.id) ?? "" }));
}

const OPENAI_RESPONSES_ENDPOINT = "https://api.openai.com/v1/responses";
const OPENAI_BACKGROUND_POLL_INTERVAL_MS = 4_000;
const OPENAI_BACKGROUND_POLL_WINDOW_MS = 280_000;
const AI_AUDIENCE = "mentor_full";
const AI_RESPONSE_FORMAT_NAME = "rise_assessment_interpretation";
const AI_INSTRUCTIONS = `Você interpreta resultados já calculados do Mapeamento de Desenvolvimento RISE.
O cálculo é definitivo e foi feito pelo algoritmo RISE. Nunca recalcule, corrija, estime, normalize ou invente pontuações.
O instrumento RISE é inspirado no modelo DISC, sem alegação de certificação, oficialidade ou validação por terceiros.
Os fatores D, I, S e C são intensidades independentes e não precisam somar 100%. Preserve Natural e Adaptado separadamente.
Use somente os resultados fornecidos. Não faça diagnóstico clínico, não rotule a pessoa e não trate tendências como verdades absolutas.
Escreva em português brasileiro, com linguagem respeitosa, clara, aprofundada e útil para desenvolvimento profissional. Evite frases telegráficas, repetição entre seções e generalidades que serviriam para qualquer pessoa.
Cada afirmação deve ser compatível com os scores e evidências recebidos. Diferencie observação, hipótese exploratória, possível impacto e sugestão prática. Em evidence_notes, cite somente evidence_ids presentes na entrada.
Entregue profundidade equivalente a uma devolutiva profissional completa:
- summary_for_mentee: síntese acolhedora em 3 a 5 parágrafos, conectando perfil, contexto profissional, forças e prioridades sem expor notas privadas;
- profile_essence: leitura integrada e específica, sem rótulo definitivo;
- natural_profile_insights e adapted_profile_insights: explique padrões, recursos, necessidades e possíveis efeitos de cada perspectiva;
- adaptation_dynamics: compare Natural e Adaptado, destacando aproximações, contrastes, possíveis demandas do contexto e perguntas que merecem validação;
- strengths, competencies e leadership_insights: descreva manifestação provável, contribuição e condição em que cada recurso tende a funcionar melhor;
- development_points, attention_points e behavior_patterns: apresente hipóteses cuidadosas, possíveis impactos e sinais concretos a observar, sem concluir incapacidade;
- development_recommendations: ações observáveis, pequenas, mensuráveis e aplicáveis ao trabalho;
- reflection_questions: perguntas abertas, específicas e não indutivas;
- communication_guidance: orientações práticas de comunicação, feedback, alinhamento e tomada de decisão;
- mentor_guidance: hipóteses e cuidados exclusivos da equipe, incluindo o que validar antes de concluir;
- mentor_conversation_agenda: sequência sugerida para uma conversa de devolutiva, com objetivo e foco de cada etapa.
Para recommended_readings, pesquise na web e recomende somente livros reais, com autor correto e ao menos uma fonte HTTPS confiável por obra. Não invente títulos, autores ou links.
summary_for_mentee deve ser um resumo seguro e acolhedor. mentor_guidance e evidence_notes são exclusivos da equipe até revisão.
Não repita scores em todas as seções e não crie percentis, benchmarks, diagnósticos ou comparações populacionais.
Retorne exclusivamente o JSON definido pelo schema.`;

function assessmentEvidenceIds(result: any) {
  const ids = new Set<string>();
  for (const collection of [
    result.indicators,
    result.disc?.natural?.factors,
    result.disc?.adapted?.factors,
    result.competencies,
    result.comparisons,
    result.motivations,
    result.leadership,
    result.strengths,
    result.development,
  ]) {
    for (const item of collection ?? []) {
      for (const id of item.evidence ?? item.itemIds ?? []) if (typeof id === "string") ids.add(id);
    }
  }
  return [...ids].sort();
}

function assessmentAIInput(result: any) {
  return {
    methodology: {
      assessment_version: result.assessmentVersion,
      scoring_version: result.scoringVersion,
      scale:
        "Competências usam scores determinísticos de 1 a 5. D, I, S e C usam intensidades independentes de 0 a 100 e não precisam somar 100%. Diferenças são Adaptado menos Natural.",
      constraints: [
        "Os scores não podem ser alterados.",
        "A interpretação é exploratória e não diagnóstica.",
        "Natural e Adaptado são perspectivas de autorrelato.",
      ],
    },
    calculated_result: {
      indicators: result.indicators,
      disc: result.disc,
      competencies: result.competencies,
      comparisons: result.comparisons,
      motivations: result.motivations,
      leadership: result.leadership,
      strengths: result.strengths,
      development: result.development,
      summary: result.summary,
      limitations: result.limitations,
    },
    allowed_evidence_ids: assessmentEvidenceIds(result),
  };
}

function responseOutputText(payload: any) {
  for (const item of payload?.output ?? []) {
    for (const content of item?.content ?? []) {
      if (content?.type === "refusal") throw new Error("A OpenAI recusou esta interpretação.");
      if (content?.type === "output_text" && typeof content.text === "string") return content.text;
    }
  }
  throw new Error("A OpenAI não retornou a interpretação estruturada.");
}

function openAIConfiguration() {
  const apiKey = Deno.env.get("OPENAI_API_KEY")?.trim();
  const model = Deno.env.get("OPENAI_MODEL")?.trim();
  if (!apiKey) throw new Error("OPENAI_API_KEY não configurada no backend.");
  if (!model) throw new Error("OPENAI_MODEL não configurado no backend.");
  return { apiKey, model };
}

function assessmentInterpretationFromPayload(payload: any, model: string) {
  if (payload?.status !== "completed")
    throw new Error(
      `A OpenAI encerrou a geração com status ${String(payload?.status ?? "desconhecido")}.`,
    );
  const interpretation = parseAIAssessmentInterpretation(JSON.parse(responseOutputText(payload)));
  return {
    ...interpretation,
    _meta: {
      model,
      prompt_version: PROMPT_VERSION,
      schema_version: AI_OUTPUT_SCHEMA_VERSION,
      response_id: String(payload.id ?? ""),
    },
  };
}

async function startAssessmentInterpretation(result: any) {
  const { apiKey, model } = openAIConfiguration();

  const response = await fetch(OPENAI_RESPONSES_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      // A API mantém a resposta temporariamente para consultas do modo background.
      // Preserva a configuração original de retenção; falhas e expiração são recuperáveis.
      background: true,
      store: false,
      reasoning: { effort: "low" },
      max_output_tokens: 12000,
      instructions: AI_INSTRUCTIONS,
      input: JSON.stringify(assessmentAIInput(result)),
      tools: [{ type: "web_search", search_context_size: "low" }],
      tool_choice: "required",
      text: {
        format: {
          type: "json_schema",
          name: AI_RESPONSE_FORMAT_NAME,
          strict: true,
          schema: AI_ASSESSMENT_OUTPUT_JSON_SCHEMA,
        },
      },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok)
    throw new Error(`A OpenAI retornou HTTP ${response.status} ao iniciar a interpretação.`);
  const payload = await response.json();
  if (!payload?.id) throw new Error("A OpenAI não retornou o identificador da interpretação.");
  return { payload, model };
}

async function retrieveAssessmentInterpretation(responseId: string) {
  const { apiKey, model } = openAIConfiguration();
  const response = await fetch(`${OPENAI_RESPONSES_ENDPOINT}/${encodeURIComponent(responseId)}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok)
    throw new Error(`A OpenAI retornou HTTP ${response.status} ao consultar a interpretação.`);
  return { payload: await response.json(), model };
}

function pendingAssessmentControl(row: any) {
  const value = row?.output;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const responseId = value._pending_response_id;
  if (typeof responseId !== "string" || !responseId) return null;
  return {
    responseId,
    model: typeof value._pending_model === "string" ? value._pending_model : "",
    startedAt:
      typeof value._pending_started_at === "string" ? value._pending_started_at : row.created_at,
  };
}

async function markAssessmentAIFailed(rowId: string, attemptId: string, message: string) {
  console.error("assessment_ai_failed", { attemptId, promptVersion: PROMPT_VERSION, message });
  await admin
    .from("assessment_ai_outputs")
    .update({ status: "failed", output: null, generated_at: null })
    .eq("id", rowId)
    .eq("status", "pending");
}

async function persistCompletedAssessmentAI(
  rowId: string,
  attemptId: string,
  payload: any,
  model: string,
) {
  const output = assessmentInterpretationFromPayload(payload, model);
  const { error } = await admin
    .from("assessment_ai_outputs")
    .update({ status: "generated", output, generated_at: new Date().toISOString() })
    .eq("id", rowId)
    .eq("status", "pending");
  if (error) throw new Error(error.message);
  console.info("assessment_ai_generated", {
    attemptId,
    promptVersion: PROMPT_VERSION,
    responseId: payload.id,
  });
}

async function applyAssessmentResponseState(
  row: any,
  attemptId: string,
  payload: any,
  model: string,
) {
  if (payload?.status === "completed") {
    try {
      await persistCompletedAssessmentAI(row.id, attemptId, payload, model);
      return "generated";
    } catch (error) {
      // Resposta concluída mas fora do formato esperado: não adianta tentar de novo
      // a mesma resposta; marca como falha para a equipe poder gerar outra.
      await markAssessmentAIFailed(
        row.id,
        attemptId,
        `A interpretação veio fora do formato esperado: ${
          error instanceof Error ? error.message : "erro desconhecido"
        }`,
      );
      return "failed";
    }
  }
  if (["failed", "cancelled", "incomplete"].includes(String(payload?.status))) {
    const detail =
      payload?.error?.message ?? payload?.incomplete_details?.reason ?? payload?.status;
    await markAssessmentAIFailed(
      row.id,
      attemptId,
      `A OpenAI encerrou a geração: ${String(detail ?? "status desconhecido")}.`,
    );
    return "failed";
  }
  return "pending";
}

async function pollAssessmentAI(row: any, attemptId: string, responseId: string) {
  const deadline = Date.now() + OPENAI_BACKGROUND_POLL_WINDOW_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, OPENAI_BACKGROUND_POLL_INTERVAL_MS));
    try {
      const { payload, model } = await retrieveAssessmentInterpretation(responseId);
      const state = await applyAssessmentResponseState(row, attemptId, payload, model);
      if (state !== "pending") return;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Falha não identificada.";
      console.warn("assessment_ai_poll_retry", {
        attemptId,
        promptVersion: PROMPT_VERSION,
        responseId,
        message,
      });
    }
  }
  console.info("assessment_ai_poll_deferred", {
    attemptId,
    promptVersion: PROMPT_VERSION,
    responseId,
  });
}

async function beginAssessmentAIGeneration(row: any, attemptId: string, result: any) {
  try {
    const { payload, model } = await startAssessmentInterpretation(result);
    if (payload.status === "completed") {
      await persistCompletedAssessmentAI(row.id, attemptId, payload, model);
      return;
    }
    if (!["queued", "in_progress"].includes(String(payload.status))) {
      await applyAssessmentResponseState(row, attemptId, payload, model);
      return;
    }
    const pendingOutput = {
      _pending_response_id: String(payload.id),
      _pending_model: model,
      _pending_started_at: new Date().toISOString(),
    };
    const { error } = await admin
      .from("assessment_ai_outputs")
      .update({ output: pendingOutput })
      .eq("id", row.id)
      .eq("status", "pending");
    if (error) throw new Error(error.message);
    const task = pollAssessmentAI({ ...row, output: pendingOutput }, attemptId, String(payload.id));
    const edgeRuntime = (globalThis as any).EdgeRuntime;
    if (edgeRuntime?.waitUntil) edgeRuntime.waitUntil(task);
    else await task;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Falha não identificada.";
    await markAssessmentAIFailed(row.id, attemptId, message);
  }
}

async function findAssessmentAIOutput(attemptId: string, promptVersion?: string) {
  let query = admin
    .from("assessment_ai_outputs")
    .select("*")
    .eq("attempt_id", attemptId)
    .eq("audience", AI_AUDIENCE);
  if (promptVersion) query = query.eq("prompt_version", promptVersion);
  const { data, error } = await query
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

async function createAssessmentAIOutput(attemptId: string, result: any) {
  const evidenceIds = assessmentEvidenceIds(result);
  const { data, error } = await admin
    .from("assessment_ai_outputs")
    .insert({
      attempt_id: attemptId,
      audience: AI_AUDIENCE,
      prompt_version: PROMPT_VERSION,
      status: "pending",
      authorized_sections: [...AI_MENTEE_RELEASE_SECTIONS],
      evidence_ids: evidenceIds,
      output: null,
      generated_at: null,
    })
    .select("*")
    .single();
  if (!error) return { row: data, shouldGenerate: true };
  if (error.code !== "23505") throw new Error(error.message);
  const existing = await findAssessmentAIOutput(attemptId, PROMPT_VERSION);
  return { row: existing, shouldGenerate: false };
}

async function queueAssessmentAI(attemptId: string, result: any) {
  const { row, shouldGenerate } = await createAssessmentAIOutput(attemptId, result);
  if (!row || !shouldGenerate) return row;
  await beginAssessmentAIGeneration(row, attemptId, result);
  return row;
}

async function queueAssessmentAISafely(attemptId: string, result: any) {
  try {
    return await queueAssessmentAI(attemptId, result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Falha não identificada.";
    console.error("assessment_ai_queue_failed", {
      attemptId,
      promptVersion: PROMPT_VERSION,
      message,
    });
    return null;
  }
}

const ASSESSMENT_AI_STALE_MS = 15 * 60_000;
const isStalePending = (row: any) => {
  const control = pendingAssessmentControl(row);
  const startedAt = new Date(control?.startedAt ?? row?.created_at ?? 0).getTime();
  return (
    row?.status === "pending" &&
    Number.isFinite(startedAt) &&
    Date.now() - startedAt > ASSESSMENT_AI_STALE_MS
  );
};

async function refreshPendingAssessmentAI(row: any) {
  const control = pendingAssessmentControl(row);
  if (!control) {
    // Pendente sem identificador da OpenAI e há muito tempo: a geração nunca começou.
    if (isStalePending(row)) {
      await markAssessmentAIFailed(
        row.id,
        row.attempt_id,
        "A geração não chegou a começar e precisa ser feita novamente.",
      );
      return (await findAssessmentAIOutput(row.attempt_id, row.prompt_version)) ?? row;
    }
    return row;
  }
  try {
    const { payload, model } = await retrieveAssessmentInterpretation(control.responseId);
    const state = await applyAssessmentResponseState(row, row.attempt_id, payload, model);
    if (state === "pending") return row;
    return (await findAssessmentAIOutput(row.attempt_id, row.prompt_version)) ?? row;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Falha não identificada.";
    // Depois de 15 minutos sem conseguir consultar, encerra como falha (qualquer erro),
    // para não deixar a interpretação "pendente para sempre".
    if (isStalePending(row)) {
      await markAssessmentAIFailed(
        row.id,
        row.attempt_id,
        "A resposta assíncrona expirou antes da conclusão e precisa ser gerada novamente.",
      );
      return (await findAssessmentAIOutput(row.attempt_id, row.prompt_version)) ?? row;
    }
    console.warn("assessment_ai_refresh_deferred", {
      attemptId: row.attempt_id,
      promptVersion: row.prompt_version,
      responseId: control.responseId,
      message,
    });
    return row;
  }
}

async function assessmentAIView(attemptId: string, options: { staff: boolean; released: boolean }) {
  let row = await findAssessmentAIOutput(attemptId, PROMPT_VERSION);
  const legacy = await findAssessmentAIOutput(attemptId);
  if (!row && !legacy)
    return {
      status: "unavailable",
      promptVersion: PROMPT_VERSION,
      generatedAt: null,
      authorizedSections: [],
      output: null,
      canRetry: true,
      fallbackPromptVersion: null,
    };
  if (!row && legacy) row = legacy;
  if (row.status === "pending") row = await refreshPendingAssessmentAI(row);
  let output = null;
  let fallbackPromptVersion: string | null = null;
  if (row.status === "generated" && row.output) {
    if (options.staff) output = row.output;
    else if (options.released)
      output = projectAIAssessmentSections(row.output, row.authorized_sections ?? []);
    else output = projectAIAssessmentSections(row.output, ["summary_for_mentee"]);
  } else if (
    legacy?.status === "generated" &&
    legacy.output &&
    legacy.prompt_version !== row.prompt_version
  ) {
    fallbackPromptVersion = legacy.prompt_version;
    if (options.staff) output = legacy.output;
    else if (options.released)
      output = projectAIAssessmentSections(legacy.output, legacy.authorized_sections ?? []);
    else output = projectAIAssessmentSections(legacy.output, ["summary_for_mentee"]);
  }
  return {
    status: row.status,
    promptVersion: row.prompt_version,
    generatedAt: row.generated_at,
    authorizedSections: options.staff
      ? [...AI_MENTOR_SECTIONS]
      : options.released
        ? (row.authorized_sections ?? [])
        : ["summary_for_mentee"],
    output,
    canRetry:
      row.status === "failed" ||
      (options.staff && (row.status === "generated" || isStalePending(row))),
    fallbackPromptVersion,
  };
}

async function generateAssessmentAIExplicitly(c: Context, d: any) {
  const staff = await isStaff(c);
  const attempt = staff
    ? (await c.admin.from("assessment_attempts").select("*").eq("id", d.attemptId).maybeSingle())
        .data
    : await ownAttempt(c, d.attemptId);
  if (!attempt || attempt.status !== "completed" || !attempt.calculated_result)
    throw new Error("O mapeamento precisa estar concluído antes da interpretação.");
  if (d.force && !staff)
    throw new Error("A regeneração de uma interpretação concluída é restrita à equipe RISE NOW.");

  let row = await findAssessmentAIOutput(attempt.id, PROMPT_VERSION);
  if (row && staff && isStalePending(row)) {
    // Geração travada há mais de 15 minutos: libera para a equipe gerar de novo.
    await markAssessmentAIFailed(row.id, attempt.id, "Geração travada encerrada pela equipe.");
    row = (await findAssessmentAIOutput(attempt.id, PROMPT_VERSION)) ?? row;
  }
  if (!row) {
    const created = await createAssessmentAIOutput(attempt.id, attempt.calculated_result);
    row = created.row;
    if (created.shouldGenerate && row)
      await beginAssessmentAIGeneration(row, attempt.id, attempt.calculated_result);
  } else if (row.status === "failed" || (row.status === "generated" && d.force)) {
    const quota = await c.admin.rpc("consume_operation_quota", {
      p_user_id: c.userId,
      p_operation: "assessment_ai_retry",
      p_limit: staff ? 10 : 3,
      p_cooldown_seconds: 300,
    });
    if (quota.error) throw new Error(quota.error.message);
    const { data, error } = await c.admin
      .from("assessment_ai_outputs")
      .update({ status: "pending", output: null, generated_at: null })
      .eq("id", row.id)
      .neq("status", "pending")
      .select("*")
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (data) {
      row = data;
      await beginAssessmentAIGeneration(row, attempt.id, attempt.calculated_result);
    }
  }
  await audit(c, d.force ? "assessment_ai_regenerated" : "assessment_ai_retried", attempt.id, {
    promptVersion: PROMPT_VERSION,
  });
  return assessmentAIView(attempt.id, {
    staff,
    released: attempt.report_status === "full_report_released",
  });
}

async function assessmentAction(c: Context, action: string, d: any) {
  if (action === "getMyAssessmentState") {
    const enrollment = await ownEnrollment(c);
    const { data: attempt, error } = await c.admin
      .from("assessment_attempts")
      .select(
        "id, status, current_index, started_at, completed_at, report_status, assessment_version, scoring_version",
      )
      .eq("enrollment_id", enrollment.id)
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!attempt) return { attempt: null, answers: [] };
    const { data: responses } = await c.admin
      .from("assessment_responses")
      .select("item_id, value")
      .eq("attempt_id", attempt.id);
    return {
      attempt,
      answers: (responses ?? []).map((x: any) => ({ itemId: x.item_id, value: x.value })),
    };
  }
  if (action === "startAssessment") {
    const enrollment = await ownEnrollment(c);
    const { data: open, error: openError } = await c.admin
      .from("assessment_attempts")
      .select("id, status, current_index")
      .eq("enrollment_id", enrollment.id)
      .eq("status", "in_progress")
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (openError) throw new Error(openError.message);
    if (open) return open;
    const quota = await c.admin.rpc("consume_operation_quota", {
      p_user_id: c.userId,
      p_operation: "assessment_start",
      p_limit: 2,
      p_cooldown_seconds: 60,
    });
    if (quota.error) throw new Error(quota.error.message);
    const { data, error } = await c.admin
      .from("assessment_attempts")
      .insert({
        enrollment_id: enrollment.id,
        mentee_id: c.userId,
        assessment_version: ASSESSMENT_VERSION,
        scoring_version: SCORING_VERSION,
        prompt_version: PROMPT_VERSION,
        status: "in_progress",
        current_index: 0,
        report_status: "full_report_locked",
      })
      .select("id, status, current_index")
      .single();
    if (error) throw new Error(error.message);
    return data;
  }
  if (action === "saveAssessmentAnswer") {
    const index = ASSESSMENT_QUESTIONS.findIndex((q: any) => q.id === d.itemId);
    if (index < 0 || !Number.isInteger(d.value) || d.value < 1 || d.value > 5)
      throw new Error("Resposta inválida.");
    const attempt = await ownAttempt(c, d.attemptId);
    if (attempt.status !== "in_progress") throw new Error("Esta aplicação já foi concluída.");
    const q = ASSESSMENT_QUESTIONS[index];
    const { error } = await c.admin.from("assessment_responses").upsert(
      {
        attempt_id: d.attemptId,
        item_id: d.itemId,
        perspective: q.perspective,
        value: d.value,
        answered_at: new Date().toISOString(),
      },
      { onConflict: "attempt_id,item_id" },
    );
    if (error) throw new Error(error.message);
    const currentIndex = Math.min(index + 1, ASSESSMENT_QUESTIONS.length - 1);
    await c.admin
      .from("assessment_attempts")
      .update({ current_index: currentIndex, updated_at: new Date().toISOString() })
      .eq("id", d.attemptId);
    return { ok: true, currentIndex };
  }
  if (action === "completeAssessment") {
    const attempt = await ownAttempt(c, d.attemptId);
    if (d.stepKey) {
      const { library, item } = await requireContent(c, d.stepKey);
      if (library.enrollmentId !== attempt.enrollment_id || item.resourceType !== "rise_assessment")
        throw new Error("Esta etapa não corresponde ao mapeamento comportamental.");
    }
    const alreadyCompleted = attempt.status === "completed" && !!attempt.calculated_result;
    const { data: responses, error } = await c.admin
      .from("assessment_responses")
      .select("item_id, value")
      .eq("attempt_id", d.attemptId);
    if (error) throw new Error(error.message);
    const result = alreadyCompleted
      ? attempt.calculated_result
      : calculateAssessment(
          (responses ?? []).map((x: any) => ({ itemId: x.item_id, value: x.value })),
        );
    const now = new Date().toISOString();
    const { error: ue } = alreadyCompleted
      ? { error: null }
      : await c.admin
          .from("assessment_attempts")
          .update({
            status: "completed",
            assessment_version: ASSESSMENT_VERSION,
            scoring_version: SCORING_VERSION,
            prompt_version: PROMPT_VERSION,
            current_index: ASSESSMENT_QUESTIONS.length,
            completed_at: now,
            calculated_at: result.calculatedAt,
            calculated_result: result,
            report_status: "summary_available",
            updated_at: now,
          })
          .eq("id", d.attemptId);
    if (ue) throw new Error(ue.message);
    // Respondido pela etapa ou por "Meu mapeamento": a etapa do mapeamento conclui igual.
    const assessmentSteps = d.stepKey
      ? [String(d.stepKey)]
      : ((await loadLibrary(c, false))?.items ?? [])
          .filter((item: any) => item.resourceType === "rise_assessment" && !item.completed)
          .map((item: any) => item.stepKey);
    await markAssessmentSteps(c, attempt.enrollment_id, assessmentSteps, now);
    await queueAssessmentAISafely(attempt.id, result);
    return publicAssessment(
      result,
      alreadyCompleted && attempt.report_status === "full_report_released",
    );
  }
  if (action === "getMyAssessmentProfile") {
    const enrollment = await ownEnrollment(c);
    const { data: attempts, error } = await c.admin
      .from("assessment_attempts")
      .select(
        "id, status, started_at, completed_at, assessment_version, scoring_version, report_status, reviewed_at, released_at, calculated_result",
      )
      .eq("enrollment_id", enrollment.id)
      .order("started_at", { ascending: false });
    if (error) throw new Error(error.message);
    const mapped = (attempts ?? []).map((x: any) => ({
      ...x,
      calculated_result: x.calculated_result
        ? publicAssessment(x.calculated_result, x.report_status === "full_report_released")
        : null,
    }));
    const latest = mapped.find((x: any) => x.status === "completed") ?? null;
    return {
      enrollmentId: enrollment.id,
      latest,
      attempts: mapped.map(({ calculated_result: _r, ...x }: any) => x),
      plans: latest ? await plans(c, latest.id, false) : [],
      aiAnalysis: latest
        ? await assessmentAIView(latest.id, {
            staff: false,
            released: latest.report_status === "full_report_released",
          })
        : null,
    };
  }
  if (action === "generateAssessmentInterpretation") return generateAssessmentAIExplicitly(c, d);
  await requireStaff(c);
  if (action === "getMentorAssessmentProfile") {
    const { data: enrollment, error: ee } = await c.admin
      .from("enrollments")
      .select(
        "id, mentee:profiles!enrollments_mentee_id_fkey(id, display_name, full_name, email, profession)",
      )
      .eq("id", d.enrollmentId)
      .maybeSingle();
    if (ee || !enrollment) throw new Error(ee?.message ?? "Participante não encontrado.");
    const { data: attempts, error } = await c.admin
      .from("assessment_attempts")
      .select("*")
      .eq("enrollment_id", d.enrollmentId)
      .order("started_at", { ascending: false });
    if (error) throw new Error(error.message);
    const latest = (attempts ?? []).find((x: any) => x.status === "completed") ?? null;
    return {
      enrollment,
      latest,
      attempts: (attempts ?? []).map(({ calculated_result: _r, ...x }: any) => x),
      plans: latest ? await plans(c, latest.id, true) : [],
      aiAnalysis: latest
        ? await assessmentAIView(latest.id, { staff: true, released: true })
        : null,
    };
  }
  if (action === "releaseAssessmentReport") {
    const { data: attempt } = await c.admin
      .from("assessment_attempts")
      .select("id, status")
      .eq("id", d.attemptId)
      .eq("enrollment_id", d.enrollmentId)
      .maybeSingle();
    if (!attempt || attempt.status !== "completed")
      throw new Error("Relatório concluído não encontrado.");
    const now = new Date().toISOString();
    const { error } = await c.admin
      .from("assessment_attempts")
      .update({
        report_status: "full_report_released",
        reviewed_by: c.userId,
        reviewed_at: now,
        released_by: c.userId,
        released_at: now,
        updated_at: now,
      })
      .eq("id", d.attemptId);
    if (error) throw new Error(error.message);
    await audit(c, "assessment_report_released", d.attemptId, { enrollmentId: d.enrollmentId });
    return { ok: true };
  }
  if (action === "saveAssessmentDevelopmentPlan") {
    const { data: id, error } = await c.admin.rpc("create_assessment_development_plan", {
      p_actor: c.userId,
      p_input: d,
    });
    if (error) throw new Error(error.message);
    return { ok: true, id };
  }
  throw new Error("Ação de avaliação inválida.");
}

const googleScopes = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.events.freebusy",
];
const googleFreeBusyScope = "https://www.googleapis.com/auth/calendar.events.freebusy";
const defaultAppBaseUrl = "https://board.mentoriarisenow.com.br";
function googleOAuthConfig() {
  const clientId = env("GOOGLE_CLIENT_ID");
  const clientSecret = env("GOOGLE_CLIENT_SECRET");
  const appBase = env("APP_BASE_URL") ?? defaultAppBaseUrl;
  let redirectUri: string;
  try {
    redirectUri = new URL("/oauth/google/return", appBase).toString();
  } catch {
    throw new Error("APP_BASE_URL da conexão Google é inválida.");
  }
  return { clientId, clientSecret, redirectUri };
}
const bytes = (value: string) => new TextEncoder().encode(value);
const b64 = (value: Uint8Array) => btoa(String.fromCharCode(...value));
const unb64 = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
const unb64url = (value: string) => {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  return unb64(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
};
async function hmac(value: string) {
  const secret = env("GOOGLE_OAUTH_STATE_SECRET");
  if (!secret) throw new Error("Segredo OAuth do Google não configurado.");
  const key = await crypto.subtle.importKey(
    "raw",
    bytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return b64(new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes(value))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}
const { googleTokens, googleAccess, googleFetch, googleBusy, saveGoogle, hasGoogleFreeBusyScope } =
  googleCalendarClient(admin);
const driveGoogle = googleCalendarClient(admin, "google_drive");
async function ownDriveAccess(userId: string) {
  if (!hasDriveScope(await driveGoogle.googleTokens(userId))) return null;
  return driveGoogle.googleAccess(userId);
}
async function bindDriveVideo(c: Context, source: any) {
  const { error } = await c.admin.from("journey_drive_authorizations").upsert(
    {
      content_id: source.id,
      source_revision: source.source_revision,
      authorized_by: c.userId,
      authorized_at: new Date().toISOString(),
    },
    { onConflict: "content_id" },
  );
  if (error)
    throw new Error("Não foi possível salvar a autorização do vídeo. Autorize-o em Conteúdos.");
}

function overlaps(startsAt: string, endsAt: string, busy: any[]) {
  const start = Date.parse(startsAt);
  const end = Date.parse(endsAt);
  return busy.some((item) => start < Date.parse(item.endsAt) && end > Date.parse(item.startsAt));
}

async function activeEnrollment(c: Context) {
  const { data, error } = await c.admin
    .from("enrollments")
    .select(
      "id, cohort_id, mentee_id, mentee:profiles!enrollments_mentee_id_fkey(email, full_name, display_name)",
    )
    .eq("mentee_id", c.userId)
    .eq("status", "ativa")
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

/**
 * Matrícula do 1:1: a da própria mentorada, ou (equipe) a matrícula escolhida para marcar
 * o 1:1 por ela. Fase 1 do assistente de agenda (decisão party-2026-12-21).
 */
async function bookingEnrollment(c: Context, d: any) {
  if (!d?.enrollmentId) return activeEnrollment(c);
  await requireStaff(c);
  const { data, error } = await c.admin
    .from("enrollments")
    .select(
      "id, cohort_id, mentee_id, mentee:profiles!enrollments_mentee_id_fkey(email, full_name, display_name)",
    )
    .eq("id", String(d.enrollmentId))
    .eq("status", "ativa")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Matrícula não encontrada ou inativa.");
  return data;
}

async function offeringById(c: Context, id: string) {
  const { data, error } = await c.admin
    .from("booking_offerings")
    .select(
      "id, mentor_id, title, description, duration_minutes, buffer_minutes, booking_notice_hours, cancellation_notice_hours, timezone, audience, status, mentor:profiles!booking_offerings_mentor_id_fkey(full_name, display_name, email), cohorts:booking_offering_cohorts(cohort_id), rules:booking_availability_rules(id, weekday, start_time, end_time, valid_from, valid_until, slot_interval_minutes, active)",
    )
    .is("deleted_at", null)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

function isEligibleForOffering(offering: any, enrollment: any) {
  if (!offering || offering.status !== "active" || !enrollment) return false;
  if (offering.audience === "all") return true;
  return (offering.cohorts ?? []).some((row: any) => row.cohort_id === enrollment.cohort_id);
}

async function availableBookingSlots(
  c: Context,
  offering: any,
  enrollment: any,
  startsAt: string,
  endsAt: string,
) {
  if (!isEligibleForOffering(offering, enrollment))
    throw new Error("Horário indisponível para a sua turma.");
  const windowStart = new Date(startsAt);
  const windowEnd = new Date(endsAt);
  if (
    !Number.isFinite(windowStart.getTime()) ||
    !Number.isFinite(windowEnd.getTime()) ||
    windowEnd <= windowStart
  )
    throw new Error("Período inválido.");
  const maxEnd = new Date(windowStart.getTime() + 45 * 86400000);
  if (windowEnd > maxEnd) throw new Error("Consulte no máximo 45 dias por vez.");

  const [
    { data: reservations, error: reservationsError },
    { data: exceptions, error: exceptionsError },
    mentorGoogle,
    menteeGoogle,
  ] = await Promise.all([
    c.admin
      .from("booking_reservations")
      .select("starts_at, ends_at")
      .in("status", ["pending", "confirmed"])
      .or(`mentor_id.eq.${offering.mentor_id},enrollment_id.eq.${enrollment.id}`)
      .lt("starts_at", windowEnd.toISOString())
      .gt("ends_at", windowStart.toISOString()),
    c.admin
      .from("booking_availability_exceptions")
      .select("starts_at, ends_at, is_available")
      .eq("offering_id", offering.id)
      .lt("starts_at", windowEnd.toISOString())
      .gt("ends_at", windowStart.toISOString()),
    googleBusy(offering.mentor_id, windowStart.toISOString(), windowEnd.toISOString()),
    googleBusy(
      enrollment.mentee_id ?? c.userId,
      windowStart.toISOString(),
      windowEnd.toISOString(),
    ),
  ]);

  if (reservationsError || exceptionsError)
    throw new Error("Não foi possível conferir os horários reservados.");
  if (!mentorGoogle.connected)
    throw new Error("A mentora precisa reconectar o Google Agenda antes de liberar reservas.");
  const reservas = (reservations ?? []).map((r: any) => ({
    startsAt: r.starts_at,
    endsAt: r.ends_at,
  }));
  const bloqueios = (exceptions ?? [])
    .filter((item: any) => !item.is_available)
    .map((item: any) => ({ startsAt: item.starts_at, endsAt: item.ends_at }));
  const google = [...mentorGoogle.busy, ...menteeGoogle.busy];
  const busy = [...reservas, ...google, ...bloqueios];
  const result = computeBookingSlots(
    offering,
    windowStart.toISOString(),
    windowEnd.toISOString(),
    busy,
  );
  const emptyReason = result.length
    ? null
    : bookingEmptyReason(offering, windowStart.toISOString(), windowEnd.toISOString(), {
        reservas,
        bloqueios,
        google,
      });
  return { slots: result, googleConnected: menteeGoogle.connected, emptyReason };
}

async function googleAction(c: Context, action: string, d: any) {
  if (["googleDriveStatus", "authorizeDriveVideo", "disconnectGoogleDrive"].includes(action)) {
    await requireStaff(c);
    if (action === "authorizeDriveVideo") {
      const token = await ownDriveAccess(c.userId);
      if (!token) throw new Error("Conecte seu Google Drive em Conteúdos primeiro.");
      const { data: source, error } = await c.admin
        .from("journey_stage_contents")
        .select("id,external_url,source_revision")
        .is("deleted_at", null)
        .eq("id", String(d.contentId ?? ""))
        .eq("active", true)
        .eq("content_type", "video")
        .single();
      if (error || !source || !driveFileId(source.external_url ?? ""))
        throw new Error("Este conteúdo não é um vídeo ativo do Drive.");
      const metadata = await readDriveVideo(
        source.external_url,
        null,
        env("APP_BASE_URL") ?? defaultAppBaseUrl,
        fetch,
        token,
      );
      await bindDriveVideo(c, source);
      const updated = await c.admin
        .from("journey_stage_contents")
        .update({
          ...(metadata.durationSeconds
            ? {
                duration_seconds: metadata.durationSeconds,
                duration_minutes: Math.ceil(metadata.durationSeconds / 60),
              }
            : {}),
          updated_at: new Date().toISOString(),
        })
        .is("deleted_at", null)
        .eq("id", source.id)
        .eq("source_revision", source.source_revision)
        .select("id")
        .is("deleted_at", null);
      if (updated.error || !updated.data?.length)
        throw new Error(
          "A gravação mudou durante a autorização. Atualize a página e autorize novamente.",
        );
      return { ok: true, durationSeconds: metadata.durationSeconds };
    }
    if (action === "disconnectGoogleDrive") {
      // Revogar no Google afeta todos os escopos do mesmo app, inclusive a Agenda.
      const unbind = await c.admin
        .from("journey_drive_authorizations")
        .delete()
        .eq("authorized_by", c.userId);
      if (unbind.error) throw new Error("Não foi possível remover as autorizações dos vídeos.");
      const disconnected = await c.admin
        .from("app_user_connections")
        .delete()
        .eq("user_id", c.userId)
        .eq("connector_id", "google_drive");
      if (disconnected.error) throw new Error("Não foi possível desconectar o Google Drive.");
      return { ok: true };
    }
    const tokens = await driveGoogle.googleTokens(c.userId);
    const token = hasDriveScope(tokens) ? await driveGoogle.googleAccess(c.userId) : null;
    const profileResponse = token
      ? await driveGoogle.googleFetch(c.userId, "/oauth2/v2/userinfo")
      : null;
    const profile = profileResponse?.ok ? await profileResponse.json() : null;
    const [contents, bindings] = await Promise.all([
      c.admin
        .from("journey_stage_contents")
        .select("id,title,external_url,source_revision,mentee_id")
        .is("deleted_at", null)
        .eq("active", true)
        .eq("content_type", "video")
        .not("external_url", "is", null)
        .order("created_at"),
      c.admin
        .from("journey_drive_authorizations")
        .select("content_id,source_revision,authorized_by"),
    ]);
    if (contents.error || bindings.error)
      throw new Error("Não foi possível verificar os vídeos do Drive.");
    const videos = (contents.data ?? []).filter((item: any) => driveFileId(item.external_url));
    const menteeIds = [...new Set(videos.map((item: any) => item.mentee_id).filter(Boolean))];
    const names = menteeIds.length
      ? await c.admin.from("profiles").select("id,full_name").in("id", menteeIds)
      : { data: [] };
    if (names.error) throw new Error("Não foi possível identificar os destinatários dos vídeos.");
    return {
      connected: !!token && !!profileResponse?.ok,
      reconnectRequired: !!tokens && (!token || !profileResponse?.ok),
      email: profile?.email ?? null,
      videos: videos.map((item: any) => ({
        id: item.id,
        title: item.title,
        audience:
          names.data?.find((person: any) => person.id === item.mentee_id)?.full_name ?? null,
        authorized:
          bindings.data?.some(
            (binding: any) =>
              binding.content_id === item.id && binding.source_revision === item.source_revision,
          ) ?? false,
      })),
    };
  }
  if (action === "startGoogleConnect" || action === "startGoogleDriveConnect") {
    const isDrive = action === "startGoogleDriveConnect";
    if (isDrive) await requireStaff(c);
    const { clientId, redirectUri } = googleOAuthConfig();
    if (!clientId)
      throw new Error("Google Agenda ainda não configurado: GOOGLE_CLIENT_ID ausente.");
    const payload = b64(
      bytes(
        JSON.stringify({
          userId: c.userId,
          expires: Date.now() + 10 * 60_000,
          connectorId: isDrive ? "google_drive" : "google_calendar",
        }),
      ),
    )
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
    const state = `${payload}.${await hmac(payload)}`;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      access_type: "offline",
      prompt: "consent",
      scope: (isDrive ? ["openid", "email", googleDriveScope] : googleScopes).join(" "),
      state,
      include_granted_scopes: isDrive ? "false" : "true",
    });
    return { authorizationUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params}` };
  }
  if (action === "completeGoogleConnect") {
    const { clientId, clientSecret, redirectUri } = googleOAuthConfig();
    if (!clientId || !clientSecret)
      throw new Error("Google Agenda ainda não configurado no servidor.");
    const [payload, signature] = String(d.state ?? "").split(".");
    if (!payload || signature !== (await hmac(payload))) throw new Error("Estado OAuth inválido.");
    const state = JSON.parse(new TextDecoder().decode(unb64url(payload)));
    const connectorId = state.connectorId ?? "google_calendar";
    if (!["google_calendar", "google_drive"].includes(connectorId))
      throw new Error("Conexão Google inválida.");
    if (connectorId === "google_drive") await requireStaff(c);
    if (state.userId !== c.userId || state.expires < Date.now())
      throw new Error("Autorização OAuth expirada.");
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: d.code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
    });
    if (!response.ok) {
      const googleError = (await response.json().catch(() => null)) as {
        error?: string;
        error_description?: string;
      } | null;
      console.error("Google OAuth token exchange failed", {
        status: response.status,
        error: googleError?.error ?? "unknown",
      });
      throw new Error(
        googleError?.error === "redirect_uri_mismatch"
          ? "O redirect do Google Agenda não está autorizado no Google Cloud."
          : "O Google não concluiu a conexão. Autorize novamente e tente de novo.",
      );
    }
    const tokens = await response.json();
    if (connectorId === "google_drive" && !hasDriveScope(tokens))
      throw new Error("O acesso de leitura do Drive não foi autorizado. Tente conectar novamente.");
    const connector = connectorId === "google_drive" ? driveGoogle : { saveGoogle, googleTokens };
    const previous = await connector.googleTokens(c.userId);
    let refreshToken = tokens.refresh_token ?? previous?.refresh_token;
    let accountId = previous?.account_id;
    if (connectorId === "google_drive") {
      const identityResponse = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!identityResponse.ok)
        throw new Error("Não foi possível confirmar a conta do Google Drive.");
      const identity = await identityResponse.json();
      accountId = identity.id;
      refreshToken =
        tokens.refresh_token ??
        (accountId && accountId === previous?.account_id ? previous?.refresh_token : null);
      if (!refreshToken)
        throw new Error(
          "O Google não liberou acesso contínuo. Reconecte o Drive e autorize novamente.",
        );
      // Uma troca de conta exige autorizar novamente cada arquivo.
      if (previous && previous.account_id !== accountId) {
        const removed = await c.admin
          .from("journey_drive_authorizations")
          .delete()
          .eq("authorized_by", c.userId);
        if (removed.error)
          throw new Error("Não foi possível atualizar as autorizações da conta anterior.");
      }
    }
    await connector.saveGoogle(c.userId, {
      ...tokens,
      refresh_token: refreshToken,
      account_id: accountId,
      expires_at: Date.now() + Number(tokens.expires_in ?? 3600) * 1000,
    });
    return { ok: true, connectorId };
  }
  if (action === "googleStatus") {
    const tokens = await googleTokens(c.userId);
    const token = await googleAccess(c.userId);
    if (!token || !hasGoogleFreeBusyScope(tokens))
      return { connected: false, reconnectRequired: !!(await googleTokens(c.userId)), email: null };
    const response = await googleFetch(c.userId, "/oauth2/v2/userinfo");
    const profile = response.ok ? await response.json() : null;
    return { connected: true, reconnectRequired: false, email: profile?.email ?? null };
  }
  if (action === "disconnectGoogle") {
    const token = await googleAccess(c.userId);
    if (token && !(await driveGoogle.googleTokens(c.userId)))
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      }).catch(() => null);
    await c.admin
      .from("app_user_connections")
      .delete()
      .eq("user_id", c.userId)
      .eq("connector_id", "google_calendar");
    return { ok: true };
  }

  if (action === "getCalendarOverview") {
    const startsAt = new Date(d.startsAt);
    const endsAt = new Date(d.endsAt);
    if (
      !Number.isFinite(startsAt.getTime()) ||
      !Number.isFinite(endsAt.getTime()) ||
      endsAt <= startsAt
    )
      throw new Error("Período inválido.");
    const tokens = await googleTokens(c.userId);
    const token = await googleAccess(c.userId);
    const googleConnected = !!token && hasGoogleFreeBusyScope(tokens);
    let googleEvents: any[] = [];
    if (googleConnected) {
      const params = new URLSearchParams({
        timeMin: startsAt.toISOString(),
        timeMax: endsAt.toISOString(),
        singleEvents: "true",
        orderBy: "startTime",
        maxResults: "2500",
      });
      const response = await googleFetch(
        c.userId,
        `/calendar/v3/calendars/primary/events?${params}`,
      );
      if (response.ok) {
        const payload = await response.json();
        googleEvents = (payload.items ?? []).flatMap((event: any) => {
          const start = event.start?.dateTime;
          const end = event.end?.dateTime;
          if (!start || !end) return [];
          return [
            {
              id: `google:${event.id}`,
              title: event.summary || "Compromisso no Google Agenda",
              startsAt: start,
              endsAt: end,
              source: "google",
              kind: "google",
              joinUrl: event.hangoutLink ?? null,
            },
          ];
        });
      }
    }
    const { data: meetings, error } = await c.db
      .from("meetings")
      .select(
        "id, title, kind, scheduled_at, ends_at, duration_minutes, join_url, journey_step_key, google_event_id",
      )
      .is("deleted_at", null)
      .lt("scheduled_at", endsAt.toISOString())
      .order("scheduled_at");
    if (error) throw new Error(error.message);
    // Encontro criado pela RISE também existe no Google Agenda de quem marcou. Sem este filtro,
    // a agenda da equipe mostrava o mesmo encontro duas vezes ("RISE NOW · Aula 1" e "Aula 1").
    const riseGoogleIds = new Set(
      (meetings ?? []).map((meeting: any) => meeting.google_event_id).filter(Boolean),
    );
    googleEvents = googleEvents.filter(
      (event: any) => !riseGoogleIds.has(String(event.id).replace(/^google:/, "")),
    );
    const riseEvents = (meetings ?? [])
      .map((meeting: any) => ({
        id: `rise:${meeting.id}`,
        title: meeting.title,
        startsAt: meeting.scheduled_at,
        endsAt:
          meeting.ends_at ??
          new Date(
            Date.parse(meeting.scheduled_at) + Number(meeting.duration_minutes ?? 60) * 60000,
          ).toISOString(),
        source: "rise",
        kind: meeting.kind === "individual" ? "individual" : "collective",
        joinUrl: meeting.join_url,
      }))
      .filter((event: any) => Date.parse(event.endsAt) > startsAt.getTime());
    const staff = await isStaff(c);
    let plannedSteps: any[] = [];
    if (staff) {
      const result = await c.db
        .from("journey_steps")
        .select(
          "stable_key,title,scheduled_at,duration_minutes,format,journey_versions!inner(status)",
        )
        .eq("journey_versions.status", "draft")
        .is("archived_at", null)
        .not("scheduled_at", "is", null);
      if (result.error) throw new Error(result.error.message);
      plannedSteps = (result.data ?? []).map((s: any) => ({
        stepKey: s.stable_key,
        title: s.title,
        scheduledAt: s.scheduled_at,
        durationMinutes: s.duration_minutes,
        format: s.format,
      }));
    } else plannedSteps = (await loadLibrary(c, false))?.items ?? [];
    const linkedKeys = new Set(
      (meetings ?? []).map((m: any) => m.journey_step_key).filter(Boolean),
    );
    const googleIds = new Set((meetings ?? []).map((m: any) => m.google_event_id).filter(Boolean));
    googleEvents = googleEvents.filter((e) => !googleIds.has(e.id.replace("google:", "")));
    const planned = plannedSteps
      .filter(
        (s) =>
          s.scheduledAt &&
          !linkedKeys.has(s.stepKey) &&
          Date.parse(s.scheduledAt) < endsAt.getTime() &&
          Date.parse(s.scheduledAt) >= startsAt.getTime(),
      )
      .map((s) => ({
        id: "journey:" + s.stepKey,
        title: s.title + " · etapa prevista",
        startsAt: s.scheduledAt,
        endsAt: new Date(
          Date.parse(s.scheduledAt) + (s.durationMinutes ?? 60) * 60000,
        ).toISOString(),
        source: "journey",
        kind: s.format === "individual_1_1" ? "individual" : "collective",
        joinUrl: null,
      }));
    return {
      events: [...googleEvents, ...riseEvents, ...planned].sort(
        (a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt),
      ),
      googleConnected,
      reconnectRequired: !!tokens && !googleConnected,
    };
  }

  if (action === "listBookingOfferings") {
    const staff = await isStaff(c);
    const enrollment = staff ? null : await activeEnrollment(c);
    const { data, error } = await c.admin
      .from("booking_offerings")
      .select(
        "id, mentor_id, title, description, duration_minutes, buffer_minutes, booking_notice_hours, cancellation_notice_hours, journey_step_key, status, audience, mentor:profiles!booking_offerings_mentor_id_fkey(full_name, display_name), cohorts:booking_offering_cohorts(cohort_id), rules:booking_availability_rules(id, weekday, start_time, end_time, valid_from, valid_until, active)",
      )
      .is("deleted_at", null)
      .neq("status", "archived")
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    const offerings = (data ?? [])
      .filter((item: any) => staff || isEligibleForOffering(item, enrollment))
      .map((item: any) => ({
        id: item.id,
        title: item.title,
        description: item.description,
        mentorId: item.mentor_id,
        mentorName: item.mentor?.display_name || item.mentor?.full_name || "Mentora RISE",
        durationMinutes: item.duration_minutes,
        bufferMinutes: item.buffer_minutes,
        bookingNoticeHours: item.booking_notice_hours,
        cancellationNoticeHours: item.cancellation_notice_hours,
        journeyStepKey: item.journey_step_key,
        status: item.status,
        cohortIds: (item.cohorts ?? []).map((row: any) => row.cohort_id),
        rules: (item.rules ?? [])
          .filter((rule: any) => rule.active !== false)
          .map((rule: any) => ({
            id: rule.id,
            weekday: rule.weekday,
            startTime: rule.start_time,
            endTime: rule.end_time,
            validFrom: rule.valid_from,
            validUntil: rule.valid_until,
          })),
      }));
    return { offerings, staff };
  }

  if (action === "listBookableMentees") {
    await requireStaff(c);
    const { data, error } = await c.admin
      .from("enrollments")
      .select(
        "id, cohort_id, mentee:profiles!enrollments_mentee_id_fkey(full_name, display_name, email)",
      )
      .eq("status", "ativa");
    if (error) throw new Error(error.message);
    return {
      mentees: (data ?? [])
        .map((row: any) => ({
          enrollmentId: row.id,
          cohortId: row.cohort_id,
          name:
            row.mentee?.display_name || row.mentee?.full_name || row.mentee?.email || "Mentorada",
        }))
        .sort((a: any, b: any) => a.name.localeCompare(b.name, "pt-BR")),
    };
  }

  if (action === "diagnoseBookingAvailability") {
    // Party 22/12: prova por que uma disponibilidade não gera horários. Só equipe; nenhum token sai.
    await requireStaff(c);
    const offering = await offeringById(c, d.offeringId);
    if (!offering) throw new Error("Disponibilidade não encontrada.");
    const startsAt = new Date(d.startsAt).toISOString();
    const endsAt = new Date(d.endsAt).toISOString();
    const [{ data: reservations }, { data: exceptions }, mentorGoogle] = await Promise.all([
      c.admin
        .from("booking_reservations")
        .select("starts_at, ends_at")
        .in("status", ["pending", "confirmed"])
        .eq("mentor_id", offering.mentor_id)
        .lt("starts_at", endsAt)
        .gt("ends_at", startsAt),
      c.admin
        .from("booking_availability_exceptions")
        .select("starts_at, ends_at, is_available")
        .eq("offering_id", offering.id)
        .lt("starts_at", endsAt)
        .gt("ends_at", startsAt),
      googleBusy(offering.mentor_id, startsAt, endsAt),
    ]);
    const res = (reservations ?? []).map((r: any) => ({
      startsAt: r.starts_at,
      endsAt: r.ends_at,
    }));
    const exc = (exceptions ?? [])
      .filter((r: any) => !r.is_available)
      .map((r: any) => ({ startsAt: r.starts_at, endsAt: r.ends_at }));
    const count = (busy: any[]) => computeBookingSlots(offering, startsAt, endsAt, busy).length;
    let account: string | null = null;
    let events: any[] = [];
    try {
      const who = await googleFetch(offering.mentor_id, "/oauth2/v2/userinfo");
      if (who.ok) account = (await who.json())?.email ?? null;
      const params = new URLSearchParams({
        timeMin: startsAt,
        timeMax: endsAt,
        singleEvents: "true",
        orderBy: "startTime",
        maxResults: "100",
      });
      const list = await googleFetch(
        offering.mentor_id,
        `/calendar/v3/calendars/primary/events?${params}`,
      );
      if (list.ok)
        events = ((await list.json())?.items ?? [])
          .filter((e: any) => e.transparency !== "transparent" && e.status !== "cancelled")
          .map((e: any) => ({
            resumo: String(e.summary ?? "(sem título)").slice(0, 60),
            tipo: e.eventType ?? "default",
            inicio: e.start?.dateTime ?? e.start?.date,
            fim: e.end?.dateTime ?? e.end?.date,
            diaInteiro: !e.start?.dateTime,
            organizador: e.organizer?.email ?? null,
            resposta: (e.attendees ?? []).find((a: any) => a.self)?.responseStatus ?? null,
          }));
    } catch (error) {
      console.warn("[diagnóstico agenda] Google", error);
    }
    return {
      contaGoogle: account,
      googleConectado: mentorGoogle.connected,
      horarios: {
        semBloqueio: count([]),
        comReservas: count(res),
        comExcecoes: count(exc),
        comGoogle: count(mentorGoogle.busy),
        comTudo: count([...res, ...exc, ...mentorGoogle.busy]),
      },
      blocosGoogle: mentorGoogle.busy,
      eventosQueOcupam: events,
    };
  }

  if (action === "getAvailableBookingSlots") {
    const enrollment = await bookingEnrollment(c, d);
    const offering = await offeringById(c, d.offeringId);
    const result = await availableBookingSlots(c, offering, enrollment, d.startsAt, d.endsAt);
    // Equipe vê qual conta Google da mentora está bloqueando, para conferir se é a certa.
    let mentorGoogleAccount: string | null = null;
    if (result.emptyReason === "google_ocupado" && (await isStaff(c))) {
      try {
        const who = await googleFetch(offering.mentor_id, "/oauth2/v2/userinfo");
        if (who.ok) mentorGoogleAccount = (await who.json())?.email ?? null;
      } catch {
        mentorGoogleAccount = null;
      }
    }
    return { ...result, mentorGoogleAccount };
  }

  if (action === "listMyBookings") {
    const enrollment = await activeEnrollment(c);
    if (!enrollment) return { bookings: [] };
    const { data, error } = await c.admin
      .from("booking_reservations")
      .select(
        "id, starts_at, ends_at, offering:booking_offerings(title, cancellation_notice_hours, mentor:profiles!booking_offerings_mentor_id_fkey(full_name, display_name))",
      )
      .eq("enrollment_id", enrollment.id)
      .eq("status", "confirmed")
      .gte("ends_at", new Date().toISOString())
      .order("starts_at");
    if (error) throw new Error(error.message);
    return {
      bookings: (data ?? []).map((item: any) => ({
        id: item.id,
        title: item.offering?.title ?? "Encontro individual 1:1",
        mentorName:
          item.offering?.mentor?.display_name || item.offering?.mentor?.full_name || "Mentora RISE",
        startsAt: item.starts_at,
        endsAt: item.ends_at,
        cancellationNoticeHours: item.offering?.cancellation_notice_hours ?? 24,
      })),
    };
  }

  if (action === "bookOneToOne") {
    const enrollment = await bookingEnrollment(c, d);
    const offering = await offeringById(c, d.offeringId);
    const availability = await availableBookingSlots(c, offering, enrollment, d.startsAt, d.endsAt);
    // O Google de quem participa é opcional: quando conectado, os horários em conflito já
    // saem da lista; sem ele, a reserva segue e o convite chega pelo e-mail.
    const slot = availability.slots.find(
      (item) => item.startsAt === new Date(d.startsAt).toISOString(),
    );
    if (!slot) throw new Error("Esse horário não está mais disponível. Escolha outro.");
    const { data: reservation, error: reserveError } = await c.admin
      .from("booking_reservations")
      .insert({
        offering_id: offering.id,
        mentor_id: offering.mentor_id,
        enrollment_id: enrollment.id,
        starts_at: slot.startsAt,
        ends_at: slot.endsAt,
        status: "pending",
        booked_by: c.userId,
      })
      .select("id")
      .single();
    if (reserveError) throw new Error("Esse horário acabou de ser reservado. Escolha outro.");
    // ID determinístico permite cancelar também se a resposta do Google se perder.
    let googleEventId: string | null = reservation.id.replaceAll("-", "");
    try {
      const mentee = enrollment.mentee;
      const response = await googleFetch(
        offering.mentor_id,
        "/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: googleEventId,
            summary: `RISE NOW · ${offering.title}`,
            description: offering.description ?? "Encontro individual da mentoria RISE NOW.",
            start: { dateTime: slot.startsAt, timeZone: offering.timezone },
            end: { dateTime: slot.endsAt, timeZone: offering.timezone },
            attendees: [{ email: mentee?.email }].filter((item) => item.email),
            conferenceData: {
              createRequest: {
                requestId: reservation.id,
                conferenceSolutionKey: { type: "hangoutsMeet" },
              },
            },
          }),
        },
      );
      if (!response.ok)
        throw new Error("O Google não conseguiu criar o encontro. Tente novamente.");
      const event = await response.json();
      googleEventId = event.id;
      const { data: meetingId, error: confirmError } = await c.admin.rpc("confirm_booking", {
        p_reservation_id: reservation.id,
        p_google_event_id: googleEventId,
        p_join_url: event.hangoutLink ?? null,
      });
      if (confirmError) throw new Error(confirmError.message);
      if (d.enrollmentId)
        await audit(c, "one_to_one_booked_for_mentee", reservation.id, {
          enrollmentId: enrollment.id,
          offeringId: offering.id,
          startsAt: slot.startsAt,
        });
      return { ok: true, meetingId };
    } catch (error) {
      const compensation = await c.admin.rpc("cancel_booking_atomic", {
        p_reservation_id: reservation.id,
        p_actor_id: c.userId,
        p_google_event_id: googleEventId,
        p_google_user_id: offering.mentor_id,
      });
      if (compensation.error)
        console.error("booking_compensation_failed", reservation.id, compensation.error.message);
      // A fila mantém novas tentativas se o Google estiver fora do ar.
      await reconcileGoogleCancellations(c.admin);

      throw error;
    }
  }

  if (action === "cancelOneToOne") {
    const staff = await isStaff(c);
    const { data: reservation, error } = await c.admin
      .from("booking_reservations")
      .select(
        "id, starts_at, status, enrollment_id, meeting_id, offering:booking_offerings(cancellation_notice_hours), enrollment:enrollments(mentee_id), meeting:meetings(google_event_id, created_by)",
      )
      .eq("id", d.id)
      .maybeSingle();
    if (error || !reservation) throw new Error("Reserva não encontrada.");
    if (!staff && reservation.enrollment?.mentee_id !== c.userId) throw new Error("Acesso negado.");
    if (reservation.status === "cancelled") {
      await reconcileGoogleCancellations(c.admin);
      return { ok: true, googleWarning: false };
    }
    if (
      !staff &&
      Date.parse(reservation.starts_at) - Date.now() <
        Number(reservation.offering?.cancellation_notice_hours ?? 24) * 3600000
    )
      throw new Error("O prazo para cancelamento online encerrou. Fale com a equipe RISE.");
    const { error: cancelError } = await c.admin.rpc("cancel_booking_atomic", {
      p_reservation_id: reservation.id,
      p_actor_id: c.userId,
      p_google_event_id: reservation.meeting?.google_event_id ?? null,
      p_google_user_id: reservation.meeting?.created_by ?? null,
    });
    if (cancelError) throw new Error(cancelError.message);
    const googleWarning = !(await reconcileGoogleCancellations(c.admin));
    return { ok: true, googleWarning };
  }

  await requireStaff(c);

  if (action === "createBookingOffering") {
    if (!d.title || !d.mentorId || !Array.isArray(d.rules) || !d.rules.length)
      throw new Error("Informe nome, mentora e pelo menos um horário semanal.");
    const cohortIds = [...new Set((d.cohortIds ?? []).filter(Boolean))];
    const audience = cohortIds.length ? "cohorts" : "all";
    const { data: mentorRole } = await c.admin
      .from("user_roles")
      .select("user_id")
      .eq("user_id", d.mentorId)
      .in("role", ["admin", "mentor"])
      .maybeSingle();
    if (!mentorRole)
      throw new Error("A mentora responsável não possui acesso ativo à equipe RISE.");
    const mentorTokens = await googleTokens(d.mentorId);
    if (!mentorTokens || !hasGoogleFreeBusyScope(mentorTokens))
      throw new Error(
        "A mentora responsável precisa conectar ou reconectar o Google Agenda primeiro.",
      );
    const { data: offering, error } = await c.admin
      .from("booking_offerings")
      .insert({
        mentor_id: d.mentorId,
        title: String(d.title).trim(),
        journey_step_key: d.journeyStepKey || null,
        description: String(d.description ?? "").trim() || null,
        duration_minutes: Number(d.durationMinutes ?? 60),
        buffer_minutes: Number(d.bufferMinutes ?? 15),
        booking_notice_hours: Number(d.bookingNoticeHours ?? 24),
        cancellation_notice_hours: Number(d.cancellationNoticeHours ?? 24),
        audience,
        created_by: c.userId,
      })
      .select("id")
      .is("deleted_at", null)
      .single();
    if (error) throw new Error(error.message);
    try {
      if (cohortIds.length) {
        const { error: cohortError } = await c.admin
          .from("booking_offering_cohorts")
          .insert(cohortIds.map((cohort_id: string) => ({ offering_id: offering.id, cohort_id })));
        if (cohortError) throw new Error(cohortError.message);
      }
      const { error: rulesError } = await c.admin.from("booking_availability_rules").insert(
        d.rules.map((rule: any) => ({
          offering_id: offering.id,
          weekday: Number(rule.weekday),
          start_time: rule.startTime,
          end_time: rule.endTime,
          valid_from: rule.validFrom,
          valid_until: rule.validUntil || null,
          slot_interval_minutes: Number(d.durationMinutes ?? 60) + Number(d.bufferMinutes ?? 15),
        })),
      );
      if (rulesError) throw new Error(rulesError.message);
    } catch (error) {
      await c.admin.from("booking_offerings").delete().eq("id", offering.id);
      throw error;
    }
    return { ok: true, id: offering.id };
  }

  if (action === "updateBookingOffering") {
    if (!d.id || !["active", "paused", "archived"].includes(d.status))
      throw new Error("Estado inválido.");
    if (d.status === "archived")
      return trashResource(c, { type: "offering", id: d.id, proof: d.proof });
    const { error } = await c.admin
      .from("booking_offerings")
      .update({ status: d.status })
      .is("deleted_at", null)
      .eq("id", d.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  }

  if (action === "saveBookingAvailability") {
    // Editar uma disponibilidade inteira (como no Clube): dados, turmas e horários semanais.
    const offering = await offeringById(c, d.id);
    if (!offering) throw new Error("Disponibilidade não encontrada.");
    const title = String(d.title ?? "").trim();
    if (title.length < 3 || title.length > 120)
      throw new Error("Informe um nome de 3 a 120 letras.");
    const duration = Number(d.durationMinutes);
    const buffer = Number(d.bufferMinutes);
    const notice = Number(d.bookingNoticeHours);
    const cancel = Number(d.cancellationNoticeHours);
    if (!(duration >= 15 && duration <= 240)) throw new Error("Duração entre 15 e 240 minutos.");
    if (!(buffer >= 0 && buffer <= 120)) throw new Error("Intervalo entre 0 e 120 minutos.");
    if (!(notice >= 0 && notice <= 720) || !(cancel >= 0 && cancel <= 720))
      throw new Error("Antecedência entre 0 e 720 horas.");
    if (!Array.isArray(d.rules) || !d.rules.length)
      throw new Error("Informe pelo menos um horário semanal.");
    const isDate = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
    const isTime = (v: unknown) => typeof v === "string" && /^\d{2}:\d{2}(:\d{2})?$/.test(v);
    const rules = d.rules.map((rule: any) => {
      const weekday = Number(rule.weekday);
      if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6)
        throw new Error("Dia da semana inválido.");
      if (!isTime(rule.startTime) || !isTime(rule.endTime) || rule.endTime <= rule.startTime)
        throw new Error("O horário final precisa ser depois do inicial.");
      if (!isDate(rule.validFrom)) throw new Error("Informe a data de início.");
      if (rule.validUntil && (!isDate(rule.validUntil) || rule.validUntil < rule.validFrom))
        throw new Error("A validade precisa terminar depois do início.");
      return {
        offering_id: offering.id,
        weekday,
        start_time: rule.startTime,
        end_time: rule.endTime,
        valid_from: rule.validFrom,
        valid_until: rule.validUntil || null,
        slot_interval_minutes: Math.min(240, duration + buffer),
      };
    });
    const cohortIds = [...new Set((d.cohortIds ?? []).filter(Boolean))] as string[];
    const { error: updateError } = await c.admin
      .from("booking_offerings")
      .update({
        title,
        description: String(d.description ?? "").trim() || null,
        journey_step_key: d.journeyStepKey || null,
        duration_minutes: duration,
        buffer_minutes: buffer,
        booking_notice_hours: notice,
        cancellation_notice_hours: cancel,
        audience: cohortIds.length ? "cohorts" : "all",
        updated_at: new Date().toISOString(),
      })
      .is("deleted_at", null)
      .eq("id", offering.id);
    if (updateError) throw new Error(updateError.message);
    const { error: cohortDeleteError } = await c.admin
      .from("booking_offering_cohorts")
      .delete()
      .eq("offering_id", offering.id);
    if (cohortDeleteError) throw new Error(cohortDeleteError.message);
    if (cohortIds.length) {
      const { error: cohortError } = await c.admin
        .from("booking_offering_cohorts")
        .insert(cohortIds.map((cohort_id) => ({ offering_id: offering.id, cohort_id })));
      if (cohortError) throw new Error(cohortError.message);
    }
    // Troca os horários; se a gravação falhar, devolve os horários antigos.
    const previous = (offering.rules ?? []).map((rule: any) => ({
      offering_id: offering.id,
      weekday: rule.weekday,
      start_time: rule.start_time,
      end_time: rule.end_time,
      valid_from: rule.valid_from,
      valid_until: rule.valid_until,
      slot_interval_minutes: rule.slot_interval_minutes,
      active: rule.active,
    }));
    const { error: deleteError } = await c.admin
      .from("booking_availability_rules")
      .delete()
      .eq("offering_id", offering.id);
    if (deleteError) throw new Error(deleteError.message);
    const { error: rulesError } = await c.admin.from("booking_availability_rules").insert(rules);
    if (rulesError) {
      if (previous.length) await c.admin.from("booking_availability_rules").insert(previous);
      throw new Error(rulesError.message);
    }
    await audit(c, "booking_offering_updated", offering.id, {
      title,
      durationMinutes: duration,
      bufferMinutes: buffer,
      bookingNoticeHours: notice,
      cancellationNoticeHours: cancel,
      cohortIds,
      rules: d.rules,
    });
    return { ok: true };
  }

  if (action === "extendBookingValidity") {
    const until = String(d.validUntil ?? "");
    if (!d.id || !/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new Error("Escolha a nova data.");
    if (until < new Date().toISOString().slice(0, 10))
      throw new Error("A nova validade precisa ser hoje ou depois.");
    const { data, error } = await c.admin
      .from("booking_availability_rules")
      .update({ valid_until: until })
      .eq("offering_id", d.id)
      .lte("valid_from", until)
      .select("id");
    if (error) throw new Error(error.message);
    await audit(c, "booking_validity_extended", d.id, {
      validUntil: until,
      rules: data?.length ?? 0,
    });
    return { ok: true, updated: data?.length ?? 0 };
  }

  if (action === "listBookingBlocks") {
    if (!d.offeringId) throw new Error("Disponibilidade não informada.");
    const { data, error } = await c.admin
      .from("booking_availability_exceptions")
      .select("id, starts_at, ends_at, reason")
      .eq("offering_id", d.offeringId)
      .eq("is_available", false)
      .gt("ends_at", new Date().toISOString())
      .order("starts_at");
    if (error) throw new Error(error.message);
    return {
      blocks: (data ?? []).map((row: any) => ({
        id: row.id,
        startsAt: row.starts_at,
        endsAt: row.ends_at,
        reason: row.reason,
      })),
    };
  }

  if (action === "addBookingBlock") {
    const startsAt = new Date(d.startsAt);
    const endsAt = new Date(d.endsAt);
    if (
      !d.offeringId ||
      !Number.isFinite(+startsAt) ||
      !Number.isFinite(+endsAt) ||
      endsAt <= startsAt
    )
      throw new Error("Informe o período do bloqueio.");
    const reason =
      String(d.reason ?? "")
        .trim()
        .slice(0, 200) || null;
    const { data, error } = await c.admin
      .from("booking_availability_exceptions")
      .insert({
        offering_id: d.offeringId,
        starts_at: startsAt.toISOString(),
        ends_at: endsAt.toISOString(),
        is_available: false,
        reason,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    await audit(c, "booking_block_added", d.offeringId, {
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      reason,
    });
    return { ok: true, id: data.id };
  }

  if (action === "removeBookingBlock") {
    if (!d.id) throw new Error("Bloqueio não informado.");
    const { data, error } = await c.admin
      .from("booking_availability_exceptions")
      .delete()
      .eq("id", d.id)
      .eq("is_available", false)
      .select("offering_id, starts_at, ends_at, reason")
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (data) await audit(c, "booking_block_removed", data.offering_id, data);
    return { ok: true };
  }

  if (action === "createMeeting" || action === "updateMeeting") {
    for (const value of [d.joinUrl, d.recordingUrl]) {
      if (!value) continue;
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        throw new Error("Informe um link válido.");
      }
      if (parsed.protocol !== "https:" || parsed.username || parsed.password)
        throw new Error("Use um link https:// válido.");
    }
  }
  if (action === "updateMeeting") {
    const { data: meeting, error: readError } = await c.db
      .from("meetings")
      .select("id,scheduled_at,ends_at,duration_minutes,google_event_id,created_by,mentor_id")
      .is("deleted_at", null)
      .eq("id", d.id)
      .maybeSingle();
    const adminRole = await c.db.rpc("has_role", { _user_id: c.userId, _role: "admin" });
    if (
      readError ||
      !meeting ||
      (!adminRole.data && meeting.created_by !== c.userId && meeting.mentor_id !== c.userId)
    )
      throw new Error("Você não pode editar este encontro.");
    const patch: any = { recording_url: d.recordingUrl ?? null, join_url: d.joinUrl ?? null };
    if ("journeyStepKey" in d) patch.journey_step_key = d.journeyStepKey || null;
    if (patch.journey_step_key) {
      const check = await c.db
        .from("journey_steps")
        .select("stable_key")
        .eq("stable_key", patch.journey_step_key)
        .is("archived_at", null)
        .limit(1);
      if (check.error || !check.data?.length) throw new Error("Etapa inválida.");
    }
    if (d.startsAt || d.endsAt) {
      const start = Date.parse(d.startsAt),
        end = Date.parse(d.endsAt);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
        throw new Error("Confira a data e os horários.");
      if (
        d.expectedScheduledAt &&
        Date.parse(d.expectedScheduledAt) !== Date.parse(meeting.scheduled_at)
      )
        throw new Error("Este encontro foi alterado. Atualize a página antes de salvar.");
      patch.scheduled_at = new Date(start).toISOString();
      patch.ends_at = new Date(end).toISOString();
      patch.duration_minutes = Math.round((end - start) / 60000);
      if (
        meeting.google_event_id &&
        meeting.created_by &&
        (patch.scheduled_at !== meeting.scheduled_at || patch.ends_at !== meeting.ends_at)
      ) {
        const response = await googleFetch(
          meeting.created_by,
          "/calendar/v3/calendars/primary/events/" +
            encodeURIComponent(meeting.google_event_id) +
            "?sendUpdates=all",
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              start: { dateTime: patch.scheduled_at, timeZone: "America/Sao_Paulo" },
              end: { dateTime: patch.ends_at, timeZone: "America/Sao_Paulo" },
            }),
          },
        );
        if (!response.ok)
          throw new Error(
            "Não foi possível atualizar o Google Agenda. Reconecte a conta que criou o encontro e tente novamente.",
          );
      }
    }
    const { data: saved, error } = await c.db
      .from("meetings")
      .update(patch)
      .is("deleted_at", null)
      .eq("id", d.id)
      .select("id")
      .is("deleted_at", null)
      .maybeSingle();
    if (error || !saved)
      throw new Error(
        "Não foi possível atualizar o encontro. Confira também a data no Google Agenda.",
      );
    return { ok: true };
  }
  if (action === "cancelMeeting") {
    return trashResource(c, { type: "meeting", id: d.id, proof: d.proof });
  }
  if (action !== "createMeeting") throw new Error("Ação Google inválida.");
  if (
    !String(d.title ?? "").trim() ||
    !Number.isFinite(Date.parse(d.startsAt)) ||
    !Number.isFinite(Date.parse(d.endsAt)) ||
    Date.parse(d.endsAt) <= Date.parse(d.startsAt)
  )
    throw new Error("Preencha título, data e horários válidos.");
  if (d.journeyStepKey) {
    const check = await c.db
      .from("journey_steps")
      .select("stable_key")
      .eq("stable_key", d.journeyStepKey)
      .is("archived_at", null)
      .limit(1);
    if (check.error || !check.data?.length) throw new Error("Etapa da jornada inválida.");
  }
  let query = c.admin
    .from("enrollments")
    .select("id, mentee:profiles!enrollments_mentee_id_fkey(email)")
    .eq("status", "ativa");
  const cohortIds = [...new Set((d.cohortIds ?? (d.cohortId ? [d.cohortId] : [])).filter(Boolean))];
  if (d.audience === "cohort") query = query.eq("cohort_id", d.cohortId);
  if (d.audience === "cohorts")
    query = query.in(
      "cohort_id",
      cohortIds.length ? cohortIds : ["00000000-0000-0000-0000-000000000000"],
    );
  if (d.audience === "selected")
    query = query.in(
      "id",
      d.enrollmentIds?.length ? d.enrollmentIds : ["00000000-0000-0000-0000-000000000000"],
    );
  const { data: invitees } = await query;
  const invitedEnrollmentIds = (invitees ?? []).map((item: any) => item.id);
  const emails = (invitees ?? []).map((x: any) => x.mentee?.email).filter(Boolean);
  let mentorName = null;
  if (d.mentorId) {
    const { data: p } = await c.admin
      .from("profiles")
      .select("full_name, email")
      .eq("id", d.mentorId)
      .maybeSingle();
    mentorName = p?.full_name ?? null;
    if (p?.email) emails.push(p.email);
  }
  let joinUrl = d.joinUrl ?? null;
  let googleEventId = null;
  if (d.createMeet) {
    const res = await googleFetch(
      c.userId,
      "/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          summary: `RISE NOW · ${d.title}`,
          description: d.description ?? "",
          start: { dateTime: d.startsAt, timeZone: "America/Sao_Paulo" },
          end: { dateTime: d.endsAt, timeZone: "America/Sao_Paulo" },
          attendees: [...new Set(emails)].map((email) => ({ email })),
          conferenceData: {
            createRequest: {
              requestId: crypto.randomUUID(),
              conferenceSolutionKey: { type: "hangoutsMeet" },
            },
          },
        }),
      },
    );
    if (res.status === 401)
      return {
        ok: false,
        error: "Sua conexão com o Google precisa ser renovada. Clique em Reconectar.",
      };
    if (!res.ok)
      return { ok: false, error: `O Google recusou a criação do evento (${res.status}).` };
    const event = await res.json();
    googleEventId = event.id;
    joinUrl = event.hangoutLink ?? joinUrl;
  }
  const minutes = Math.max(15, Math.round((Date.parse(d.endsAt) - Date.parse(d.startsAt)) / 60000));
  const { data: meeting, error } = await c.db
    .from("meetings")
    .insert({
      title: d.title,
      journey_step_key: d.journeyStepKey || null,
      description: d.description || null,
      kind: d.kind,
      scheduled_at: d.startsAt,
      ends_at: d.endsAt,
      duration_minutes: minutes,
      join_url: joinUrl,
      audience: d.audience === "cohorts" ? "selected" : d.audience,
      cohort_id: d.audience === "cohort" ? d.cohortId : null,
      mentor_id: d.mentorId,
      mentor_name: mentorName,
      phase_id: d.phaseId,
      lesson_id: d.lessonId,
      google_event_id: googleEventId,
      created_by: c.userId,
    })
    .select("id")
    .is("deleted_at", null)
    .single();
  if (error) {
    if (googleEventId)
      await googleFetch(
        c.userId,
        `/calendar/v3/calendars/primary/events/${encodeURIComponent(googleEventId)}?sendUpdates=all`,
        { method: "DELETE" },
      ).catch(() => null);
    throw new Error(error.message);
  }
  const selectedEnrollmentIds =
    d.audience === "cohorts"
      ? invitedEnrollmentIds
      : d.audience === "selected"
        ? (d.enrollmentIds ?? [])
        : [];
  if (selectedEnrollmentIds.length) {
    const { error: ae } = await c.db.from("meeting_attendees").insert(
      selectedEnrollmentIds.map((enrollment_id: string) => ({
        meeting_id: meeting.id,
        enrollment_id,
      })),
    );
    if (ae) {
      await c.admin.from("meetings").delete().eq("id", meeting.id);
      if (googleEventId)
        await googleFetch(
          c.userId,
          `/calendar/v3/calendars/primary/events/${encodeURIComponent(googleEventId)}?sendUpdates=all`,
          { method: "DELETE" },
        ).catch(() => null);
      throw new Error(ae.message);
    }
  }
  return { ok: true, joinUrl };
}

function automationShape(row: any) {
  return {
    id: row.id,
    name: row.name,
    trigger: row.trigger,
    audience: row.audience,
    offsetMinutes: row.offset_minutes,
    weekday: row.weekday,
    sendTime: row.send_time,
    template: row.template,
    enabled: row.enabled,
    lastRunAt: row.last_run_at,
    isDefault: !!row.default_key,
  };
}

async function automationAction(c: Context, action: string, d: any) {
  await requireStaff(c);
  if (action === "listWhatsAppAutomations") {
    // Inclui os itens na lixeira nesta contagem para não recriar automações excluídas.
    const { count, error: countError } = await c.admin
      .from("whatsapp_automations")
      .select("id", { count: "exact", head: true });
    if (countError)
      return {
        available: false,
        automations: [],
        error: "Falta aplicar a atualização do banco 0045_whatsapp_automations.",
      };
    if (!count) {
      await c.admin.from("whatsapp_automations").upsert(
        DEFAULT_AUTOMATIONS.map((item) => ({
          default_key: item.key,
          name: item.name,
          trigger: item.trigger,
          audience: item.audience,
          offset_minutes: item.offsetMinutes,
          weekday: item.weekday,
          send_time: item.sendTime,
          template: item.template,
          enabled: false,
          created_by: c.userId,
        })),
        { onConflict: "default_key", ignoreDuplicates: true },
      );
    }
    const [{ data, error }, settings] = await Promise.all([
      c.admin.from("whatsapp_automations").select("*").is("deleted_at", null).order("created_at"),
      whatsappSettings(c.admin),
    ]);
    if (error) throw new Error(error.message);
    return {
      available: true,
      automations: (data ?? []).map(automationShape),
      group: settings?.group_chat_id
        ? { id: settings.group_chat_id, name: settings.group_name ?? "Grupo da RISE" }
        : null,
    };
  }
  if (action === "saveWhatsAppAutomation") {
    let input;
    try {
      input = sanitizeAutomation(d);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Dados inválidos." };
    }
    const row = {
      name: input.name,
      trigger: input.trigger,
      audience: input.audience,
      offset_minutes: input.offsetMinutes,
      weekday: input.weekday,
      send_time: input.sendTime,
      template: input.template,
      updated_at: new Date().toISOString(),
    };
    if (d.id) {
      const { error } = await c.admin
        .from("whatsapp_automations")
        .update(row)
        .is("deleted_at", null)
        .eq("id", d.id);
      if (error) throw new Error(error.message);
      await audit(c, "whatsapp_automation_updated", String(d.id));
      return { ok: true, id: d.id };
    }
    const { data, error } = await c.admin
      .from("whatsapp_automations")
      .insert({ ...row, enabled: false, created_by: c.userId })
      .select("id")
      .is("deleted_at", null)
      .single();
    if (error) throw new Error(error.message);
    await audit(c, "whatsapp_automation_created", data.id, { trigger: input.trigger });
    return { ok: true, id: data.id };
  }
  if (action === "toggleWhatsAppAutomation") {
    const enabled = d.enabled === true;
    if (enabled && !gatewayConfigured())
      return { ok: false, error: "Configure o WhatsApp no servidor antes de ligar automações." };
    const { data: current } = await c.admin
      .from("whatsapp_automations")
      .select("audience, trigger")
      .is("deleted_at", null)
      .eq("id", d.id)
      .maybeSingle();
    if (!current) return { ok: false, error: "Automação não encontrada." };
    const retired = automationRetiredReason(current.trigger, current.audience);
    if (enabled && retired) return { ok: false, error: retired };
    if (enabled && current.audience === "group") {
      const settings = await whatsappSettings(c.admin);
      if (!settings?.group_chat_id)
        return { ok: false, error: "Escolha primeiro o grupo da RISE no topo da página." };
    }
    const now = new Date().toISOString();
    const { error } = await c.admin
      .from("whatsapp_automations")
      .update({ enabled, enabled_at: enabled ? now : null, last_run_at: null, updated_at: now })
      .is("deleted_at", null)
      .eq("id", d.id);
    if (error) throw new Error(error.message);
    await audit(
      c,
      enabled ? "whatsapp_automation_enabled" : "whatsapp_automation_disabled",
      String(d.id),
    );
    return { ok: true };
  }
  if (action === "deleteWhatsAppAutomation") {
    return trashResource(c, { type: "automation", id: d.id, proof: d.proof });
  }
  if (!gatewayConfigured())
    return { ok: false, error: "Gateway de WhatsApp ainda não configurado no servidor." };
  if (action === "listWhatsAppGroups") {
    return { ok: true, groups: await listGatewayGroups() };
  }
  if (action === "saveWhatsAppGroup") {
    const groups = await listGatewayGroups();
    const group = groups.find((item) => item.id === d.chatId);
    if (!group)
      return { ok: false, error: "Grupo não encontrado. Confira se o número está no grupo." };
    const { error } = await c.admin
      .from("whatsapp_settings")
      .update({ group_chat_id: group.id, group_name: group.name, updated_by: c.userId })
      .eq("id", "primary");
    if (error) throw new Error(error.message);
    await audit(c, "whatsapp_group_selected", group.id, { name: group.name });
    return { ok: true, group };
  }
  if (action === "testWhatsAppAutomation") {
    let input;
    try {
      input = sanitizeAutomation({ ...d, name: d.name || "Teste" });
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Dados inválidos." };
    }
    const target = toChatId(d.phone);
    if (!target) return { ok: false, error: "Telefone inválido. Use DDD + número." };
    if (!(await testPhoneAllowed(c, target.digits)))
      return {
        ok: false,
        error:
          "Testes só podem ir para o seu próprio celular ou para alguém com autorização de WhatsApp registrada.",
      };
    if ((await getGatewaySession()).status !== "ready")
      return { ok: false, error: "O número institucional não está conectado." };
    const sample = TRIGGER_DEFINITIONS[input.trigger].sample;
    const message = `🧪 *Teste de automação*\n\n${renderAutomation(input.trigger, input.template, sample)}`;
    await sendGatewayText(target.chatId, message);
    await audit(c, "whatsapp_automation_test_sent", target.digits, { trigger: input.trigger });
    return { ok: true };
  }
  throw new Error("Ação de automação inválida.");
}

/** Teste de WhatsApp: só para o próprio celular de quem testa ou para número com aceite. */
async function testPhoneAllowed(c: Context, digits: string) {
  const { data: me, error } = await c.admin
    .from("profiles")
    .select("phone")
    .eq("id", c.userId)
    .maybeSingle();
  if (error) throw new Error("Não foi possível conferir o seu telefone.");
  if (toChatId(me?.phone)?.digits === digits) return true;
  const { data: consent, error: consentError } = await c.admin
    .from("whatsapp_contact_permissions")
    .select("user_id")
    .eq("phone", digits)
    .eq("authorized", true)
    .limit(1)
    .maybeSingle();
  if (consentError) throw new Error("Não foi possível conferir a autorização do número.");
  return !!consent;
}

async function whatsappAction(c: Context, action: string, d: any) {
  await requireStaff(c);
  const configured = gatewayConfigured();
  if (action === "saveWhatsAppWindow") {
    let window;
    try {
      window = sanitizeSendWindow(d);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Janela inválida." };
    }
    const { error } = await c.admin
      .from("whatsapp_settings")
      .update({
        send_window_start: window.start,
        send_window_end: window.end,
        send_window_days: window.days,
        updated_by: c.userId,
      })
      .eq("id", "primary");
    if (error) throw new Error(error.message);
    await audit(c, "whatsapp_send_window_updated", "primary", window);
    return { ok: true, sendWindow: window };
  }
  if (action === "listWhatsAppContacts") {
    const [
      { data: profiles, error: profileError },
      { data: permissions, error: permissionError },
      { data: roles, error: roleError },
    ] = await Promise.all([
      c.admin
        .from("profiles")
        .select("id, display_name, full_name, email, phone")
        .order("full_name"),
      c.admin.from("whatsapp_contact_permissions").select("*"),
      c.admin.from("user_roles").select("user_id,role"),
    ]);
    if (profileError || permissionError || roleError)
      throw new Error("Não foi possível carregar os contatos e autorizações.");
    const byId = new Map((permissions ?? []).map((p: any) => [p.user_id, p]));
    return {
      contacts: (profiles ?? []).map((p: any) => {
        const consent = byId.get(p.id);
        const phone = toChatId(p.phone)?.digits ?? null;
        return {
          id: p.id,
          name: p.display_name || p.full_name,
          email: p.email,
          phone: p.phone ?? "",
          audience: (roles ?? []).some(
            (r: any) => r.user_id === p.id && ["admin", "mentor"].includes(r.role),
          )
            ? "mentora"
            : "participante",
          authorized: !!phone && consent?.authorized === true && consent.phone === phone,
          recordedAt: consent?.recorded_at ?? null,
          recordedBy:
            (profiles ?? []).find((actor: any) => actor.id === consent?.recorded_by)?.full_name ??
            null,
        };
      }),
    };
  }
  if (action === "saveWhatsAppContact") {
    const rawPhone = String(d.phone ?? "").trim();
    let phone = toChatId(rawPhone)?.digits ?? null;
    if (rawPhone && !phone) throw new Error("Telefone inválido. Informe DDD e número.");
    if (typeof d.authorized !== "boolean")
      throw new Error("Informe se a pessoa autorizou o envio.");
    if (!phone && d.authorized === false) {
      // Revogar com o campo vazio não pode apagar o telefone do perfil: mantém o atual.
      const { data: current } = await c.admin
        .from("profiles")
        .select("phone")
        .eq("id", String(d.userId ?? ""))
        .maybeSingle();
      phone = toChatId(String(current?.phone ?? ""))?.digits ?? null;
    }
    const { error } = await c.admin.rpc("record_whatsapp_permission", {
      p_user_id: String(d.userId ?? ""),
      p_phone: phone,
      p_authorized: d.authorized,
      p_actor_id: c.userId,
    });
    if (error) throw new Error(error.message);
    return { ok: true };
  }
  if (action === "saveWhatsAppSettings") {
    const on = (value: unknown) => configured && value === true;
    const hours = Math.round(Number(d.meetingReminderHours));
    const { error } = await c.admin
      .from("whatsapp_settings")
      .update({
        engine: configured ? WHATSAPP_ENGINE : "unconfigured",
        enabled_account_created: on(d.accountCreated),
        enabled_meeting_reminder: on(d.meetingReminder),
        enabled_meeting_reminder_mentor: on(d.meetingReminderMentor),
        enabled_stage_released: on(d.stageReleased),
        enabled_stage_completed_mentee: on(d.stageCompletedMentee),
        enabled_stage_completed_mentor: on(d.stageCompletedMentor),
        meeting_reminder_hours: Number.isFinite(hours) ? Math.max(1, Math.min(168, hours)) : 24,
        updated_by: c.userId,
      })
      .eq("id", "primary");
    if (error) throw new Error(error.message);
    await audit(c, "whatsapp_settings_updated", "primary");
    return { ok: true, providerConfigured: configured };
  }
  if (action === "saveWhatsAppTemplates") {
    let templates;
    try {
      templates = sanitizeTemplates(d.templates);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Texto inválido." };
    }
    const { error } = await c.admin
      .from("whatsapp_settings")
      .update({ message_templates: templates, updated_by: c.userId })
      .eq("id", "primary");
    if (error)
      return {
        ok: false,
        error: /message_templates/.test(error.message)
          ? "Falta aplicar a atualização do banco 0042_whatsapp_message_templates."
          : error.message,
      };
    await audit(c, "whatsapp_templates_updated", "primary", { keys: Object.keys(templates) });
    return { ok: true };
  }
  if (!configured && action !== "getWhatsAppAdminState")
    return { ok: false, error: "Gateway de WhatsApp ainda não configurado no servidor." };
  if (action === "startWhatsAppSession") {
    await startGatewaySession();
    return { ok: true };
  }
  if (action === "getWhatsAppQrCode") {
    const qrCode = await getGatewayQrCode();
    return qrCode
      ? { ok: true, qrCode }
      : { ok: false, error: "O QR Code ainda não está disponível. Tente em alguns segundos." };
  }
  if (action === "sendWhatsAppTest") {
    const target = toChatId(d.phone);
    const message = String(d.message ?? "").trim();
    if (!target) return { ok: false, error: "Telefone inválido. Use DDD + número." };
    if (!message || message.length > 2000)
      return { ok: false, error: "Escreva uma mensagem de até 2.000 caracteres." };
    if (!(await testPhoneAllowed(c, target.digits)))
      return {
        ok: false,
        error:
          "Testes só podem ir para o seu próprio celular ou para alguém com autorização de WhatsApp registrada.",
      };
    if ((await getGatewaySession()).status !== "ready")
      return { ok: false, error: "O número institucional não está conectado." };
    await sendGatewayText(target.chatId, message);
    await audit(c, "whatsapp_test_sent", target.digits);
    return { ok: true };
  }
  if (action === "getWhatsAppAdminState") {
    const [s, { data: history }] = await Promise.all([
      whatsappSettings(c.admin),
      c.admin
        .from("whatsapp_notifications")
        .select(
          "id, event_type, recipient_role, phone, status, error_message, sent_at, created_at, automation:whatsapp_automations(name)",
        )
        .order("created_at", { ascending: false })
        .limit(15),
    ]);
    let session = { status: "unconfigured", phone: null, name: null, lastError: null };
    let qrCode = null;
    if (configured) {
      try {
        session = await getGatewaySession();
        if (session.status === "qr_ready") qrCode = await getGatewayQrCode().catch(() => null);
      } catch (error) {
        session = {
          status: "unreachable",
          phone: null,
          name: null,
          lastError: error instanceof Error ? error.message : "Gateway indisponível.",
        };
      }
    }
    return {
      configured,
      session,
      qrCode,
      settings: {
        accountCreated: !!s?.enabled_account_created,
        meetingReminder: !!s?.enabled_meeting_reminder,
        meetingReminderMentor: !!s?.enabled_meeting_reminder_mentor,
        stageReleased: !!s?.enabled_stage_released,
        stageCompletedMentee: !!s?.enabled_stage_completed_mentee,
        stageCompletedMentor: !!s?.enabled_stage_completed_mentor,
        meetingReminderHours: s?.meeting_reminder_hours ?? 24,
      },
      sendWindow: sendWindowFromSettings(s),
      templatesAvailable: !!s && "message_templates" in s,
      templates: Object.fromEntries(
        WHATSAPP_TEMPLATE_KEYS.map((key) => [key, templateFor(key, s?.message_templates)]),
      ),
      customizedTemplates: WHATSAPP_TEMPLATE_KEYS.filter(
        (key) =>
          templateFor(key, s?.message_templates) !== WHATSAPP_TEMPLATE_DEFINITIONS[key].defaultText,
      ),
      history: (history ?? []).map((row: any) => ({
        id: row.id,
        eventType: row.event_type,
        automation: row.automation?.name ?? null,
        recipientRole: row.recipient_role,
        phone:
          row.recipient_role === "group"
            ? "Grupo"
            : row.phone
              ? `•••${String(row.phone).slice(-4)}`
              : null,
        status: row.status,
        error: row.status === "sent" ? null : row.error_message,
        at: row.sent_at ?? row.created_at,
      })),
    };
  }
  throw new Error("Ação WhatsApp inválida.");
}

/* ───────────── Gravações do 1:1 (só equipe; plano 2026-12-22, Fase 1) ───────────── */

async function transcriptAction(c: Context, action: string, d: any) {
  await requireStaff(c);
  if (action === "listMeetingTranscripts") {
    const [{ data: rows, error }, { data: scan }] = await Promise.all([
      c.admin
        .from("meeting_transcripts")
        .select(
          "id, source, title, mentor_user_id, enrollment_id, meeting_id, recorded_at, status, summary, note, attempts, created_at",
        )
        .order("recorded_at", { ascending: false, nullsFirst: true })
        .limit(100),
      c.admin
        .from("meeting_transcript_scans")
        .select("last_scan_at, last_result")
        .eq("id", 1)
        .maybeSingle(),
    ]);
    if (error) throw new Error(error.message);
    const enrollmentIds = [
      ...new Set((rows ?? []).map((r: any) => r.enrollment_id).filter(Boolean)),
    ];
    const { data: enrollments } = enrollmentIds.length
      ? await c.admin.from("enrollments").select("id, mentee_id").in("id", enrollmentIds)
      : { data: [] };
    const menteeOf = new Map((enrollments ?? []).map((e: any) => [e.id, e.mentee_id]));
    const names = await profileNames(c.admin, [
      ...(rows ?? []).map((r: any) => r.mentor_user_id),
      ...[...menteeOf.values()],
    ]);
    const { data: active } = await c.admin
      .from("enrollments")
      .select("id, mentee_id")
      .eq("status", "ativa");
    const activeNames = await profileNames(
      c.admin,
      (active ?? []).map((e: any) => e.mentee_id),
    );
    return {
      lastScanAt: scan?.last_scan_at ?? null,
      lastScanResult: scan?.last_result ?? null,
      transcripts: (rows ?? []).map((r: any) => ({
        id: r.id,
        source: r.source,
        title: r.title,
        mentorName: names.get(r.mentor_user_id) ?? null,
        enrollmentId: r.enrollment_id,
        menteeName: names.get(menteeOf.get(r.enrollment_id)) ?? null,
        recordedAt: r.recorded_at,
        status: r.status,
        summary: r.status === "resumida" ? r.summary : null,
        note: r.note,
      })),
      mentees: (active ?? [])
        .map((e: any) => ({
          enrollmentId: e.id,
          name: activeNames.get(e.mentee_id) ?? "Mentorada",
        }))
        .sort((a: any, b: any) => a.name.localeCompare(b.name, "pt-BR")),
    };
  }
  if (action === "scanMeetingTranscriptsNow") {
    const scan = await scanDriveTranscripts(c.admin, true);
    const summaries = await summarizePending(c.admin);
    await audit(c, "meeting_transcripts_scanned", "meeting_transcripts", {
      contas: scan.contas.length,
    });
    return { ok: true, scan, summaries };
  }
  if (action === "pasteMeetingTranscript") {
    const text = cleanTranscriptText(String(d?.text ?? ""));
    if (text.length < MIN_TRANSCRIPT_CHARS)
      throw new Error("Cole a transcrição completa do encontro (texto muito curto).");
    const enrollmentId = String(d?.enrollmentId ?? "");
    if (!enrollmentId) throw new Error("Escolha a mentorada do encontro.");
    const { data: enrollment } = await c.admin
      .from("enrollments")
      .select("id")
      .eq("id", enrollmentId)
      .maybeSingle();
    if (!enrollment) throw new Error("Mentorada não encontrada.");
    const recordedAt = d?.recordedAt ? new Date(String(d.recordedAt)) : null;
    if (recordedAt && Number.isNaN(recordedAt.getTime()))
      throw new Error("Data do encontro inválida.");
    const placement = recordedAt ? await placeTranscript(c.admin, recordedAt) : null;
    const { data, error } = await c.admin
      .from("meeting_transcripts")
      .insert({
        source_ref: `manual:${crypto.randomUUID()}`,
        source: "manual",
        title: String(d?.title ?? "Transcrição colada").slice(0, 300),
        mentor_user_id: c.userId,
        enrollment_id: enrollmentId,
        meeting_id:
          placement?.status === "nova" && placement.enrollmentId === enrollmentId
            ? placement.meetingId
            : null,
        recorded_at: recordedAt?.toISOString() ?? new Date().toISOString(),
        text,
        status: "nova",
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    await audit(c, "meeting_transcript_pasted", data.id, { enrollmentId });
    return { ok: true, id: data.id };
  }
  if (action === "assignMeetingTranscript" || action === "ignoreMeetingTranscript") {
    const id = String(d?.id ?? "");
    const ignore = action === "ignoreMeetingTranscript";
    const enrollmentId = ignore ? null : String(d?.enrollmentId ?? "");
    if (!id || (!ignore && !enrollmentId)) throw new Error("Escolha a mentorada do encontro.");
    const { error } = await c.admin
      .from("meeting_transcripts")
      .update(
        ignore
          ? {
              status: "ignorada",
              note: "Ignorada pela equipe.",
              updated_at: new Date().toISOString(),
            }
          : {
              status: "nova",
              enrollment_id: enrollmentId,
              attempts: 0,
              ai_response_id: null,
              note: null,
              updated_at: new Date().toISOString(),
            },
      )
      .eq("id", id)
      .in("status", ["sem_mentorada", "erro", "ignorada", "nova"]);
    if (error) throw new Error(error.message);
    await audit(c, ignore ? "meeting_transcript_ignored" : "meeting_transcript_assigned", id, {
      enrollmentId,
    });
    return { ok: true };
  }
  throw new Error("Operação inválida.");
}

const groups = {
  protected: new Set([
    "authorizeProtectedOperation",
    "listTrash",
    "moveResourceToTrash",
    "restoreTrashResource",
  ]),
  admin: new Set([
    "getDirectory",
    "createMember",
    "createMentorSpecialty",
    "updateEnrollment",
    "updateAccess",
    "setAccessArchived",
    "resetMemberPassword",
  ]),
  journey: new Set([
    "getJourneyEditor",
    "updateJourneyPillar",
    "saveJourneyDraft",
    "publishJourneyDraft",
    "getNextJourneyStep",
    "startJourneyStep",
    "confirmJourneyStep",
    "reopenJourneyStep",
  ]),
  content: new Set([
    "getJourneyContentLibrary",
    "getJourneyContent",
    "getJourneyStudyState",
    "saveJourneyContentNote",
    "addJourneyContentMarker",
    "saveJourneyContentProgress",
    "createJourneyUpload",
    "getStageContents",
    "getMentorContentOverview",
    "inspectStageVideo",
    "getStageVideoPlayback",
    "getProtectedDrivePlayback",
    "getStageVideoEngagement",
    "updateStageVideoMetadata",
    "saveStageContent",
    "deleteStageContent",
    "orderStageContents",
    "renameStageModule",
    "assignStageModule",
    "getMyAgendaMaterials",
    "getStageQuestionnaireResponse",
    "submitStageQuestionnaire",
  ]),
  assessment: new Set([
    "getMyAssessmentState",
    "startAssessment",
    "saveAssessmentAnswer",
    "completeAssessment",
    "generateAssessmentInterpretation",
    "getMyAssessmentProfile",
    "getMentorAssessmentProfile",
    "releaseAssessmentReport",
    "saveAssessmentDevelopmentPlan",
  ]),
  google: new Set([
    "googleDriveStatus",
    "startGoogleDriveConnect",
    "authorizeDriveVideo",
    "disconnectGoogleDrive",
    "googleStatus",
    "startGoogleConnect",
    "completeGoogleConnect",
    "disconnectGoogle",
    "createMeeting",
    "updateMeeting",
    "cancelMeeting",
    "getCalendarOverview",
    "listBookingOfferings",
    "createBookingOffering",
    "updateBookingOffering",
    "getAvailableBookingSlots",
    "diagnoseBookingAvailability",
    "saveBookingAvailability",
    "extendBookingValidity",
    "listBookingBlocks",
    "addBookingBlock",
    "removeBookingBlock",
    "bookOneToOne",
    "cancelOneToOne",
    "listMyBookings",
    "listBookableMentees",
  ]),
  whatsapp: new Set([
    "getWhatsAppAdminState",
    "saveWhatsAppWindow",
    "listWhatsAppContacts",
    "saveWhatsAppContact",
    "saveWhatsAppSettings",
    "saveWhatsAppTemplates",
    "startWhatsAppSession",
    "getWhatsAppQrCode",
    "sendWhatsAppTest",
  ]),
  automation: new Set([
    "listWhatsAppAutomations",
    "saveWhatsAppAutomation",
    "toggleWhatsAppAutomation",
    "deleteWhatsAppAutomation",
    "listWhatsAppGroups",
    "saveWhatsAppGroup",
    "testWhatsAppAutomation",
  ]),
  transcripts: new Set([
    "listMeetingTranscripts",
    "scanMeetingTranscriptsNow",
    "pasteMeetingTranscript",
    "assignMeetingTranscript",
    "ignoreMeetingTranscript",
  ]),
  profile: new Set([
    "getMentorDirectory",
    "getMyWhatsAppConsent",
    "revokeMyWhatsAppConsent",
    "grantMyWhatsAppConsent",
  ]),
};

Deno.serve(async (request: Request) =>
  withAllowedOrigin(await handleRequest(request), request.headers.get("Origin")),
);

async function handleRequest(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (request.method !== "POST") return fail("Método não permitido.", 405);
  try {
    const c = await context(request);
    const body = await request.json();
    const action = String(body?.action ?? "");
    const d = body?.data ?? {};
    let result: unknown;
    if (groups.protected.has(action)) result = await protectedAction(c, action, d);
    else if (
      action === "getMyWhatsAppConsent" ||
      action === "revokeMyWhatsAppConsent" ||
      action === "grantMyWhatsAppConsent"
    )
      result = await myWhatsAppConsent(c, action, d);
    else if (groups.profile.has(action)) result = await getMentorDirectory(c);
    else if (action === "notifySubmissionFeedback") result = await notifySubmissionFeedback(c, d);
    else if (groups.admin.has(action))
      result =
        action === "getDirectory"
          ? await getDirectory(c)
          : action === "createMember"
            ? await createMember(c, d)
            : action === "createMentorSpecialty"
              ? await createMentorSpecialty(c, d)
              : action === "updateEnrollment"
                ? await updateEnrollment(c, d)
                : action === "updateAccess"
                  ? await updateAccess(c, d)
                  : action === "setAccessArchived"
                    ? await setAccessArchived(c, d)
                    : await resetMemberPassword(c, d);
    else if (groups.journey.has(action)) result = await journeyAction(c, action, d);
    else if (groups.content.has(action)) result = await contentAction(c, action, d);
    else if (groups.assessment.has(action)) result = await assessmentAction(c, action, d);
    else if (groups.google.has(action)) result = await googleAction(c, action, d);
    else if (groups.whatsapp.has(action)) result = await whatsappAction(c, action, d);
    else if (groups.automation.has(action)) result = await automationAction(c, action, d);
    else if (groups.transcripts.has(action)) result = await transcriptAction(c, action, d);
    else return fail("Ação de backend desconhecida.", 404);
    return json(result);
  } catch (error) {
    console.error(error);
    const message = error instanceof Error ? error.message : "Falha interna.";
    return fail(
      publicErrorMessage(message),
      /autentic|sessão/i.test(message) ? 401 : /acesso restrito/i.test(message) ? 403 : 400,
    );
  }
}
