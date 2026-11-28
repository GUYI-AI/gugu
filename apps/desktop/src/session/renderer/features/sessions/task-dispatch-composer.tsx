import { observer } from 'mobx-react-lite';
import { useState, type ReactElement } from 'react';
import { useChatAgentDirectories } from '@/lib/agentDirectories';
import { useReplica } from '@/lib/replica';
import { thisDeviceId } from '@/store/thisDevice';
import { readComposerVerbChat, setComposerVerb, takeComposerCarry, useComposerVerb } from '@/lib/composerVerbBridge';
import { machineLibraryHost } from '@renderer/features/library/library-host';
import { useNewSessionMachine } from '@renderer/features/remote-hosts/use-new-session-machine';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { ComposerBirthGroupChip } from './composer-context-tray';
import { composerDrafts } from './composer-drafts';
import { ComposerTray } from './composer-tray';
import { implicitSessionHome } from './implicit-session-home-project';
import { NewSessionComposer } from './new-session-page';
import { sessionComposerDockBandClassName, sessionComposerDockedWidthClassName } from './session-composer-styles';
import { cancelComposerVerb, composerVerbLook } from './composer-verb-tag';
import { TaskPlacePicker } from './task-place-picker';
import { chatPlaces, choosePlace, chosenPlace, placeKey, usePlaceWorkspace, type TaskPlace } from './task-places';
import { machineComposerProps, useMachineCreateContext } from './use-machine-create-target';

export function taskDispatchDraftKey(chatId: string): string {
  return `task:${chatId}`;
}

/**
 * gugu-dev#181「派任务」:对话块的输入框选了「新任务」(composerVerbBridge)时,换上来的就是这个框 —— 与新建会话页
 * 同一个托盘 + NewSessionComposer,❌ 另一条建会话的路。发出去的那句话由宿主落成这个对话里的一张任务卡
 * (taskChatId),结果回这里;建完人留在原处、框还原成发消息。
 * 托盘是 文件夹 · (机器)· 群名。在哪个文件夹开工(task-place-picker):群和它的话题里(`inGroup`)默认是我在这个群里最近
 * 在忙的 agent 的那个文件夹;没选文件夹 = 选哪台机器的任务工作区。`joinChat` = 这个 agent 进群(群里派的;私聊里 agent
 * 进不去,卡留在私聊、结果回它自己的会话)。
 */
export const TaskDispatchComposer = observer(function TaskDispatchComposer({
  chatId,
  chatName,
  joinChat = false,
  inGroup = joinChat,
  verbKey = chatId,
  onSessionCreated,
}: {
  chatId: string;
  /** 群名(托盘上那一格);`joinChat` 时要。 */
  chatName?: string;
  joinChat?: boolean;
  /** #2599 这是一个群或它的一个话题(话题里派的 agent 不进群,但同样住在这个群)。缺省 = `joinChat`。 */
  inGroup?: boolean;
  /** 这个词记在 composerVerbBridge 的哪一格;缺省 = 这个对话(会话里选的记在那条会话上,卡落它的私聊)。 */
  verbKey?: string;
  /** 建好之后(框已还原):会话里派的,新会话拼到右边。 */
  onSessionCreated?: (result: { projectId: string; sessionId: string }) => void;
}) {
  const { translate } = useSessionMessages();
  const draftKey = taskDispatchDraftKey(verbKey);
  // 选词那一刻框里写着的话跟过来:要在 NewSessionComposer 挂上(读草稿)之前放好。
  useState(() => {
    const carried = takeComposerCarry(verbKey);
    if (carried) composerDrafts.set(draftKey, carried);
    return null;
  });
  const self = useReplica(thisDeviceId, []);
  const localDeviceId = self.state === 'value' ? self.value : null;
  const folders = useChatAgentDirectories(chatId);
  const group = inGroup ? chatPlaces(folders, localDeviceId) : null;
  const place = chosenPlace(chatId) ?? group?.latest;
  const placePicker = <TaskPlacePicker chosen={place} inGroup={group?.places ?? null} onChoose={(next) => choosePlace(chatId, next)} />;
  const tray = {
    draftKey,
    placePicker,
    birthChip: joinChat && chatName ? <ComposerBirthGroupChip name={chatName} /> : null,
    composer: {
      placeholder: translate('taskDispatch.placeholderAgent'),
      verb: composerVerbLook('task', { label: translate('taskDispatch.agent'), onCancel: () => cancelComposerVerb(verbKey, draftKey), testId: 'task-dispatch' }),
      taskChatId: chatId,
      birthChatId: joinChat ? chatId : undefined,
      onSessionCreated: (result: { projectId: string; sessionId: string }) => {
        setComposerVerb(verbKey, null);
        onSessionCreated?.(result);
      },
    },
  };
  return (
    <div data-testid="task-dispatch-composer" data-chat-id={chatId}>
      {place?.projectId ? <PlaceDispatch key={placeKey(place)} place={place} {...tray} /> : <MachineDispatch {...tray} />}
    </div>
  );
});

