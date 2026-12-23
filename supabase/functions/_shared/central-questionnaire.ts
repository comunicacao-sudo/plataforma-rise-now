// @ts-nocheck
/**
 * Questionário respondido pelo WhatsApp (Ana, 23/12). A central do hub conversa com a mentorada;
 * a plataforma só cuida das regras, pelo mesmo núcleo que o site usa (questionnaire-core.ts).
 * Contrato: docs/central/questionario-whatsapp.md. Mesmo formato do Clube, para a central
 * reaproveitar o motor de conversa.
 *
 * Nunca registrar telefone nem texto de resposta em log.
 */
import { authorizedWhatsAppPhone } from "./whatsapp-consent.ts";
import {
  MAX_ANSWER_CHARS,
  QuestionnaireError,
  activeJourneyEnrollment,
  cleanSubmission,
  missingRequired,
  nextQuestionIndex,
  questionsOf,
  submitStageResponse,
  visibleStageContents,
} from "./questionnaire-core.ts";

export class CentralError extends Error {
  code;
  status;
  extra;
  constructor(code, status, explicacao, extra = {}) {
    super(explicacao);
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}

const TEAM = "Por favor, fale com a equipe da RISE NOW.";

/** Formas possíveis do mesmo número: com e sem 55 e com e sem o nono dígito. */
export function phoneVariants(raw) {
  let digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
  if (!/^55\d{10,11}$/.test(digits)) return [];
  const area = digits.slice(2, 4);
  const local = digits.slice(4);
  const variants = new Set([digits]);
  if (local.length === 9 && local.startsWith("9")) variants.add(`55${area}${local.slice(1)}`);
  if (local.length === 8) variants.add(`55${area}9${local}`);
  return [...variants];
}

/** Quem é a mentorada pelo telefone. Número em duas contas ou sem aceite: resposta neutra. */
export async function menteeByPhone(admin, telefone) {
  const variants = phoneVariants(telefone);
  if (!variants.length)
    throw new CentralError("desconhecido", 404, `Número não cadastrado. ${TEAM}`);
  const { data, error } = await admin
    .from("whatsapp_contact_permissions")
    .select("user_id, authorized, phone")
    .in("phone", variants);
  if (error) throw new Error(error.message);
  const users = [...new Set((data ?? []).map((row) => row.user_id))];
  if (!users.length) throw new CentralError("desconhecido", 404, `Número não cadastrado. ${TEAM}`);
  const noConsent = new CentralError("sem_aceite", 404, `Número sem aceite de WhatsApp. ${TEAM}`);
  if (users.length > 1) throw noConsent;
  const consent = data.find((row) => row.authorized === true);
  if (!consent || !(await authorizedWhatsAppPhone(admin, consent.user_id, consent.phone)))
    throw noConsent;
  const enrollment = await activeJourneyEnrollment(admin, consent.user_id);
  if (!enrollment) throw new CentralError("desconhecido", 404, `Número não cadastrado. ${TEAM}`);
  const { data: profile } = await admin
    .from("profiles")
    .select("full_name, display_name")
    .eq("id", consent.user_id)
    .maybeSingle();
  const name =
    String(profile?.display_name || profile?.full_name || "")
      .trim()
      .split(/\s+/)[0] || "";
  return { userId: consent.user_id, name, phone: consent.phone };
}

export function privacyNotice(appUrl) {
  const site = String(appUrl || "").replace(/\/$/, "");
  return (
    "Suas respostas ficam registradas na plataforma da RISE NOW para acompanhamento da sua mentora. " +
    "Os áudios que você mandar aqui são transcritos automaticamente." +
    (site ? ` Você também pode responder pelo site: ${site}` : "")
  );
}

function questionView(row, questions, index, answers) {
  const question = questions[index];
  const current = answers?.[question.id];
  const choice = question.type === "single_choice" && question.options.length > 0;
  return {
    id: question.id,
    numero: index + 1,
    total: questions.length,
    questionario: row.title ?? "Questionário",
    secao: row.pillar?.name ?? null,
    titulo: question.prompt,
    ajuda: null,
    tipo: choice ? "escolha_unica" : "aberta",
    obrigatoria: question.required,
    opcoes: choice ? question.options.map((texto, i) => ({ n: i + 1, texto })) : [],
    aceitaOutro: false,
    escala: null,
    aceitaTexto: true,
    // O áudio é transcrito pela central e chega aqui como texto.
    aceitaAudio: false,
    maxAudioSegundos: null,
    soPeloSite: false,
    respostaAtual: current === undefined || current === "" ? null : current,
  };
}

function missingView(questions, answers) {
  return missingRequired(questions, answers).map(({ question, index }) => ({
    id: question.id,
    numero: index + 1,
    titulo: question.prompt,
  }));
}

/** Próximo passo: uma pergunta, ou o fim com o que ainda falta. */
function nextStep(response, row, questions) {
  const answers = response.answers ?? {};
  const index = nextQuestionIndex(questions, answers);
  if (index >= 0)
    return { respostaId: response.id, pergunta: questionView(row, questions, index, answers) };
  return { respostaId: response.id, fim: true, faltando: missingView(questions, answers) };
}

async function visibleQuestionnaires(admin, userId) {
  return visibleStageContents(admin, userId, "questionnaire");
}

async function responsesFor(admin, enrollmentId) {
  const { data, error } = await admin
    .from("journey_stage_questionnaire_responses")
    .select("id, content_id, enrollment_id, user_id, answers, submitted_at")
    .eq("enrollment_id", enrollmentId);
  if (error) throw new Error(error.message);
  return new Map((data ?? []).map((row) => [row.content_id, row]));
}

/** Ordem da jornada: pilar, etapa e posição do questionário. */
function journeyOrder(rows) {
  return [...rows].sort(
    (a, b) =>
      (a.pillar?.position ?? 0) - (b.pillar?.position ?? 0) ||
      (a.step?.position ?? 0) - (b.step?.position ?? 0) ||
      (a.position ?? 0) - (b.position ?? 0) ||
      String(a.id).localeCompare(String(b.id)),
  );
}

async function pendentes(admin, mentee, ctx) {
  const visible = await visibleQuestionnaires(admin, mentee.userId);
  if (!visible.enrollment) return { nome: mentee.name, pendentes: [] };
  const responses = await responsesFor(admin, visible.enrollment.id);
  const aviso = privacyNotice(ctx.appUrl);
  const list = [];
  for (const row of journeyOrder(visible.rows)) {
    const questions = questionsOf(row);
    if (!questions.length) continue;
    const response = responses.get(row.id);
    if (response?.submitted_at) continue;
    const answers = response?.answers ?? {};
    const respondidas = questions.filter((q) => String(answers[q.id] ?? "").trim()).length;
    list.push({
      kind: row.id,
      titulo: row.title ?? "Questionário",
      secao: row.pillar?.name ?? null,
      situacao: response && respondidas > 0 ? "em-andamento" : "nao-iniciado",
      respostaId: response?.id ?? null,
      total: questions.length,
      respondidas,
      aviso,
    });
  }
  return { nome: mentee.name, pendentes: list };
}

/** Carrega a resposta, conferindo dona, liberação e se ainda está aberta. */
async function openResponse(admin, mentee, respostaId) {
  const { data: response, error } = await admin
    .from("journey_stage_questionnaire_responses")
    .select("id, content_id, enrollment_id, user_id, answers, submitted_at")
    .eq("id", respostaId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!response || response.user_id !== mentee.userId)
    throw new CentralError(
      "resposta_nao_encontrada",
      404,
      "Não encontrei esse questionário para você.",
    );
  const visible = await visibleQuestionnaires(admin, mentee.userId);
  const row = visible.rows.find((item) => item.id === response.content_id);
  if (!row || visible.enrollment?.id !== response.enrollment_id)
    throw new CentralError(
      "etapa_bloqueada",
      403,
      "Este questionário não está liberado para você agora.",
    );
  return { response, row, visible, questions: questionsOf(row) };
}

async function proxima(admin, mentee, body) {
  if (body.kind && !body.respostaId) {
    const visible = await visibleQuestionnaires(admin, mentee.userId);
    const row = visible.rows.find((item) => item.id === String(body.kind));
    if (!row || !visible.enrollment)
      throw new CentralError(
        "etapa_bloqueada",
        403,
        "Este questionário não está liberado para você agora.",
      );
    const questions = questionsOf(row);
    if (!questions.length)
      throw new CentralError("sem_formulario", 404, "Este questionário não tem perguntas.");
    let response = (await responsesFor(admin, visible.enrollment.id)).get(row.id);
    if (response?.submitted_at)
      throw new CentralError("ja_concluido", 409, "Você já enviou este questionário. Obrigada!");
    if (!response) {
      // Rascunho: mesma linha que o site usa, sem data de envio.
      const now = new Date().toISOString();
      const { data, error } = await admin
        .from("journey_stage_questionnaire_responses")
        .upsert(
          {
            content_id: row.id,
            enrollment_id: visible.enrollment.id,
            user_id: mentee.userId,
            answers: {},
            submitted_at: null,
            updated_at: now,
          },
          { onConflict: "content_id,enrollment_id", ignoreDuplicates: true },
        )
        .select("id, content_id, enrollment_id, user_id, answers, submitted_at")
        .maybeSingle();
      if (error) throw new Error(error.message);
      response = data ?? (await responsesFor(admin, visible.enrollment.id)).get(row.id);
    }
    return nextStep(response, row, questions);
  }
  const { response, row, questions } = await openResponse(admin, mentee, body.respostaId);
  if (response.submitted_at) return { respostaId: response.id, fim: true, concluido: true };
  if (body.perguntaId) {
    const index = questions.findIndex((q) => q.id === String(body.perguntaId));
    if (index < 0)
      throw new CentralError(
        "pergunta_desatualizada",
        409,
        "Essa pergunta mudou. Vamos seguir pela próxima.",
        nextStep(response, row, questions),
      );
    return {
      respostaId: response.id,
      pergunta: questionView(row, questions, index, response.answers ?? {}),
    };
  }
  return nextStep(response, row, questions);
}

/** Converte o que a mentorada mandou no valor gravado, com as mesmas regras do site. */
export function interpretReply(question, body) {
  if (body.pular === true) {
    if (question.required)
      throw new CentralError(
        "obrigatoria",
        400,
        "Essa pergunta é obrigatória. Pode responder do seu jeito, em texto ou áudio.",
      );
    return "";
  }
  const choice = question.type === "single_choice" && question.options.length > 0;
  if (choice) {
    if (Array.isArray(body.opcoes)) {
      if (body.opcoes.length !== 1)
        throw new CentralError("uma_opcao_so", 400, "Escolha só uma opção, pelo número.");
      const n = Number(body.opcoes[0]);
      if (!Number.isInteger(n) || n < 1 || n > question.options.length)
        throw new CentralError(
          "opcao_invalida",
          400,
          "Esse número não está entre as opções. Responda com o número de uma delas.",
        );
      return question.options[n - 1];
    }
    const text = String(body.texto ?? "").trim();
    const match = question.options.find((o) => o.trim().toLowerCase() === text.toLowerCase());
    if (match) return match;
    throw new CentralError("formato_invalido", 400, "Responda com o número de uma das opções.");
  }
  if (Array.isArray(body.opcoes))
    throw new CentralError("formato_invalido", 400, "Essa pergunta pede uma resposta escrita.");
  const text = String(body.texto ?? "").trim();
  if (!text)
    throw new CentralError("resposta_vazia", 400, "Não recebi a resposta. Pode mandar de novo?");
  if (text.length > MAX_ANSWER_CHARS)
    throw new CentralError(
      "muito_longa",
      400,
      `A resposta passou de ${MAX_ANSWER_CHARS} caracteres. Pode resumir um pouco?`,
    );
  return text;
}

async function resposta(admin, mentee, body) {
  const { response, row, questions } = await openResponse(admin, mentee, body.respostaId);
  if (response.submitted_at)
    throw new CentralError("ja_concluido", 409, "Você já enviou este questionário. Obrigada!");
  const question = questions.find((q) => q.id === String(body.perguntaId ?? ""));
  if (!question)
    throw new CentralError(
      "pergunta_desatualizada",
      409,
      "Essa pergunta mudou. Vamos seguir pela próxima.",
      nextStep(response, row, questions),
    );
  const value = interpretReply(question, body);
  const answers = { ...(response.answers ?? {}), [question.id]: value };
  const { data, error } = await admin
    .from("journey_stage_questionnaire_responses")
    .update({ answers, updated_at: new Date().toISOString() })
    .eq("id", response.id)
    .is("submitted_at", null)
    .select("id, content_id, enrollment_id, user_id, answers, submitted_at")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data)
    throw new CentralError("ja_concluido", 409, "Você já enviou este questionário. Obrigada!");
  return { gravado: true, ...nextStep(data, row, questions) };
}

