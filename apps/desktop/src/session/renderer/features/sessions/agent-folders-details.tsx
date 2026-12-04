import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { GroupFoldersPage } from '@/components/chat/GroupFoldersPage';
import { SettingsPageFrame, SettingsPageHead } from '@/components/chat/groupSettingsUi';
import { settingsBodyStyle, settingsErrorStyle } from '@/components/chat/groupSettingsStyles';
import { useGroupFolderDetails } from '@/components/chat/useGroupFolderDetails';
import { DetailsRow } from '@/components/details/DetailsParts';
import { useChatSummariesSelect } from '@/lib/chatSummariesBridge';
import { Monitor } from '@/lib/icons';
import { getRendererSession } from '@/lib/sessionPublication';

const NO_MEMBERS: readonly string[] = [];

/** A topic's folders are its source group's (a topic mounts none of its own). */
function useFolderRoom(chatId: string): string {
  return useChatSummariesSelect((summaries) => {
    const summary = summaries.get(chatId);
    return summary?.kind === 'topic' && summary.sourceChatId ? summary.sourceChatId : chatId;
  });
}

/** The agent's 「设备与文件夹」 row: its folder chat's (`agentFolderChat`), as the group details' row says a group's. */
export function AgentFoldersRow({ chatId, onOpen }: { chatId: string; onOpen: () => void }) {
  const { t } = useTranslation('messaging');
  const folders = useGroupFolderDetails({ chatId: useFolderRoom(chatId), page: 'main', push: onOpen, t });
  return <DetailsRow icon={<Monitor />} label={t('group.folders.title')} testId="session-details-devices-folders" chevron
    end={folders.summary} onClick={folders.open} />;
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
