// @ts-nocheck
/**
 * Assistente da RISE NOW, Fase A (plano 2026-12-22, atualização de 28/12): o "cérebro" testado
 * numa página só da equipe, sem WhatsApp. Responde só com a base aprovada pela Ana
 * (assistant-base.ts) e com os dados reais da pessoa. Nada é marcado, remarcado ou cancelado
 * aqui: a ação sugerida volta para a tela. Na Fase B quem executa é a central, pelas rotas
 * de rise-central/agenda, e só depois do "sim" da pessoa.
 */
import { ASSISTANT_BASE } from "./assistant-base.ts";
import { agendaFacts } from "./central-agenda.ts";
import { isJourneyContentLocked } from "./content-visibility.ts";

export const HANDOFF_TEXT =
  "Vou chamar a Ana para te responder direitinho. Ela já fica sabendo do que você me contou. 🙂";
export const UNKNOWN_CONTACT_TEXT =
  "Oi! Aqui é a equipe da RISE NOW. No momento não temos turma aberta. Vou avisar a Ana do seu interesse para ela te chamar. 🙂";

export const CONTACT_KINDS = ["mentorada", "equipe", "desconhecido"];
const INTENTS = [
  "saudacao",
  "duvida",
  "agenda_ver",
  "agenda_marcar",
  "agenda_remarcar",
  "agenda_cancelar",
  "passar_ana",
];
const ACTIONS = ["nenhuma", "ver_horarios", "marcar", "remarcar", "cancelar"];
const MAX_TURNS = 12;
const MAX_CHARS = 1200;
const MAX_REPLY = 700;

export const ASSISTANT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["resposta", "intencao", "precisa_ana", "motivo", "item_base", "acao"],
  properties: {
    resposta: { type: "string" },
    intencao: { type: "string", enum: INTENTS },
    precisa_ana: { type: "boolean" },
    motivo: { type: "string" },
    item_base: { type: ["string", "null"] },
    acao: {
      type: "object",
      additionalProperties: false,
      required: ["tipo", "inicio", "reservaId", "confirmado"],
      properties: {
        tipo: { type: "string", enum: ACTIONS },
        inicio: { type: ["string", "null"] },
        reservaId: { type: ["string", "null"] },
        confirmado: { type: "boolean" },
      },
    },
  },
};

export class AssistantError extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Conversa vinda da tela: só papéis conhecidos, texto curto, as últimas mensagens. */
export function cleanConversation(messages) {
  if (!Array.isArray(messages)) throw new AssistantError("dados_invalidos", "Conversa inválida.");
  const turns = messages
    .filter(
      (m) =>
        m &&
        (m.papel === "pessoa" || m.papel === "assistente") &&
        typeof m.texto === "string" &&
        m.texto.trim(),
    )
    .map((m) => ({ papel: m.papel, texto: m.texto.trim().slice(0, MAX_CHARS) }))
    .slice(-MAX_TURNS);
  if (!turns.length || turns[turns.length - 1].papel !== "pessoa")
    throw new AssistantError("dados_invalidos", "Escreva a mensagem da pessoa.");
  return turns;
}

function firstName(profile) {
  const name = String(profile?.display_name || profile?.full_name || "").trim();
  return name.split(/\s+/)[0] || null;
}

async function profileOf(admin, userId) {
  const { data, error } = await admin
    .from("profiles")
    .select("id, full_name, display_name")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new AssistantError("pessoa_nao_encontrada", "Pessoa não encontrada.");
  return data;
}

const MAX_LOCKED = 12;

/** "dd/mm" em Brasília, como o "Libera em" de Minha jornada. */
function shortDate(iso) {
  return new Date(iso).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "America/Sao_Paulo",
  });
}

/**
 * Etapas ainda bloqueadas da pessoa, com a mesma regra de Minha jornada: mês da jornada ainda
 * não chegou ou release_at no futuro. Data mostrada: release_at, senão scheduled_at da etapa;
 * sem data, a previsão da equipe; sem nada, "Em breve". Falha aqui não derruba a resposta.
 */
