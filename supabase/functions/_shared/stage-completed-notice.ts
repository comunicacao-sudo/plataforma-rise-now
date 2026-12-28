// @ts-nocheck
/**
 * Aviso de "etapa concluída" para as mentoras. Saiu do rise-backend em 23/12 para que a central
 * do WhatsApp (rise-central) avise do mesmo jeito quando o questionário é enviado por lá.
 */
import {
  enqueueNotification,
  gatewayConfig,
  gatewayConfigured,
  whatsappSettings,
} from "./whatsapp-gateway.ts";
import { renderTemplate } from "./whatsapp-templates.ts";

async function whatsappProfile(admin, userId) {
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

function buildLink(base, params) {
  const target = new URL("/", base);
  for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
  return target.toString();
}

export async function notifyStageCompleted(admin, enrollmentId, menteeId, stepKey) {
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
      whatsappProfile(admin, menteeId),
    ]);
    const title = step?.title ?? "Etapa da jornada";
    const base = gatewayConfig().appBase;
    const mentorLink = buildLink(base, { view: "gestao-jornada", step: stepKey });
    const inputs = [];

    const mentorIds = new Set();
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
      const mentor = await whatsappProfile(admin, mentorId);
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
    if (!gatewayConfigured() || !inputs.length) return;
    for (const input of inputs) await enqueueNotification(admin, input);
  } catch (error) {
    console.error("[WhatsApp] Stage completion notification failed", error);
  }
}
