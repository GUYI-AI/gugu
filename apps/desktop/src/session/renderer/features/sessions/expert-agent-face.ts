import { contactsService } from '@/lib/contacts';
import type { Expert } from '@/lib/experts';
import { expertPicture } from '@renderer/features/apps/market-experts';
import { onSessionpageIdentityEvent } from '@renderer/lib/shell-port';
import { log } from '@renderer/utils/logger';

/**
 * An agent created carrying an expert shows that expert's face wherever it appears (in a group, to everyone): once its
 * identity exists, the face becomes its avatar picture, the same upload as a person setting it by hand. The identity is
 * minted after creation (provisioning), so the session waits here until `sessionpage-agent-provisioned` names it. An
 * expert without a picture leaves its agent the default face.
 */
const waiting = new Map<string, Expert>();
let unsubscribe: (() => void) | null = null;

export function giveExpertFaceAtBirth(sessionId: string, expert: Expert | null): void {
  if (!expert?.avatar) return;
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
  const picture = await expertPicture(expert);
  await contactsService.uploadOwnedAgentAvatar(agentUserId, new File([picture], `expert-${expert.id.replace(':', '-')}.${picture.type.split('/')[1] ?? 'png'}`, { type: picture.type }));
}
