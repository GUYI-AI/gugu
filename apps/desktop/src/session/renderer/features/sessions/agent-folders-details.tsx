import { useRosters } from '@/lib/rosterChanges';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GroupFoldersPage } from '@/components/chat/GroupFoldersPage';
import { SettingsPageFrame, SettingsPageHead } from '@/components/chat/groupSettingsUi';
import { settingsBodyStyle, settingsMobileBodyStyle, settingsErrorStyle } from '@/components/chat/groupSettingsStyles';
import { useGroupFolderDetails } from '@/components/chat/useGroupFolderDetails';
import { DetailsRow } from '@/components/details/DetailsParts';
import { useChatSummariesSelect } from '@/lib/chatSummariesBridge';
import { Monitor } from '@/lib/icons';
import { basenameFromAnyPath } from '@shared/path-name';
import { Unknown } from '@/components/ui/Unknown';
import { hostOwnedAgentResources, ownedAgentResourceTabs } from '@/lib/ownedAgentResources';
import { folderItem } from '../chats/chat-tabs/chat-panel-item';
import { openChatResource } from './open-chat-resource';
import { useSessionViewContext } from './session-view-context';
import { getRendererSession } from '@/lib/sessionPublication';

const NO_MEMBERS: readonly string[] = [];

/** A topic's folders are its source group's (a topic mounts none of its own). */
function useFolderRoom(chatId: string): string {
  return useChatSummariesSelect((summaries) => {
    const summary = summaries.get(chatId);
    return summary?.kind === 'topic' && summary.sourceChatId ? summary.sourceChatId : chatId;
  });
}

/** One folder by its name; several by the first and how many (one key each: Chinese has no singular plural form). */
function privateFolderNames(paths: readonly string[], t: ReturnType<typeof useTranslation<'messaging'>>['t']): string {
  const first = basenameFromAnyPath(paths[0]!) || paths[0]!;
  return paths.length === 1 ? first : t('group.folders.privateNames', { first, count: paths.length });
}

export function PendingAgentFoldersRow() {
  const { t } = useTranslation('messaging');
  return <DetailsRow icon={<Monitor />} label={t('group.folders.title')} testId="session-details-devices-folders"
    end={<Unknown className="w-[6ch]" />} disabled />;
}

/**
 * The agent's 「设备与文件夹」 row: its folder chat's (`agentFolderChat`), as the group details' row says a group's. On its
 * private chat (born in no chat) the row names its folders; with none it reads as a group's does, 「未添加文件夹」 (design
 * 12-03). An agent born before every agent had a folder is never given one.
 */
export function AgentFoldersRow({ chatId, inPrivateChat = false, onOpen }: { chatId: string; inPrivateChat?: boolean; onOpen: () => void }) {
  const { t } = useTranslation('messaging');
  const folders = useGroupFolderDetails({ chatId: useFolderRoom(chatId), page: 'main', push: onOpen, t });
  const mounts = folders.mounts;
  const end = !inPrivateChat ? folders.summary
    : mounts.state === 'unknown' ? <Unknown className="w-[6ch]" />
      : mounts.state === 'error' ? t('group.folders.readFailed')
        : !mounts.value.length ? t('group.folders.none')
          : privateFolderNames(mounts.value.map((mount) => mount.path), t);
  return <DetailsRow icon={<Monitor />} label={t('group.folders.title')} testId="session-details-devices-folders"
    end={end} onClick={folders.open} />;
}

/** The page that row opens: the group's folders page on the agent's folder chat, mounted and unmounted there. */
export function AgentFoldersPage({ chatId, onBack }: { chatId: string; onBack: () => void }) {
  const { projectId, sessionId } = useSessionViewContext();
  const ownerId = getRendererSession()?.user.id ?? null;
  // Host the group's Files tab beside the agent that opened it, even when the group is off screen.
  async function openInSession(room: string, viewState: Record<string, unknown>) {
    if (!ownerId) throw new Error('The session has no signed-in user');
    hostOwnedAgentResources(ownerId, room, { projectId, sessionId });
    const sourceTabId = ownedAgentResourceTabs().open(room, folderItem(), { viewState });
    if (!sourceTabId) throw new Error('The file panel could not be opened');
    await openChatResource({ projectId, sessionId, chatId: room, sourceTabId });
  }
  return <AgentFolderList chatId={chatId} onBack={onBack} onOpen={openInSession} />;
}

export type OpenAgentFolder = (room: string, viewState: Record<string, unknown>) => Promise<void>;

export function AgentFolderList({ chatId, onBack, onOpen, mobile = false }: {
  chatId: string; onBack: () => void; onOpen: OpenAgentFolder; mobile?: boolean;
}) {
  const { t } = useTranslation('messaging');
  const room = useFolderRoom(chatId);
  const ownerId = getRendererSession()?.user.id ?? null;
  const folders = useGroupFolderDetails({ chatId: room, page: 'folders', push: onBack, t });
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const memberIds = useRosters([room])[room] ?? NO_MEMBERS;
  const members = useMemo(() => memberIds.map((id) => ({ id })), [memberIds]);
  return (
    <SettingsPageFrame page="folders">
      <SettingsPageHead title={t('group.folders.title')} onBack={onBack} mobile={mobile} action={<div ref={setActions} />} />
      <div style={mobile ? settingsMobileBodyStyle : settingsBodyStyle}>
        {folders.error ? <div role="alert" style={settingsErrorStyle}>{folders.error}</div> : null}
        <GroupFoldersPage headerActions={actions} key={room} chatId={room} mounts={folders.mounts} agents={members}
          ownerId={ownerId} openInSession={state => onOpen(room, state)} readOnly={false} onError={folders.setError} />
      </div>
    </SettingsPageFrame>
  );
}
