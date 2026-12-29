// @ts-nocheck
/**
 * API da central do WhatsApp (hub Merlin) para a plataforma RISE.
 * POST /functions/v1/rise-central/questionarios/<rota> e /agenda/<rota>, com
 * Authorization: Bearer CENTRAL_API_SECRET.
 * Contratos: docs/central/questionario-whatsapp.md e docs/central/agenda-whatsapp.md.
 * Decisões: party de 23/12 (questionário) e pedido da Ana de 28/12 (1:1 marcado pela central).
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { auditRow, writeAudit } from "../_shared/audit-entry.ts";
import { createClient } from "npm:@supabase/supabase-js@2.117.2";
import { CentralError, handleCentral } from "../_shared/central-questionnaire.ts";
import { handleAgenda } from "../_shared/central-agenda.ts";
import { googleCalendarClient } from "../_shared/google-calendar.ts";
import { notifyStageCompleted } from "../_shared/stage-completed-notice.ts";
import { gatewayConfig } from "../_shared/whatsapp-gateway.ts";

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
const secretKey = keyFromJson("SUPABASE_SECRET_KEYS") ?? env("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(env("SUPABASE_URL")!, secretKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const { googleFetch, googleBusy } = googleCalendarClient(admin);
const agendaDeps = () => ({
  admin,
  googleFetch,
  googleBusy,
  audit: async (action: string, target: string, actorId: string, payload: unknown) => {
    // Tudo o que passa pela central veio do WhatsApp.
    const ok = await writeAudit(admin, auditRow(action, target, actorId, payload, "whatsapp"));
    if (!ok) console.error("[rise-central] auditoria não gravada", action);
  },
});

function sameSecret(a: string, b: string) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

// Limite por instância (600 chamadas por minuto, como no Clube). A senha é a proteção principal.
const LIMIT = 600;
let windowStart = 0;
let calls = 0;
function overLimit(now = Date.now()) {
  if (now - windowStart > 60_000) {
    windowStart = now;
    calls = 0;
  }
  calls += 1;
  return calls > LIMIT;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
const fail = (erro: string, explicacao: string, status: number, extra = {}) =>
  json({ erro, explicacao, ...extra }, status);

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return fail("metodo", "Use POST.", 405);
  const secret = env("CENTRAL_API_SECRET");
  if (!secret || secret.length < 32)
    return fail("nao_configurado", "A integração com a central não está configurada.", 503);
  const provided = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!provided || !sameSecret(provided, secret))
    return fail("nao_autorizado", "Acesso não autorizado.", 401);
  if (overLimit()) return fail("muitas_chamadas", "Chamadas demais. Tente em um minuto.", 429);

  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const acao = parts.at(-1) ?? "";
  const area = parts.at(-2);
  if (area !== "questionarios" && area !== "agenda")
    return fail("rota_desconhecida", "Rota desconhecida.", 404);
  const route = `${area}/${acao}`;

  let body: any;
  try {
    body = await request.json();
  } catch {
    return fail("dados_invalidos", "O corpo precisa ser JSON.", 400);
  }

  try {
    const result =
      area === "agenda"
        ? await handleAgenda(agendaDeps(), acao, body)
        : await handleCentral(admin, acao, body, {
            appUrl: gatewayConfig().appBase,
            onStepCompleted: (enrollmentId: string, menteeId: string, stepKey: string) =>
              notifyStageCompleted(admin, enrollmentId, menteeId, stepKey),
          });
    // Só a rota e o id da mensagem: nunca telefone nem texto da resposta.
    console.log(
      JSON.stringify({ rise_central: route, ok: true, mensagemId: body?.mensagemId ?? null }),
    );
    return json(result);
  } catch (error) {
    if (error instanceof CentralError) {
      console.log(JSON.stringify({ rise_central: route, ok: false, erro: error.code }));
      return fail(error.code, error.message, error.status, error.extra);
    }
    const message = error instanceof Error ? error.message : "erro";
    // Id fora do formato (respostaId, ofertaId, reservaId…): é "não encontrado", não falha.
    if (/invalid input syntax for type uuid/i.test(message)) {
      console.log(JSON.stringify({ rise_central: route, ok: false, erro: "nao_encontrado" }));
      return fail("nao_encontrado", "Não encontrei esse registro.", 404);
    }
    console.error("[rise-central]", route, message);
    return fail("erro_interno", "Não consegui registrar agora. Tente de novo em instantes.", 500);
  }
});
