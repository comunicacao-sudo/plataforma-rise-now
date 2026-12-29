// @ts-nocheck
/**
 * Lê o banco e monta a entrada da regra de pendências (`pending-rules.ts`) e o histórico de cada
 * mentorada (plano 2026-12-29-pendencias-rastreio-disparo-rise, etapa 3). Só leitura: nada é
 * gravado aqui. O histórico é calculado das tabelas de origem, como no Clube (sem diário à parte).
 * Usado pelo rise-backend; testado em src/lib/pending-load.test.ts com um banco falso.
 */
import { pendingItems } from "./pending-rules.ts";
import { latestActivity } from "./rise90-stale.ts";

const MAX_ROWS = 5000;
const HISTORY_LIMIT = 120;

function must(result, what) {
  if (result.error) throw new Error(`Não foi possível ler ${what}.`);
  return result.data ?? [];
}

function visibleTo(row, enrollment) {
  const scope = row.access_scope ?? "general";
  return (
    scope === "general" ||
    (scope === "cohort" && !!row.cohort_id && row.cohort_id === enrollment.cohort_id) ||
    (scope === "mentee" && !!row.mentee_id && row.mentee_id === enrollment.mentee_id)
  );
}

const nameOf = (profile) => profile?.full_name || profile?.display_name || "Participante";

/** Matrículas ativas (todas, ou só as `ids` / só a da `menteeId`). */
async function activeEnrollments(admin, { ids, menteeId } = {}) {
  let query = admin
    .from("enrollments")
    .select(
      "id, status, current_month, journey_starts_on, cohort_id, mentee_id, mentee:profiles!enrollments_mentee_id_fkey(full_name, display_name)",
    )
    .eq("status", "ativa");
  if (ids) query = query.in("id", ids);
  if (menteeId) query = query.eq("mentee_id", menteeId);
  return must(await query.order("created_at", { ascending: false }), "as matrículas");
}

/** Etapas que cada matrícula enxerga (versão atribuída ou publicada de cada pilar, e alcance). */
async function stepsByEnrollment(admin, enrollments) {
  const ids = enrollments.map((e) => e.id);
  const [pillars, assignments] = await Promise.all([
    admin.from("journey_pillars").select("id, current_published_version_id"),
    admin
      .from("enrollment_journey_versions")
      .select("enrollment_id, pillar_id, version_id")
      .in("enrollment_id", ids),
  ]);
  const pillarRows = must(pillars, "os pilares da jornada");
  const assignmentRows = must(assignments, "as versões da jornada");
  const versionsOf = new Map();
  const allVersions = new Set();
  for (const e of enrollments) {
    const byPillar = new Map();
    for (const p of pillarRows)
      if (p.current_published_version_id) byPillar.set(p.id, p.current_published_version_id);
    for (const a of assignmentRows)
      if (a.enrollment_id === e.id) byPillar.set(a.pillar_id, a.version_id);
    const set = new Set(byPillar.values());
    versionsOf.set(e.id, set);
    for (const v of set) allVersions.add(v);
  }
  const steps = allVersions.size
    ? must(
        await admin
          .from("journey_steps")
          .select(
            "version_id, stable_key, title, format, required, month_number, release_at, scheduled_at, completion_rule, access_scope, cohort_id, mentee_id, position",
          )
          .in("version_id", [...allVersions])
          .is("archived_at", null)
          .order("position"),
        "as etapas da jornada",
      )
    : [];
  const result = new Map();
  for (const e of enrollments) {
    const versions = versionsOf.get(e.id);
    result.set(
      e.id,
      steps.filter((s) => versions.has(s.version_id) && visibleTo(s, e)),
    );
  }
  return result;
}

/** Tipos cuja chave é a mesma para todas as participantes (dá para dispensar "para todas"). */
export const SHARED_KINDS = ["questionario", "aula", "etapa"];

