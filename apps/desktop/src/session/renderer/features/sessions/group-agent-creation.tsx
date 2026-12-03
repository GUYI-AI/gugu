import { useState, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import { readComposerVerbChat, setComposerVerb, takeComposerCarry, useComposerVerb, useComposerVerbRequest } from '@/lib/composerVerbBridge';
import { accountProjectsStore } from '@renderer/features/projects/stores/account-projects-store';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { composerDrafts } from './composer-drafts';
import { cancelComposerVerb, composerVerbLook, sessionDispatchDraftKey } from './composer-verb-tag';
import { ComposerVerbDock } from './session-dispatch-composer';
import { AgentCreationBlock } from './agent-creation-block';
import { openGroupFolder, takeGroupCreationFolder } from './group-agent-folder';

export function GroupAgentChatBody({ chatId, children }: { chatId: string; children: ReactNode }) {
  const verb = useComposerVerb(chatId);
  const request = useComposerVerbRequest(chatId);
  const creating = verb === 'task' && readComposerVerbChat(chatId)?.joinable === true;
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div className={`${creating ? 'hidden' : 'flex'} min-h-0 min-w-0 flex-1 flex-col`}>
        {children}
      </div>
      {creating ? <GroupAgentCreation key={`${chatId}:${request}`} chatId={chatId} /> : <ComposerVerbDock chatId={chatId} />}
    </div>
  );
}

const GroupAgentCreation = observer(function GroupAgentCreation({ chatId }: { chatId: string }) {
  const { translate } = useSessionMessages();
  const draftKey = sessionDispatchDraftKey(chatId);
  const [initial] = useState(() => {
    const carried = takeComposerCarry(chatId);
    if (carried) composerDrafts.set(draftKey, carried);
    const folder = takeGroupCreationFolder(chatId);
    return folder ? { deviceId: folder.deviceId, folder } : undefined;
  });
  return (
    <AgentCreationBlock
      testId="group-agent-creation"
      memoryKey={chatId}
      draftKey={draftKey}
      title={translate('groupAgent.title')}
      hint={translate('groupAgent.description')}
      lastUsedLabel={translate('groupAgent.lastUsed')}
      bound={accountProjectsStore.project(chatId)?.bindings ?? []}
      initial={initial}
      openFolder={(machine, path) => openGroupFolder(chatId, machine, path)}
      composer={{
        placeholder: translate('groupAgent.placeholder'),
        verb: composerVerbLook('task', { label: translate('sessionDispatch.agent'), onCancel: () => cancelComposerVerb(chatId, draftKey), testId: 'task-dispatch' }),
        agentCardChatId: chatId,
        birthChatId: chatId,
      }}
      onCreated={() => setComposerVerb(chatId, null)}
    />
  );
});