type DispatchTray = {
  draftKey: string;
  placePicker: ReactElement;
  birthChip: ReactElement | null;
  composer: Omit<Parameters<typeof NewSessionComposer>[0], 'draftKey' | 'projectId'>;
};

/** A folder chosen: the task starts in it, on its machine. */
const PlaceDispatch = observer(function PlaceDispatch({ place, draftKey, placePicker, birthChip, composer }: DispatchTray & { place: TaskPlace }) {
  const machineContext = useMachineCreateContext(place.machine ? { deviceId: place.machine, projectId: place.projectId } : null);
  const workspaceId = usePlaceWorkspace(place);
  return (
    <ComposerTray projectPicker={placePicker} devicePicker={null} folderPicker={birthChip} host={machineContext?.host ?? machineLibraryHost(null)}>
      <NewSessionComposer
        draftKey={draftKey}
        {...composer}
        workspaceId={workspaceId}
        {...machineComposerProps(machineContext, { projectId: place.projectId })}
      />
    </ComposerTray>
  );
});

/** No folder chosen: the task runs in the task workspace of the machine picked. */
const MachineDispatch = observer(function MachineDispatch({ draftKey, placePicker, birthChip, composer }: DispatchTray) {
  const { remote, machineContext, devicePicker } = useNewSessionMachine();
  const implicitProject = useReplica(implicitSessionHome, []);
  const implicitProjectId = implicitProject.state === 'value' ? implicitProject.value : undefined;
  return (
    <ComposerTray projectPicker={placePicker} devicePicker={devicePicker} folderPicker={birthChip} host={machineContext?.host ?? machineLibraryHost(null)}>
      <NewSessionComposer
        key={remote?.deviceId ?? 'local'}
        draftKey={draftKey}
        {...composer}
        {...machineComposerProps(machineContext, { projectId: implicitProjectId })}
      />
    </ComposerTray>
  );
});

/**
 * 对话底下那一格:输入框选了「新任务」就摆新任务的框,没选 = 什么都不摆(对话自己的框在)。
 * 与 InputArea 收起自己是同一个读数(useComposerVerb)。
 */
export function ComposerVerbDock({ chatId }: { chatId: string }) {
  const verb = useComposerVerb(chatId);
  if (!verb) return null;
  // 群名、派出去的 agent 进不进得了这个对话,由选词的那个输入框记下(composerVerbBridge)。
  const chat = readComposerVerbChat(chatId);
  return (
    <div className={sessionComposerDockBandClassName}>
      <div className={sessionComposerDockedWidthClassName}>
        <TaskDispatchComposer chatId={chatId} chatName={chat?.name} joinChat={chat?.joinable} inGroup={chat?.inGroup} />
      </div>
    </div>
  );
}