/** Dispensas ativas das matrículas (as "para todas" têm enrollment_id nulo). */
async function activeDismissals(admin, ids) {
  const result = await admin
    .from("pending_dismissals")
    .select("id, enrollment_id, pending_key, dismissed_at")
    .is("restored_at", null)
    .limit(MAX_ROWS);
  // Sem a tabela (antes da migração), nada está dispensado.
  if (result.error) return [];
  const wanted = new Set(ids);
  return (result.data ?? []).filter((d) => !d.enrollment_id || wanted.has(d.enrollment_id));
}

/**
 * Pendências de cada matrícula ativa. `scope`: { ids } ou { menteeId }; sem nada, todas.
 * Devolve [{ enrollmentId, menteeId, nome, itens, dispensadas }] com as mais carregadas primeiro.
 * `itens` já vem sem as dispensadas; `dispensadas` traz cada uma com a dispensa.
 */
export async function loadPending(admin, scope = {}, now = Date.now()) {
  const enrollments = await activeEnrollments(admin, scope);
  if (!enrollments.length) return [];
  const ids = enrollments.map((e) => e.id);
  const steps = await stepsByEnrollment(admin, enrollments);
  const stepKeys = [...new Set([...steps.values()].flat().map((s) => s.stable_key))];
  const dismissals = await activeDismissals(admin, ids);
  const [progress, windows, reservations, contents, responses, videos, goals, checkins, tasks] =
    await Promise.all([
      admin
        .from("journey_step_progress")
        .select("enrollment_id, step_key")
        .in("enrollment_id", ids)
        .eq("status", "completed")
        .limit(MAX_ROWS),
      admin
        .from("one_to_one_windows")
        .select("id, enrollment_id, step_key, opens_on, closes_on")
        .in("enrollment_id", ids),
      admin
        .from("booking_reservations")
        .select("enrollment_id, status, starts_at, meeting_id")
        .in("enrollment_id", ids)
        .limit(MAX_ROWS),
      stepKeys.length
        ? admin
            .from("journey_stage_contents")
            .select("id, step_key, content_type, title, access_scope, cohort_id, mentee_id")
            .in("step_key", stepKeys)
            .in("content_type", ["questionnaire", "video"])
            .eq("active", true)
            .is("deleted_at", null)
        : Promise.resolve({ data: [], error: null }),
      admin
        .from("journey_stage_questionnaire_responses")
        .select("enrollment_id, content_id, submitted_at")
        .in("enrollment_id", ids)
        .limit(MAX_ROWS),
      admin
        .from("journey_video_progress")
        .select("enrollment_id, content_id, completed")
        .in("enrollment_id", ids)
        .eq("completed", true)
        .limit(MAX_ROWS),
      admin
        .from("rise90_goals")
        .select(
          "enrollment_id, created_at, updated_at, milestones:rise90_milestones(created_at, updated_at, deleted_at)",
        )
        .in("enrollment_id", ids)
        .is("deleted_at", null),
      admin
        .from("rise90_checkins")
        .select("enrollment_id, created_at")
        .in("enrollment_id", ids)
        .order("created_at", { ascending: false })
        .limit(MAX_ROWS),
      admin
        .from("mentee_tasks")
        .select("id, enrollment_id, title, due_date, responsible, done_at")
        .in("enrollment_id", ids)
        .is("deleted_at", null)
        .limit(MAX_ROWS),
    ]);
  const progressRows = must(progress, "o progresso da jornada");
  const windowRows = must(windows, "os períodos de 1:1");
  const reservationRows = must(reservations, "as reservas de 1:1");
  const contentRows = must(contents, "os conteúdos das etapas");
  const responseRows = must(responses, "as respostas dos questionários");
  const videoRows = must(videos, "o progresso das aulas");
  const goalRows = goals.error ? null : (goals.data ?? []);
  const checkinRows = checkins.error ? [] : (checkins.data ?? []);
  // Sem a tabela de tarefas (migração da etapa 5 ainda não aplicada), segue sem tarefas.
  const taskRows = tasks.error ? [] : (tasks.data ?? []);

  const meetingIds = [...new Set(reservationRows.map((r) => r.meeting_id).filter(Boolean))];
  const meetingStep = new Map(
    meetingIds.length
      ? must(
          await admin.from("meetings").select("id, journey_step_key").in("id", meetingIds),
          "os encontros",
        ).map((m) => [m.id, m.journey_step_key ?? null])
      : [],
  );

  const rows = enrollments.map((e) => {
    const mine = (list) => list.filter((r) => r.enrollment_id === e.id);
    const visibleSteps = steps.get(e.id) ?? [];
    const visibleKeys = new Set(visibleSteps.map((s) => s.stable_key));
    const myContents = contentRows.filter((c) => visibleKeys.has(c.step_key) && visibleTo(c, e));
    let rise90 = null;
    if (goalRows) {
      const myGoals = mine(goalRows);
      const dates = [];
      for (const g of myGoals) {
        dates.push(g.created_at, g.updated_at);
        for (const m of g.milestones ?? [])
          if (!m.deleted_at) dates.push(m.created_at, m.updated_at);
      }
      for (const c of mine(checkinRows)) dates.push(c.created_at);
      rise90 = {
        month: typeof e.current_month === "number" ? e.current_month : null,
        hasGoal: myGoals.length > 0,
        activityDates: dates,
      };
    }
    const itens = pendingItems(
      {
        enrollment: {
          id: e.id,
          status: e.status,
          currentMonth: e.current_month ?? 1,
          journeyStartsOn: e.journey_starts_on ?? null,
        },
        steps: visibleSteps.map((s) => ({
          stableKey: s.stable_key,
          title: s.title,
          required: s.required !== false,
          monthNumber: s.month_number ?? 1,
          releaseAt: s.release_at ?? null,
          scheduledAt: s.scheduled_at ?? null,
          completionRule: s.completion_rule ?? "player_ended",
          format: s.format ?? null,
        })),
        completedStepKeys: mine(progressRows).map((r) => r.step_key),
        windows: mine(windowRows).map((w) => ({
          id: w.id,
          stepKey: w.step_key ?? null,
          opensOn: w.opens_on,
          closesOn: w.closes_on,
        })),
        reservations: mine(reservationRows).map((r) => ({
          status: r.status,
          startsAt: r.starts_at,
          stepKey: meetingStep.get(r.meeting_id) ?? null,
        })),
        questionnaires: myContents
          .filter((c) => c.content_type === "questionnaire")
          .map((c) => ({ contentId: c.id, title: c.title, stepKey: c.step_key })),
        submittedQuestionnaireIds: mine(responseRows)
          .filter((r) => r.submitted_at)
          .map((r) => r.content_id),
        videos: myContents
          .filter((c) => c.content_type === "video")
          .map((c) => ({ contentId: c.id, title: c.title, stepKey: c.step_key })),
        completedVideoIds: mine(videoRows).map((r) => r.content_id),
        rise90,
        tasks: mine(taskRows).map((t) => ({
          id: t.id,
          title: t.title,
          dueDate: t.due_date ?? null,
          doneAt: t.done_at ?? null,
          responsible: t.responsible === "equipe" ? "equipe" : "mentorada",
        })),
      },
      now,
    );
    const mineDismissed = new Map();
    for (const d of dismissals)
      if (!d.enrollment_id || d.enrollment_id === e.id) {
        // A dispensa só desta participante vale mais que a "para todas" (é a que se desfaz aqui).
        const current = mineDismissed.get(d.pending_key);
        if (!current || (d.enrollment_id && !current.enrollment_id))
          mineDismissed.set(d.pending_key, d);
      }
    const kept = [];
    const dispensadas = [];
    for (const item of itens) {
      const d = mineDismissed.get(item.key);
      if (!d) kept.push(item);
      else
        dispensadas.push({
          ...item,
          dispensaId: d.id,
          paraTodas: !d.enrollment_id,
          dispensadaEm: d.dismissed_at,
        });
    }
    return {
      enrollmentId: e.id,
      menteeId: e.mentee_id,
      nome: nameOf(e.mentee),
      itens: kept,
      dispensadas,
    };
  });
  return rows.sort(
    (a, b) => b.itens.length - a.itens.length || a.nome.localeCompare(b.nome, "pt-BR"),
  );
}