export async function lockedSteps(admin, userId, now = Date.now()) {
  try {
    const enrollment = await currentEnrollment(admin, userId);
    if (!enrollment) return [];
    const [pillars, assignments] = await Promise.all([
      admin
        .from("journey_pillars")
        .select("id, current_published_version_id")
        .eq("program_id", enrollment.program_id),
      admin
        .from("enrollment_journey_versions")
        .select("pillar_id, version_id")
        .eq("enrollment_id", enrollment.id),
    ]);
    if (pillars.error || assignments.error) return [];
    const assigned = new Map((assignments.data ?? []).map((a) => [a.pillar_id, a.version_id]));
    const versionIds = (pillars.data ?? [])
      .map((p) => assigned.get(p.id) ?? p.current_published_version_id)
      .filter(Boolean);
    if (!versionIds.length) return [];
    const { data: steps, error } = await admin
      .from("journey_steps")
      .select(
        "stable_key, title, month_number, position, release_at, scheduled_at, forecast_label, access_scope, cohort_id, mentee_id",
      )
      .in("version_id", versionIds)
      .is("archived_at", null)
      .order("position");
    if (error) return [];
    return (steps ?? [])
      .filter(
        (s) =>
          s.access_scope === "general" ||
          (s.access_scope === "cohort" && s.cohort_id === enrollment.cohort_id) ||
          (s.access_scope === "mentee" && s.mentee_id === userId),
      )
      .filter((s) => isJourneyContentLocked(s, enrollment.current_month, now))
      .sort((a, b) => a.month_number - b.month_number || a.position - b.position)
      .slice(0, MAX_LOCKED)
      .map((s) => {
        const when = s.release_at ?? s.scheduled_at;
        return {
          etapa: s.title,
          mes: s.month_number,
          liberaEm: when ? shortDate(when) : null,
          previsao: when ? null : (s.forecast_label ?? null),
        };
      });
  } catch {
    return [];
  }
}

/**
 * A matrícula vigente: a mais recente que não foi desativada. Uma regra só para a assistente
 * inteira (antes, duas buscas diferentes; com duas matrículas, o maybeSingle falhava calado).
 */
export async function currentEnrollment(admin, userId) {
  const { data, error } = await admin
    .from("enrollments")
    .select("id, status, program_id, cohort_id, current_month")
    .eq("mentee_id", userId)
    .neq("status", "desativada")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ?? null;
}

