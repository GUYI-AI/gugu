import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { GroupFoldersPage } from '@/components/chat/GroupFoldersPage';
import { SettingsPageFrame, SettingsPageHead } from '@/components/chat/groupSettingsUi';
import { settingsBodyStyle, settingsErrorStyle } from '@/components/chat/groupSettingsStyles';
import { useGroupFolderDetails } from '@/components/chat/useGroupFolderDetails';
import { DetailsRow } from '@/components/details/DetailsParts';
import { useChatSummariesSelect } from '@/lib/chatSummariesBridge';
import { Monitor } from '@/lib/icons';
import { basenameFromAnyPath } from '@shared/path-name';
import { Unknown } from '@/components/ui/Unknown';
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

/**
 * The agent's 「设备与文件夹」 row: its folder chat's (`agentFolderChat`), as the group details' row says a group's. On its
 * private chat (born in no chat) the row names its folders, and with none it asks for one (owner 12-04: an Agent is born
 * with a folder; one born before that is asked, never given one).
 */
export function AgentFoldersRow({ chatId, inPrivateChat = false, onOpen }: { chatId: string; inPrivateChat?: boolean; onOpen: () => void }) {
  const { t } = useTranslation('messaging');
  const folders = useGroupFolderDetails({ chatId: useFolderRoom(chatId), page: 'main', push: onOpen, t });
  const mounts = folders.mounts;
  const end = !inPrivateChat ? folders.summary
    : mounts.state === 'unknown' ? <Unknown className="w-[6ch]" />
      : mounts.state === 'error' ? t('group.folders.readFailed')
        : !mounts.value.length ? t('group.folders.privateNone')
          : privateFolderNames(mounts.value.map((mount) => mount.path), t);
  return <DetailsRow icon={<Monitor />} label={t('group.folders.title')} testId="session-details-devices-folders" chevron
    end={end} onClick={folders.open} />;
}

/** The page that row opens: the group's folders page on the agent's folder chat, mounted and unmounted there. */
export function AgentFoldersPage({ chatId, onBack }: { chatId: string; onBack: () => void }) {
  const { t } = useTranslation('messaging');
  const room = useFolderRoom(chatId);
  const folders = useGroupFolderDetails({ chatId: room, page: 'folders', push: onBack, t });
  const memberIds = useChatSummariesSelect((summaries) => summaries.get(room)?.memberUserIds ?? NO_MEMBERS);
  const members = useMemo(() => memberIds.map((id) => ({ id })), [memberIds]);
  return (
    <SettingsPageFrame page="folders">
      <SettingsPageHead title={t('group.folders.title')} onBack={onBack} />
      <div style={settingsBodyStyle}>
        {folders.error ? <div role="alert" style={settingsErrorStyle}>{folders.error}</div> : null}
        <GroupFoldersPage key={room} chatId={room} mounts={folders.mounts} agents={members}
          ownerId={getRendererSession()?.user.id ?? null} readOnly={false} onError={folders.setError} />
      </div>
    </SettingsPageFrame>
  );
}