const NOTIFICATION_STATUS = {
  sent: "enviado",
  pending: "na fila",
  failed: "não enviado",
  cancelled: "cancelado",
  expired: "vencido",
};

/** Canal de cada reserva pelo audit_log: central (WhatsApp), equipe ou a própria mentorada. */
function reservationChannel(reservation, auditByTarget, menteeId) {
  const actions = auditByTarget.get(reservation.id) ?? [];
  if (actions.includes("one_to_one_via_central")) return "whatsapp";
  if (actions.includes("one_to_one_booked_for_mentee")) return "equipe";
  return reservation.booked_by && reservation.booked_by === menteeId ? "plataforma" : "equipe";
}

/**
 * O que a mentorada fez e o que aconteceu com ela, do mais recente para o mais antigo:
 * etapas concluídas, questionários enviados, aulas assistidas, 1:1 marcados e cancelados (com o
 * canal) e mensagens de WhatsApp (só o tipo e a situação; nunca o telefone nem o texto).
 * Cada evento: { quando, tipo, texto, canal }.
 */
export async function loadHistory(admin, enrollmentId) {
  const enrollment = must(
    await admin.from("enrollments").select("id, mentee_id").eq("id", enrollmentId).maybeSingle(),
    "a matrícula",
  );
  if (!enrollment || Array.isArray(enrollment)) return [];
  const [progress, responses, videos, reservations, notifications, tasks] = await Promise.all([
    admin
      .from("journey_step_progress")
      .select("step_key, completed_at, confirmation_source")
      .eq("enrollment_id", enrollmentId)
      .eq("status", "completed"),
    admin
      .from("journey_stage_questionnaire_responses")
      .select("content_id, submitted_at")
      .eq("enrollment_id", enrollmentId),
    admin
      .from("journey_video_progress")
      .select("content_id, completed_at")
      .eq("enrollment_id", enrollmentId)
      .eq("completed", true),
    admin
      .from("booking_reservations")
      .select("id, status, starts_at, created_at, cancelled_at, booked_by")
      .eq("enrollment_id", enrollmentId),
    enrollment.mentee_id
      ? admin
          .from("whatsapp_notifications")
          .select("automation_id, status, created_at, sent_at")
          .eq("recipient_user_id", enrollment.mentee_id)
          .order("created_at", { ascending: false })
          .limit(HISTORY_LIMIT)
      : Promise.resolve({ data: [], error: null }),
    admin
      .from("mentee_tasks")
      .select("title, created_at, done_at, done_channel")
      .eq("enrollment_id", enrollmentId)
      .is("deleted_at", null),
  ]);
  const progressRows = must(progress, "o progresso da jornada");
  const responseRows = must(responses, "as respostas dos questionários");
  const videoRows = must(videos, "o progresso das aulas");
  const reservationRows = must(reservations, "as reservas de 1:1");
  const notificationRows = notifications.error ? [] : (notifications.data ?? []);
  const taskRows = tasks.error ? [] : (tasks.data ?? []);

  const stepKeys = progressRows.map((r) => r.step_key);
  const contentIds = [...responseRows, ...videoRows].map((r) => r.content_id);
  const reservationIds = reservationRows.map((r) => r.id);
  const automationIds = [...new Set(notificationRows.map((n) => n.automation_id).filter(Boolean))];
  const [steps, contents, audits, automations] = await Promise.all([
    stepKeys.length
      ? admin.from("journey_steps").select("stable_key, title").in("stable_key", stepKeys)
      : Promise.resolve({ data: [], error: null }),
    contentIds.length
      ? admin.from("journey_stage_contents").select("id, title").in("id", contentIds)
      : Promise.resolve({ data: [], error: null }),
    reservationIds.length
      ? admin
          .from("audit_log")
          .select("action, target")
          .in("target", reservationIds)
          .in("action", ["one_to_one_via_central", "one_to_one_booked_for_mentee"])
      : Promise.resolve({ data: [], error: null }),
    automationIds.length
      ? admin.from("whatsapp_automations").select("id, name").in("id", automationIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  const automationName = new Map(
    automations.error ? [] : (automations.data ?? []).map((a) => [a.id, a.name]),
  );
  const stepTitle = new Map(
    steps.error ? [] : (steps.data ?? []).map((s) => [s.stable_key, s.title]),
  );
  const contentTitle = new Map(
    contents.error ? [] : (contents.data ?? []).map((c) => [c.id, c.title]),
  );
  const auditByTarget = new Map();
  for (const a of audits.error ? [] : (audits.data ?? [])) {
    const list = auditByTarget.get(a.target) ?? [];
    list.push(a.action);
    auditByTarget.set(a.target, list);
  }
  const when = (iso) =>
    new Date(iso).toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "America/Sao_Paulo",
    });

  const events = [];
  for (const r of progressRows)
    if (r.completed_at)
      events.push({
        quando: r.completed_at,
        tipo: "etapa",
        texto: `Etapa "${stepTitle.get(r.step_key) ?? "da jornada"}" concluída`,
        canal: ["mentor", "meeting_auto"].includes(r.confirmation_source) ? "equipe" : "plataforma",
      });
  for (const r of responseRows)
    if (r.submitted_at)
      events.push({
        quando: r.submitted_at,
        tipo: "questionario",
        texto: `Questionário "${contentTitle.get(r.content_id) ?? ""}" enviado`,
        canal: "plataforma",
      });
  for (const r of videoRows)
    if (r.completed_at)
      events.push({
        quando: r.completed_at,
        tipo: "aula",
        texto: `Aula "${contentTitle.get(r.content_id) ?? ""}" assistida`,
        canal: "plataforma",
      });
  for (const r of reservationRows) {
    const canal = reservationChannel(r, auditByTarget, enrollment.mentee_id);
    events.push({
      quando: r.created_at,
      tipo: "agenda",
      texto: `1:1 marcado para ${when(r.starts_at)}`,
      canal,
    });
    if (r.cancelled_at)
      events.push({
        quando: r.cancelled_at,
        tipo: "agenda",
        texto: `1:1 de ${when(r.starts_at)} cancelado`,
        canal,
      });
  }
  for (const t of taskRows) {
    events.push({
      quando: t.created_at,
      tipo: "tarefa",
      texto: `Tarefa combinada: "${t.title}"`,
      canal: "equipe",
    });
    if (t.done_at)
      events.push({
        quando: t.done_at,
        tipo: "tarefa",
        texto: `Tarefa "${t.title}" feita`,
        canal: t.done_channel ?? "plataforma",
      });
  }
  for (const n of notificationRows)
    events.push({
      quando: n.sent_at ?? n.created_at,
      tipo: "whatsapp",
      texto: `WhatsApp: ${automationName.get(n.automation_id) ?? "mensagem automática"} (${NOTIFICATION_STATUS[n.status] ?? n.status})`,
      canal: "whatsapp",
    });
  return events
    .filter((e) => e.quando && Number.isFinite(Date.parse(e.quando)))
    .sort((a, b) => Date.parse(b.quando) - Date.parse(a.quando))
    .slice(0, HISTORY_LIMIT);
}

/** Tarefas combinadas da matrícula (abertas e feitas), para a ficha da equipe. */
export async function loadTasks(admin, enrollmentId) {
  const result = await admin
    .from("mentee_tasks")
    .select("id, title, due_date, responsible, done_at, done_channel, created_at")
    .eq("enrollment_id", enrollmentId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false });
  if (result.error) return [];
  return (result.data ?? []).map((t) => ({
    id: t.id,
    titulo: t.title,
    prazo: t.due_date ?? null,
    responsavel: t.responsible === "equipe" ? "equipe" : "mentorada",
    feitaEm: t.done_at ?? null,
    feitaPor: t.done_channel ?? null,
  }));
}

/** Última atividade (para "sem movimento há N dias" na ficha). */
export function lastActivity(events) {
  return latestActivity(events.map((e) => e.quando));
}