/** Data de hoje (AAAA-MM-DD) em Brasília: depois das 21h o UTC já virou o dia. */
export function todayInBrasilia(now = Date.now()) {
  return new Date(now).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

/** "Marque até": períodos de 1:1 ainda abertos da matrícula ativa. */
async function openWindows(admin, userId, now) {
  let enrollment;
  try {
    enrollment = await currentEnrollment(admin, userId);
  } catch {
    return { matriculaAtiva: false, prazos: [] };
  }
  if (!enrollment || enrollment.status !== "ativa") return { matriculaAtiva: false, prazos: [] };
  const today = todayInBrasilia(now);
  try {
    const { data, error } = await admin
      .from("one_to_one_windows")
      .select("opens_on, closes_on")
      .eq("enrollment_id", enrollment.id)
      .gte("closes_on", today);
    if (error) return { matriculaAtiva: true, prazos: [] };
    return {
      matriculaAtiva: true,
      prazos: (data ?? []).map((w) => ({ abre: w.opens_on, marqueAte: w.closes_on })),
    };
  } catch {
    return { matriculaAtiva: true, prazos: [] };
  }
}

/** Dados reais que a assistente pode usar. Tudo o que não estiver aqui, ela não sabe. */
export async function contactFacts(deps, input, now = Date.now()) {
  const admin = deps.admin;
  if (input.tipo === "desconhecido") return { tipo: "desconhecido" };
  const me = await profileOf(admin, input.userId);
  const facts = { tipo: input.tipo, nome: firstName(me) };
  const subjectId = input.tipo === "mentorada" ? input.userId : input.sobreUserId;
  if (!subjectId) return facts;
  const subject = input.tipo === "mentorada" ? me : await profileOf(admin, subjectId);
  const windows = await openWindows(admin, subjectId, now);
  const blocked = await lockedSteps(admin, subjectId, now);
  const agenda = windows.matriculaAtiva
    ? await agendaFacts(deps, { userId: subjectId, name: firstName(subject) }, now)
    : { reservas: [], horarios: [], oferta: null, aviso: "sem_matricula" };
  facts.mentorada = {
    nome: firstName(subject),
    matriculaAtiva: windows.matriculaAtiva,
    prazos1a1: windows.prazos,
    oferta1a1: agenda.oferta,
    proximos1a1: agenda.reservas.map((r) => ({
      reservaId: r.reservaId,
      quando: r.rotulo,
      mentora: r.mentora ?? null,
      linkMeet: r.linkMeet,
      podeMudar: r.podeMudar,
    })),
    horariosLivres: agenda.horarios.map((h) => ({ inicio: h.inicio, rotulo: h.rotulo })),
    avisoAgenda: agenda.aviso,
    etapasBloqueadas: blocked,
  };
  return facts;
}

export function assistantInstructions() {
  return [
    "Você é o atendimento automático da RISE NOW no WhatsApp. Escreva em português do Brasil.",
    "Responda SOMENTE com o que está na BASE APROVADA abaixo e nos DADOS DA PESSOA. Nunca invente data, horário, link, prazo, preço ou regra.",
    "Se a pergunta não estiver na base, ou estiver em 'Sempre passa para a Ana', ou for um item [ANA]: precisa_ana = true, intencao = passar_ana, e use a mensagem padrão de passagem.",
    "Siga o texto da base quase literal, trocando {nome} pelo primeiro nome e {linkMeet} pelo link real. Sem link real: passe para a Ana.",
    "Agenda: ofereça só horários de horariosLivres, pelo rótulo. Para marcar, remarcar ou cancelar, primeiro pergunte 'Posso marcar ...?' e use acao.confirmado = false. Só use confirmado = true quando a ÚLTIMA mensagem da pessoa disser sim a um horário que você ofereceu, e mesmo assim nunca diga 'marcado': diga 'Vou confirmar na plataforma'.",
    "Remarcar ou cancelar: use o reservaId de proximos1a1. Se podeMudar for false, não ofereça: passe para a Ana.",
    "Etapa bloqueada (item 2.2): procure em etapasBloqueadas pelo nome. Com liberaEm, diga 'Libera em dd/mm'. Sem liberaEm e com previsao, use a previsão. Sem nenhum dos dois, ou se a etapa não estiver na lista, diga 'Em breve' e não invente data.",
    "Tipo 'equipe': quem escreve é da equipe RISE e pode pedir pela mentorada dos dados.",
    "Mensagens de 1 a 4 linhas, no máximo um emoji. item_base: o número do item usado (ex.: '5.1') ou null.",
    "",
    "=== BASE APROVADA ===",
    ASSISTANT_BASE,
  ].join("\n");
}

export function assistantInput(facts, turns) {
  return [
    `DADOS DA PESSOA (JSON):\n${JSON.stringify(facts)}`,
    "CONVERSA:",
    ...turns.map((t) => `${t.papel === "pessoa" ? "Pessoa" : "Assistente"}: ${t.texto}`),
  ].join("\n");
}

const plain = (text) =>
  String(text ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

/**
 * A última mensagem da pessoa é um "sim"? Conferido no código, não pelo modelo: precisa de uma
 * palavra de acordo e nenhuma negação ("não", "nunca", "melhor outro", "espera").
 */
export function saidYes(text) {
  const t = plain(text);
  if (!t.trim()) return false;
  if (
    /\b(nao|nunca|nem|negativo|espera|aguarda|outro horario|melhor outro|prefiro outro)\b/.test(t)
  )
    return false;
  return /\b(sim|s|pode|podes|ok|okay|isso|confirmo|confirma|confirmado|fechado|beleza|blz|perfeito|claro|certo|bora|combinado|quero|serve|esse mesmo|manda ver|por favor|pfv|top|otimo)\b|👍|✅/.test(
    t,
  );
}

const DONE_WORDS = /\b(marcad|agendad|confirmad|cancelad|remarcad|desmarcad)[oa]s?\b/i;
const DONE_CLAIM =
  /\b(foi|esta|ta|ficou|fica|deixei|ja)\s+(\w+\s+)?(marcad|agendad|confirmad|cancelad|remarcad|desmarcad)[oa]s?\b/;
const AGENDA_INTENTS = ["agenda_marcar", "agenda_remarcar", "agenda_cancelar"];

/**
 * Travas depois do modelo: o que ele disser, estas regras valem. `lastPersonText` é a última
 * mensagem da pessoa; sem um "sim" nela, nada fica confirmado.
 */
export function enforceRules(out, facts, lastPersonText = "") {
  const result = {
    resposta: String(out?.resposta ?? "")
      .trim()
      .slice(0, MAX_REPLY),
    intencao: INTENTS.includes(out?.intencao) ? out.intencao : "duvida",
    precisaAna: out?.precisa_ana === true,
    motivo: String(out?.motivo ?? "").slice(0, 300),
    itemBase: typeof out?.item_base === "string" ? out.item_base.slice(0, 10) : null,
    acao: {
      tipo: ACTIONS.includes(out?.acao?.tipo) ? out.acao.tipo : "nenhuma",
      inicio: typeof out?.acao?.inicio === "string" ? out.acao.inicio : null,
      reservaId: typeof out?.acao?.reservaId === "string" ? out.acao.reservaId : null,
      confirmado: out?.acao?.confirmado === true,
    },
    travas: [],
  };
  const m = facts?.mentorada;
  const free = new Set((m?.horariosLivres ?? []).map((h) => Date.parse(h.inicio)));
  const own = new Map((m?.proximos1a1 ?? []).map((r) => [r.reservaId, r]));
  const a = result.acao;
  if (a.confirmado && !saidYes(lastPersonText)) {
    result.travas.push("a pessoa não disse sim na última mensagem: não confirma");
    a.confirmado = false;
  }
  if (a.tipo !== "nenhuma" && !m) {
    result.travas.push("ação de agenda sem mentorada nos dados");
    a.tipo = "nenhuma";
    a.confirmado = false;
  }
  if ((a.tipo === "marcar" || a.tipo === "remarcar") && !free.has(Date.parse(a.inicio ?? ""))) {
    if (a.confirmado) result.travas.push("horário fora da lista de livres: não confirma");
    a.confirmado = false;
  }
  if ((a.tipo === "remarcar" || a.tipo === "cancelar") && a.reservaId) {
    const reservation = own.get(a.reservaId);
    if (!reservation) {
      result.travas.push("reserva que não é da pessoa");
      a.confirmado = false;
      a.reservaId = null;
    } else if (!reservation.podeMudar) {
      result.travas.push("prazo de mudança encerrado: passa para a Ana");
      a.confirmado = false;
      result.precisaAna = true;
    }
  }
  if ((a.tipo === "remarcar" || a.tipo === "cancelar") && !a.reservaId) a.confirmado = false;
  const said = plain(result.resposta);
  if (a.tipo !== "nenhuma" && a.confirmado && DONE_WORDS.test(said)) {
    result.travas.push("disse que já está feito antes da plataforma confirmar");
    result.resposta = "Perfeito! Vou confirmar na plataforma e já te aviso.";
  } else if (
    (a.tipo !== "nenhuma" || AGENDA_INTENTS.includes(result.intencao)) &&
    DONE_CLAIM.test(said)
  ) {
    result.travas.push("disse que a agenda mudou sem a plataforma confirmar: passa para a Ana");
    result.resposta = HANDOFF_TEXT;
    result.precisaAna = true;
  }
  if (result.intencao === "passar_ana") result.precisaAna = true;
  if (result.precisaAna) {
    a.tipo = "nenhuma";
    a.confirmado = false;
    if (!result.resposta) result.resposta = HANDOFF_TEXT;
  }
  if (!result.resposta) {
    result.precisaAna = true;
    result.resposta = HANDOFF_TEXT;
    result.travas.push("resposta vazia");
  }
  return result;
}

/** Chamada à OpenAI (Responses API, saída estruturada). `fetchImpl` é trocável nos testes. */
export function openAIResponder({ apiKey, model, fetchImpl = fetch }) {
  return async (instructions, input) => {
    const response = await fetchImpl("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        store: false,
        reasoning: { effort: "low" },
        max_output_tokens: 1500,
        instructions,
        input,
        text: {
          format: {
            type: "json_schema",
            name: "resposta_assistente_rise",
            strict: true,
            schema: ASSISTANT_SCHEMA,
          },
        },
      }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!response.ok) throw new Error(`OpenAI HTTP ${response.status}`);
    const payload = await response.json();
    for (const item of payload?.output ?? [])
      for (const content of item?.content ?? []) {
        if (content?.type === "refusal") throw new Error("A OpenAI recusou.");
        if (content?.type === "output_text") return JSON.parse(content.text);
      }
    throw new Error("A OpenAI não devolveu a resposta estruturada.");
  };
}

/**
 * Uma resposta da assistente. `deps`: { admin, googleFetch, googleBusy, respond, now? }.
 * `respond(instructions, input)` devolve o JSON do modelo.
 */
export async function askAssistant(deps, input) {
  if (!CONTACT_KINDS.includes(input?.tipo))
    throw new AssistantError("dados_invalidos", "Tipo de contato inválido.");
  if (input.tipo !== "desconhecido" && typeof input.userId !== "string")
    throw new AssistantError("dados_invalidos", "Escolha a pessoa.");
  const turns = cleanConversation(input.mensagens);
  const facts = await contactFacts(deps, input, deps.now ?? Date.now());
  if (input.tipo === "desconhecido")
    return {
      resposta: UNKNOWN_CONTACT_TEXT,
      intencao: "passar_ana",
      precisaAna: true,
      motivo: "Contato sem cadastro na plataforma (decisão de 22/12: sem venda pela assistente).",
      itemBase: null,
      acao: { tipo: "nenhuma", inicio: null, reservaId: null, confirmado: false },
      travas: [],
      fatos: facts,
    };
  let raw;
  try {
    raw = await deps.respond(assistantInstructions(), assistantInput(facts, turns));
  } catch (error) {
    return {
      ...enforceRules({ resposta: "", precisa_ana: true, intencao: "passar_ana" }, facts),
      motivo: `Falha da IA: ${error instanceof Error ? error.message : "erro"}`.slice(0, 300),
      fatos: facts,
    };
  }
  const lastPerson = turns.length ? turns[turns.length - 1].texto : "";
  return { ...enforceRules(raw, facts, lastPerson), fatos: facts };
}