async function concluir(admin, mentee, body, ctx) {
  const { response, row, visible, questions } = await openResponse(admin, mentee, body.respostaId);
  if (response.submitted_at) return { ok: true, jaEnviado: true };
  const faltando = missingView(questions, response.answers ?? {});
  if (faltando.length) return { ok: false, faltando };
  try {
    const answers = cleanSubmission(questions, response.answers ?? {});
    await submitStageResponse(admin, {
      rows: visible.rows,
      row,
      enrollmentId: visible.enrollment.id,
      userId: mentee.userId,
      answers,
      onStepCompleted: ctx.onStepCompleted,
    });
  } catch (error) {
    if (error instanceof QuestionnaireError && error.code === "ja_concluido")
      return { ok: true, jaEnviado: true };
    if (error instanceof QuestionnaireError) throw new CentralError(error.code, 400, error.message);
    throw error;
  }
  return { ok: true, jaEnviado: false };
}

/** Mentoradas com aceite que têm questionário liberado e ainda não começaram. Só leitura. */
async function convites(admin) {
  const { data, error } = await admin
    .from("whatsapp_contact_permissions")
    .select("user_id, authorized, phone")
    .eq("authorized", true);
  if (error) throw new Error(error.message);
  const byPhone = new Map();
  for (const row of data ?? []) byPhone.set(row.phone, (byPhone.get(row.phone) ?? 0) + 1);
  const list = [];
  for (const consent of data ?? []) {
    if (byPhone.get(consent.phone) > 1) continue;
    if (!(await authorizedWhatsAppPhone(admin, consent.user_id, consent.phone))) continue;
    const visible = await visibleQuestionnaires(admin, consent.user_id);
    if (!visible.enrollment) continue;
    const responses = await responsesFor(admin, visible.enrollment.id);
    const { data: profile } = await admin
      .from("profiles")
      .select("full_name, display_name")
      .eq("id", consent.user_id)
      .maybeSingle();
    const primeiroNome =
      String(profile?.display_name || profile?.full_name || "")
        .trim()
        .split(/\s+/)[0] || "";
    for (const row of journeyOrder(visible.rows)) {
      if (!questionsOf(row).length || responses.has(row.id)) continue;
      list.push({
        telefone: consent.phone,
        primeiroNome,
        kind: row.id,
        titulo: row.title ?? "Questionário",
      });
    }
  }
  return { convites: list };
}

