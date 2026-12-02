import { readChatSummary } from '@/lib/chatSummariesBridge';
import { setComposerVerb } from '@/lib/composerVerbBridge';
import { composerDrafts, projectDraftKey } from '@renderer/features/sessions/composer-drafts';
import { accountProjectsStore } from './stores/account-projects-store';

/**
 * 去这个项目里开新任务(gugu-dev#181):示例项目的输入框走这一条,调用方随后进项目块。
 * 写好的话(`carryFrom` 那一格草稿)落进项目块新任务框的草稿;群里已经有消息时框直接是「新任务」、文件夹卡浮出来 ——
 * 还没有消息时项目块就是项目首页,那个框本来就是新任务。
 */
export function prepareProjectSession(projectId: string, carryFrom?: string): void {
  if (carryFrom) composerDrafts.moveToEmpty(carryFrom, projectDraftKey(projectId));
  const chatId = accountProjectsStore.projectOfLocal(projectId)?.chatId;
  if (chatId && readChatSummary(chatId)?.hasMessages) setComposerVerb(chatId, 'task');
}
