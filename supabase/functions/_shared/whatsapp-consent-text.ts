/**
 * LGPD: texto do consentimento de WhatsApp que a própria participante aceita para VOLTAR
 * a receber avisos (decisão da Ana, 27/11/2026: o mesmo teor do aceite original, que a
 * equipe registra como "autorizou receber mensagens da RISE NOW neste número").
 *
 * O texto é versionado: o registro em `consents` guarda a versão aceita, e o histórico
 * do git guarda o texto exato de cada versão. Mudou o texto? Crie uma versão nova.
 */
export const WHATSAPP_CONSENT_VERSION = "whatsapp_avisos_v1";

export function whatsappConsentText(phoneLabel: string) {
  return (
    `Autorizo receber mensagens da RISE NOW no WhatsApp, neste número: ${phoneLabel}. ` +
    "São avisos da mentoria (lembretes de encontros e novas etapas). " +
    "Posso retirar esta autorização quando quiser, aqui no meu perfil."
  );
}
