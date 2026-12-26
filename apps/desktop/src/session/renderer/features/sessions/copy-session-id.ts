import { platform } from '@/platform';
import { toast } from '@renderer/lib/hooks/use-toast';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { log } from '@renderer/utils/logger';
import { safeFailureLine } from './gugu-reason';

/**
 * #7334 the session id is not shown anywhere; whoever needs it takes it from a session menu (session/renderer/lib/session-menu.ts),
 * and an agent's from its details' menu. The **whole** id: a truncated one addresses nothing. A failure says why, sanitized,
 * and is logged.
 */
export async function copySessionId(sessionId: string): Promise<void> {
  await copyId(sessionId, 'sidebar.sessionIdCopied');
}

export async function copyAgentId(agentId: string): Promise<void> {
  await copyId(agentId, 'details.agentIdCopied');
}

async function copyId(id: string, copied: 'sidebar.sessionIdCopied' | 'details.agentIdCopied'): Promise<void> {
  try {
    await platform.writeClipboardText(id);
    toast({ title: translateSessionMessage(copied) });
  } catch (error) {
    log.error({ error, id }, 'copy id failed');
    toast({ title: translateSessionMessage('session.copyFailed'), description: safeFailureLine(String((error as Error)?.message ?? error)), variant: 'destructive' });
  }
}
