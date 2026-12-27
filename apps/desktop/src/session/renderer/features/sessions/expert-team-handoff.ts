import { setComposerVerb } from '@/lib/composerVerbBridge';
import { chatService } from '@/lib/chat';
import { mountFolder } from '@/lib/groups/groupMounts';
import type { Expert } from '@/lib/experts';
import { openChatOnScreen } from '@renderer/features/chats/open-chat';
import { whenGroupRowShown } from '@/lib/groups/whenGroupRowShown';
import type { InitialSessionState } from './session-config/initial-session-section';
import { composerDrafts } from './composer-drafts';
import { sessionDispatchDraftKey } from './composer-verb-tag';
import { expertChoices } from './expert-choice';

/** How long the new group's row may take to reach the chat list before the hand-over gives up. */
const ROW_WAIT_MS = 20_000;

/**
 * A team picked on a private new-agent page is created in a group (dev management 12-05): every time a new group named
 * after the team (❌ joined to an existing one of that name), with the person in it and the chosen folder mounted. The
 * words, what was picked and the team move to that group's new-agent box, which sends them as soon as it can; the group
 * opens there. The lead and members are then created by that box, as for a team picked in any group.
 */
export async function handTeamToNewGroup({ draftKey, input, team, folder, userId }: {
  draftKey: string;
  input: InitialSessionState;
  team: Expert;
  folder: { deviceId: string; path: string };
  userId: string;
}): Promise<string> {
  if (!input.provider) throw new Error('a team is handed to its group with an agent chosen');
  const provider = input.provider;
  const { chat_id: chatId } = await chatService.createGroupChat(team.name, userId, []);
  await mountFolder({ chatId, deviceId: folder.deviceId, path: folder.path });
  const shown = await whenGroupRowShown(chatId, () => {
    const target = sessionDispatchDraftKey(chatId);
    const draft = composerDrafts.forKey(draftKey);
    draft.setHandoff({
      hiddenContext: '',
      picked: {
        provider,
        model: input.model,
        platformModel: input.platformModel,
        effort: input.effort,
        permissionMode: input.permissionMode,
        sessionView: input.sessionView,
        sandbox: input.sandbox,
      },
      sendWhenReady: true,
    });
    composerDrafts.moveToEmpty(draftKey, target);
    if (composerDrafts.forKey(target) !== draft) {
      draft.setHandoff(null);
      throw new Error(`group ${chatId} already has an unsent first message`);
    }
    expertChoices.move(draftKey, target);
    setComposerVerb(chatId, 'task', undefined, { name: team.name, joinable: true });
    openChatOnScreen(chatId, false);
  }, ROW_WAIT_MS);
  if (!shown) throw new Error(`group ${chatId} did not reach the chat list within ${ROW_WAIT_MS} ms`);
  return chatId;
}