function str(value, max = 200) {
  return typeof value === "string" && value.trim() && value.length <= max;
}

/** Valida o corpo de cada rota (o equivalente ao zod do Clube). */
export function validateBody(acao, body) {
  const ok = body && typeof body === "object" && !Array.isArray(body);
  if (!ok) return false;
  if (acao === "convites") return true;
  if (!str(body.telefone, 40)) return false;
  if (acao === "pendentes") return true;
  if (acao === "proxima") return str(body.kind, 80) || str(body.respostaId, 80);
  if (acao === "resposta")
    return (
      str(body.respostaId, 80) &&
      str(body.perguntaId, 120) &&
      (body.texto === undefined || typeof body.texto === "string") &&
      (body.opcoes === undefined || Array.isArray(body.opcoes)) &&
      (body.pular === undefined || typeof body.pular === "boolean") &&
      (body.texto !== undefined || body.opcoes !== undefined || body.pular === true)
    );
  if (acao === "concluir") return str(body.respostaId, 80);
  return false;
}

export const ROUTES = ["pendentes", "proxima", "resposta", "concluir", "convites"];

/** Ponto de entrada das rotas. `ctx`: { appUrl, onStepCompleted }. */
export async function handleCentral(admin, acao, body, ctx = {}) {
  if (!ROUTES.includes(acao))
    throw new CentralError("rota_desconhecida", 404, "Rota desconhecida.");
  if (!validateBody(acao, body))
    throw new CentralError("dados_invalidos", 400, "Dados inválidos para esta rota.");
  if (acao === "convites") return convites(admin);
  const mentee = await menteeByPhone(admin, body.telefone);
  if (acao === "pendentes") return pendentes(admin, mentee, ctx);
  if (acao === "proxima") return proxima(admin, mentee, body);
  if (acao === "resposta") return resposta(admin, mentee, body);
  return concluir(admin, mentee, body, ctx);
}
