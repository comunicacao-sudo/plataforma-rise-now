// @ts-nocheck
/**
 * Núcleo dos questionários das etapas. O site (rise-backend) e a central do WhatsApp
 * (rise-central) usam este mesmo código para saber o que está liberado, validar e enviar.
 * Ana, 23/12: o que já foi enviado fica travado, no site e no WhatsApp.
 */

import { allStageQuestionnairesSubmitted } from "./stage-questionnaires.ts";

export const MAX_ANSWER_CHARS = 10000;

/** Erro com código estável, para o site mostrar a mensagem e a central repetir a explicação. */
export class QuestionnaireError extends Error {
  code;
  status;
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function stageScopeAllowed(row, enrollment, userId) {
  return (
    row.access_scope === "general" ||
    (row.access_scope === "cohort" &&
      !!enrollment.cohort_id &&
      row.cohort_id === enrollment.cohort_id) ||
    (row.access_scope === "mentee" && row.mentee_id === userId)
  );
}

export async function activeJourneyEnrollment(admin, userId) {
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

/** Conteúdos das etapas liberadas para a pessoa: mês, data de liberação, turma e público. */
export async function visibleStageContents(admin, userId, contentType, now = Date.now()) {
  const enrollment = await activeJourneyEnrollment(admin, userId);
  if (!enrollment) return { enrollment: null, rows: [] };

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
  const assigned = new Map((assignments ?? []).map((x) => [x.pillar_id, x.version_id]));
  const versionToPillar = new Map();
  for (const pillar of pillars ?? []) {
    const versionId = assigned.get(pillar.id) ?? pillar.current_published_version_id;
    if (versionId) versionToPillar.set(versionId, pillar);
  }
  if (!versionToPillar.size) return { enrollment, rows: [] };

  const { data: steps, error: stepError } = await admin
    .from("journey_steps")
    .select(
      "version_id, stable_key, title, resource_type, month_number, release_at, position, access_scope, cohort_id, mentee_id",
    )
    .in("version_id", [...versionToPillar.keys()])
    .is("archived_at", null)
    .order("position");
  if (stepError) throw new Error(stepError.message);

  const visibleSteps = (steps ?? []).filter(
    (step) =>
      step.month_number <= enrollment.current_month &&
      (!step.release_at || Date.parse(step.release_at) <= now) &&
      (step.access_scope === "general" ||
        (step.access_scope === "cohort" && step.cohort_id === enrollment.cohort_id) ||
        (step.access_scope === "mentee" && step.mentee_id === userId)),
  );
  if (!visibleSteps.length) return { enrollment, rows: [] };

  const stepByKey = new Map(visibleSteps.map((step) => [step.stable_key, step]));
  const pillarByStepKey = new Map(
    visibleSteps.map((step) => [step.stable_key, versionToPillar.get(step.version_id)]),
  );

  let query = admin
    .from("journey_stage_contents")
    .select("*")
    .is("deleted_at", null)
    .in(
      "step_key",
      visibleSteps.map((step) => step.stable_key),
    )
    .eq("active", true)
    .order("position");
  if (contentType) query = query.eq("content_type", contentType);
  const { data: contents, error: contentError } = await query;
  if (contentError) throw new Error(contentError.message);

  const rows = (contents ?? [])
    .filter((row) => stageScopeAllowed(row, enrollment, userId))
    .map((row) => ({
      ...row,
      step: stepByKey.get(row.step_key),
      pillar: pillarByStepKey.get(row.step_key),
    }));
  return { enrollment, rows };
}

/** Perguntas do questionário, na ordem em que aparecem no site. */
export function questionsOf(row) {
  const questionnaire =
    row?.questionnaire && typeof row.questionnaire === "object" ? row.questionnaire : {};
  const list = Array.isArray(questionnaire.questions) ? questionnaire.questions : [];
  return list
    .map((question) => ({
      id: String(question?.id ?? ""),
      prompt: String(question?.prompt ?? ""),
      type: String(question?.type ?? "long_text"),
      required: question?.required !== false,
      options: Array.isArray(question?.options) ? question.options.map(String) : [],
    }))
    .filter((question) => question.id);
}

/** Validação do envio completo (mesmas regras e mensagens que o site já usava). */
export function cleanSubmission(questions, rawAnswers) {
  const raw =
    rawAnswers && typeof rawAnswers === "object" && !Array.isArray(rawAnswers) ? rawAnswers : {};
  const answers = {};
  for (const question of questions) {
    const value = String(raw[question.id] ?? "")
      .trim()
      .slice(0, MAX_ANSWER_CHARS);
    if (question.required && !value)
      throw new QuestionnaireError("obrigatoria", "Responda todas as perguntas obrigatórias.");
    if (
      question.type === "single_choice" &&
      value &&
      question.options.length &&
      !question.options.includes(value)
    )
      throw new QuestionnaireError("opcao_invalida", "Uma das respostas selecionadas é inválida.");
    answers[question.id] = value;
  }
  return answers;
}

/** Primeira pergunta ainda não vista (sem resposta guardada). -1 quando todas já foram vistas. */
export function nextQuestionIndex(questions, answers) {
  const seen = answers && typeof answers === "object" ? answers : {};
  return questions.findIndex(
    (question) => !Object.prototype.hasOwnProperty.call(seen, question.id),
  );
}

/** Obrigatórias sem resposta. */
export function missingRequired(questions, answers) {
  const seen = answers && typeof answers === "object" ? answers : {};
  return questions
    .map((question, index) => ({ question, index }))
    .filter(({ question }) => question.required && !String(seen[question.id] ?? "").trim());
}

export async function readResponse(admin, contentId, enrollmentId) {
  const { data, error } = await admin
    .from("journey_stage_questionnaire_responses")
    .select("id, content_id, enrollment_id, user_id, answers, submitted_at")
    .eq("content_id", contentId)
    .eq("enrollment_id", enrollmentId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

async function completeAutomaticStep(admin, enrollmentId, stepKey) {
  const { data, error } = await admin.rpc("complete_automatic_journey_step", {
    p_enrollment_id: enrollmentId,
    p_step_key: stepKey,
    p_rule: "final_submission",
  });
  if (error) throw new Error(error.message);
  return data === true;
}

const RESPONSES = "journey_stage_questionnaire_responses";

/**
 * Grava o envio só se ninguém enviou antes (atômico): rascunho vira enviado com
 * `update ... where submitted_at is null`; sem linha, `insert`. Devolve false quando outro
 * envio chegou primeiro (site e WhatsApp ao mesmo tempo, ou clique duplo).
 */
async function claimSubmission(admin, existing, values, attempt = 0) {
  if (existing) {
    if (existing.submitted_at) return false;
    const { data, error } = await admin
      .from(RESPONSES)
      .update({
        answers: values.answers,
        user_id: values.user_id,
        submitted_at: values.submitted_at,
        updated_at: values.updated_at,
      })
      .eq("id", existing.id)
      .is("submitted_at", null)
      .select("id");
    if (error) throw new Error(error.message);
    return (data ?? []).length > 0;
  }
  const { error } = await admin.from(RESPONSES).insert(values);
  if (!error) return true;
  if (error.code !== "23505" || attempt > 0) throw new Error(error.message);
  // Outra chamada criou a linha no mesmo instante: decide pelo que ficou gravado.
  const again = await readResponse(admin, values.content_id, values.enrollment_id);
  return claimSubmission(admin, again, values, attempt + 1);
}

/**
 * Envio final de um questionário. Recusa reenvio (Ana, 23/12), grava, e conclui a etapa quando
 * todos os questionários dela foram enviados. `onStepCompleted` avisa as mentoras.
 *
 * Já enviado: as respostas não mudam, mas o resto do fluxo (progresso e conclusão da etapa)
 * roda de novo antes de recusar. Assim uma tentativa que parou no meio termina na próxima;
 * a conclusão só devolve true uma vez, então o aviso não duplica.
 */
export async function submitStageResponse(
  admin,
  {
    rows,
    row,
    enrollmentId,
    userId,
    answers,
    onStepCompleted,
    allSubmitted = allStageQuestionnairesSubmitted,
    nowIso = undefined,
  },
) {
  const now = nowIso ?? new Date().toISOString();
  const existing = await readResponse(admin, row.id, enrollmentId);
  const claimed = await claimSubmission(admin, existing, {
    content_id: row.id,
    enrollment_id: enrollmentId,
    user_id: userId,
    answers,
    submitted_at: now,
    updated_at: now,
  });
  const result = await finishStage(admin, {
    rows,
    row,
    enrollmentId,
    userId,
    onStepCompleted,
    allSubmitted,
    now,
  });
  if (!claimed)
    throw new QuestionnaireError(
      "ja_concluido",
      "Este questionário já foi enviado. As respostas não podem ser alteradas.",
      409,
    );
  return result;
}

async function finishStage(
  admin,
  { rows, row, enrollmentId, userId, onStepCompleted, allSubmitted, now },
) {
  // Questionários complementares nunca substituem o envio do perfil comportamental.
  if (row.step?.resource_type === "rise_assessment")
    return { ok: true, submitted: true, stepCompleted: false };
  if (!(await allSubmitted(admin, rows, row, enrollmentId, userId)))
    return { ok: true, submitted: true, stepCompleted: false };

  const { data: previous, error: previousError } = await admin
    .from("journey_content_progress")
    .select("completed, completed_at, current_seconds, duration_seconds")
    .eq("enrollment_id", enrollmentId)
    .eq("step_key", row.step_key)
    .maybeSingle();
  if (previousError)
    throw new Error(
      "Suas respostas foram salvas, mas não foi possível atualizar o progresso. Tente enviar novamente.",
    );
  const { error: progressError } = await admin.from("journey_content_progress").upsert(
    {
      enrollment_id: enrollmentId,
      step_key: row.step_key,
      user_id: userId,
      current_seconds: previous?.current_seconds ?? 0,
      duration_seconds: previous?.duration_seconds ?? null,
      completed: true,
      completed_at: previous?.completed_at ?? now,
      updated_at: now,
    },
    { onConflict: "enrollment_id,step_key" },
  );
  if (progressError) throw new Error(progressError.message);
  if (await completeAutomaticStep(admin, enrollmentId, row.step_key))
    await onStepCompleted?.(enrollmentId, userId, row.step_key);

  return { ok: true, submitted: true, stepCompleted: true };
}
