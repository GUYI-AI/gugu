import { observer } from 'mobx-react-lite';
import { useChatAgentDirectories } from '@/lib/agentDirectories';
import { setComposerVerb } from '@/lib/composerVerbBridge';
import { useReplica } from '@/lib/replica';
import { readChatSummary } from '@/lib/chatSummariesBridge';
import { thisDeviceId } from '@/store/thisDevice';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { chatPlaces, choosePlace, chosenPlace, machineOfDevice } from '@renderer/features/sessions/task-places';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { folderKey, ProjectFolderCard, type FolderCardMachine } from './project-folder-card';

/**
 * A chat's folder card: the folders my agents work in there (lib/agentDirectories), per viewer. Choosing a paper makes it
 * where the chat's next task starts and opens the new-task box. No directory of mine there = no card.
 */
export const ChatFolderCard = observer(function ChatFolderCard({ chatId, floating = false, touch = false, onChosen }: { chatId: string; floating?: boolean; touch?: boolean; onChosen?: () => void }) {
  const { translate } = useSessionMessages();
  const folders = useChatAgentDirectories(chatId);
  const self = useReplica(thisDeviceId, []);
  const localDeviceId = self.state === 'value' ? self.value : null;
  if (folders.length === 0) return null;
  const machineOf = (deviceId: string): FolderCardMachine => {
    const machine = machineOfDevice(deviceId, localDeviceId);
    if (!machine) return { id: deviceId, label: translate('task.deviceLocal'), online: true, kind: 'computer' };
    const device = remoteHostsStore.device(machine);
    return { id: machine, label: device?.label ?? machine, online: remoteHostsStore.connectionState(machine) === 'connected', kind: device?.hostKind === 'desktop' ? 'computer' : 'server' };
  };
  const { places } = chatPlaces(folders, localDeviceId);
  const chosen = chosenPlace(chatId);
  const chosenFolder = chosen && folders.find((folder) => folder.path === chosen.path && machineOfDevice(folder.deviceId, localDeviceId) === chosen.machine);
  const summary = readChatSummary(chatId);
  return (
    <ProjectFolderCard
      coverId={chatId}
      name={summary?.name ?? ''}
      folders={folders}
      chosenKey={chosenFolder ? folderKey(chosenFolder) : null}
      machineOf={machineOf}
      floating={floating}
      touch={touch}
      onChoose={(folder) => {
        const place = places.find((candidate) => candidate.path === folder.path && candidate.machine === machineOfDevice(folder.deviceId, localDeviceId));
        if (!place) return;
        choosePlace(chatId, place);
        onChosen?.();
        const room = summary?.kind === 'group' || summary?.kind === 'topic';
        setComposerVerb(chatId, 'task', undefined, { name: summary?.name ?? '', joinable: summary?.kind === 'group', inGroup: room });
      }}
    />
  );
});
