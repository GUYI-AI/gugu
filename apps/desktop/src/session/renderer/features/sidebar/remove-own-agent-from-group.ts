import { i18n } from '@/i18n';
import { chatService } from '@/lib/chat';
import { confirmDanger, removeOwnAgentPrompt } from '@/lib/confirmDanger';
import { messageForUser } from '@/lib/userFacingError';
import { toast } from '@renderer/lib/hooks/use-toast';

/**
 * 「移出本群」on the row of my agent from another group (owner 12-06): the same question as the group's member list asks
 * (removeOwnAgentPrompt: it stays in `homeGroup`), then the same removal (chatService.removeGroupMember). A failure says so;
 * ❌ silently kept.
 */
export async function removeOwnAgentFromGroup(chatId: string, agentUserId: string, name: string, homeGroup: string | null): Promise<void> {
  if (!(await confirmDanger(removeOwnAgentPrompt(name, homeGroup)))) return;
  try {
    await chatService.removeGroupMember(chatId, agentUserId);
  } catch (error) {
    toast({ title: i18n.t('chatService.errors.removeMemberFailed', { ns: 'messaging' }), description: messageForUser(error), variant: 'destructive' });
  }
}
