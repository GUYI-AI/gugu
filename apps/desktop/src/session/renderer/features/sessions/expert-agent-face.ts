import { expertFace } from '@/lib/expertFace';
import { contactsService } from '@/lib/contacts';
import type { Expert } from '@/lib/experts';
import { onSessionpageIdentityEvent } from '@renderer/lib/shell-port';
import { log } from '@renderer/utils/logger';

/**
 * An agent created carrying an expert shows that expert's face wherever it appears (in a group, to everyone): once its
 * identity exists, the face becomes its avatar picture, the same upload as a person setting it by hand. The identity is
 * minted after creation (provisioning), so the session waits here until `sessionpage-agent-provisioned` names it. The face
 * is the expert's own picture when it has one, else the market's drawn one; an account's own expert without a picture
 * leaves its agent the default face.
 */
const waiting = new Map<string, Expert>();
let unsubscribe: (() => void) | null = null;

export function giveExpertFaceAtBirth(sessionId: string, expert: Expert | null): void {
  if (!expert?.avatar && !expert?.slug) return;
  waiting.set(sessionId, expert);
  unsubscribe ??= onSessionpageIdentityEvent(({ conversationId, agentUserId }) => {
    const carried = waiting.get(conversationId);
    if (!carried) return;
    waiting.delete(conversationId);
    if (!waiting.size) { unsubscribe?.(); unsubscribe = null; }
    void setAgentFace(agentUserId, carried).catch((error: unknown) => {
      log.error('[expert-agent-face] the agent kept its default face', {
        agentUserId, expert: carried.id, error: error instanceof Error ? error.message : String(error),
      });
    });
  });
}

async function setAgentFace(agentUserId: string, expert: Expert): Promise<void> {
  if (expert.avatar) {
    const response = await fetch(expert.avatar);
    if (!response.ok) throw new Error(`the expert's picture answered ${response.status}`);
    const picture = await response.blob();
    await contactsService.uploadOwnedAgentAvatar(agentUserId, new File([picture], `expert-${expert.id}.${picture.type.split('/')[1] ?? 'png'}`, { type: picture.type }));
    return;
  }
  const face = expertFace(expert.slug);
  if (!face) throw new Error(`no face for ${expert.slug}`);
  await contactsService.uploadOwnedAgentAvatar(agentUserId, new File([await pngOf(face, 256)], `${expert.slug}.png`, { type: 'image/png' }));
}

async function pngOf(face: { picture: string; color: string }, size: number): Promise<Blob> {
  const image = new Image(size, size);
  image.src = face.picture;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const paint = canvas.getContext('2d')!;
  paint.fillStyle = face.color;
  paint.fillRect(0, 0, size, size);
  paint.drawImage(image, 0, 0, size, size);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('the face did not encode')), 'image/png'));
}
