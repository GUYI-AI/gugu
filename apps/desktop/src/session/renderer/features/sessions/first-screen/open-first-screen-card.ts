import { chatService } from '@/lib/chat';
import { mountFolder } from '@/lib/groups/groupMounts';
import { openLink } from '@/lib/guguLinks';
import { enqueueSessionInput } from '@/lib/outbox/kinds/sessionInput';
import { getRendererSession } from '@/lib/sessionPublication';
import { continueLocalProject } from '@renderer/features/session-import/continue-local-project';
import { composerDrafts } from '@renderer/features/sessions/composer-drafts';
import { openFolderProject } from '@renderer/features/sessions/open-folder-project';
import { rpc } from '@renderer/lib/ipc';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { shellPort } from '@renderer/lib/shell-port';
import type { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { FirstScreenCard } from './first-screen-model';

type Context = { draftKey: string; deviceId: string } & Pick<ReturnType<typeof useSessionMessages>, 'locale' | 'translate'>;

/**
 * A project goes on in a group named after its folder, with the one session imported and asked where it got to. An
 * example is this page's own send: its folder picked, its words in the box, sent as soon as the box can.
 * false: the box holds the person's own words or files, so the press ended without writing or sending.
 */
export async function openFirstScreenCard(card: FirstScreenCard, { draftKey, deviceId, locale, translate }: Context): Promise<boolean> {
  const draft = composerDrafts.forKey(draftKey);
  if (draft.hasOwnInput) return false;
  if ('example' in card) {
    // The box is this press's while the folder is made ready: typing, attaching or a later press ends it.
    const claim = { hiddenContext: '', sendWhenReady: false };
    draft.setPrompt(''); // the words of an earlier press
    draft.setFailedCreationInput(null);
    draft.setDeliveryError(null);
    draft.setHandoff(claim);
    const { folder: path, file } = await rpc.app.prepareExample(card.example.id, locale);
    const { folder } = await openFolderProject(null, path);
    if (draft.handoff !== claim || draft.hasOwnInput || draft.creating) return false;
    // In the language the files were made in: the app's may have changed while the folder was made ready.
    const words = translate(card.example.prompt, { ...(file ? { file } : {}), lng: locale });
    draft.setFolderSelection({ deviceId, folder: { ...folder, deviceId, path } });
    draft.setPrompt(words);
    draft.setHandoff({ hiddenContext: '', sendWhenReady: true, words });
    return true;
  }
  const userId = getRendererSession()?.user.id;
  if (!userId) throw new Error('first screen: not signed in');
  const { projectId, sessionId } = await continueLocalProject(card.project, deviceId, {
    createGroup: async (name) => (await chatService.createGroupChat(name, userId, [])).chat_id,
    mountFolder,
    importSession: (params) => rpc.sessionImport.importLocalSession(params),
    ensureSeat: async (session) => { await shellPort().ensureAgentAddress(session); },
    archiveGroup: async (chatId) => { await chatService.archiveChat(chatId); },
  });
  await enqueueSessionInput({ deviceId: machineRegistry.machineOf(projectId), sessionId, text: translate('firstScreen.resume.prompt'), queued: false });
  await openLink({ kind: 'session', sessionId, projectId });
  return true;
}
