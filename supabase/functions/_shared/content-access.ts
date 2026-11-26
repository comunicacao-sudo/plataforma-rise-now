/**
 * Decide se o item da biblioteca atende ao pedido da participante.
 *
 * O `contentId` pedido pode ser uma aula (vídeo) ou um questionário da sequência
 * da etapa. A comparação é sempre com o item efetivamente selecionado
 * (`selectedContentId`) — nunca só com o vídeo da etapa, que fica vazio quando
 * o item escolhido é um questionário.
 */
export type LibraryItemAccess = {
  availability?: string | null;
  selectedContentId?: string | null;
  videoContentId?: string | null;
};

export function contentRequestAllowed(
  item: LibraryItemAccess | null | undefined,
  contentId?: string | null,
): boolean {
  if (!item || item.availability === "coming_soon") return false;
  if (!contentId) return true;
  return item.selectedContentId === contentId || item.videoContentId === contentId;
}
