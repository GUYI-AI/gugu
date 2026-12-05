import { useState, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import { readComposerVerbChat, setComposerVerb, takeComposerCarry, useComposerVerb, useComposerVerbRequest } from '@/lib/composerVerbBridge';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { composerDrafts } from './composer-drafts';
import { cancelComposerVerb, composerVerbLook, sessionDispatchDraftKey } from './composer-verb-tag';
import { ComposerVerbDock } from './session-dispatch-composer';
import { AgentCreationBlock } from './agent-creation-block';
import { usePendingAgentCards } from '@/lib/messages/pendingAgentCardBridge';

export function GroupAgentChatBody({ chatId, children }: { chatId: string; children: ReactNode }) {
  const verb = useComposerVerb(chatId);
  const request = useComposerVerbRequest(chatId);
  const creating = verb === 'task' && readComposerVerbChat(chatId)?.joinable === true;
  // @@@pending-agent-card - sent: the chat is back at once with the card in place, and the creation page fades out over it.
  // It stays mounted (its draft, its error) until creating is over: done clears the verb; failed takes the card back, and
  // the page is there again with the words and the reason.
  const sent = usePendingAgentCards(creating ? chatId : null).length > 0;
  // The chat stays laid out under the page (invisible, ❌ display:none): its list keeps its place and its tail, so the card
  // shows where it belongs the frame it is sent, ❌ the list catching up a frame later.
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div className={`${creating && !sent ? 'invisible' : ''} flex min-h-0 min-w-0 flex-1 flex-col`}>
        {children}
      </div>
      {creating
        ? <div data-agent-creation-layer={chatId} className={sent ? 'gg-agent-creation-layer gg-agent-creation-leaving' : 'gg-agent-creation-layer'}><GroupAgentCreation key={`${chatId}:${request}`} chatId={chatId} /></div>
        : <ComposerVerbDock chatId={chatId} />}
    </div>
  );
}

const GroupAgentCreation = observer(function GroupAgentCreation({ chatId }: { chatId: string }) {
  const { translate } = useSessionMessages();
  const draftKey = sessionDispatchDraftKey(chatId);
  useState(() => {
    const carried = takeComposerCarry(chatId);
    if (carried) composerDrafts.set(draftKey, carried);
    return null;
  });
  return (
    <AgentCreationBlock
      testId="group-agent-creation"
      memoryKey={chatId}
      chatId={chatId}
      draftKey={draftKey}
      title={translate('groupAgent.title')}
      hint={translate('groupAgent.description')}
      lastUsedLabel={translate('groupAgent.lastUsed')}
      composer={{
        placeholder: translate('groupAgent.placeholder'),
        verb: composerVerbLook('task', { label: translate('sessionDispatch.agent'), onCancel: () => cancelComposerVerb(chatId, draftKey), testId: 'task-dispatch' }),
        agentCardChatId: chatId,
        birthChatId: chatId,
      }}
      onCreated={() => void leaveThenClose(chatId)}
    />
  );
});

/** Created: the page goes once it has faded out (it may have been created before its fade is over), ❌ cut mid-fade. */
async function leaveThenClose(chatId: string): Promise<void> {
  const layer = document.querySelector<HTMLElement>(`[data-agent-creation-layer="${CSS.escape(chatId)}"]`);
  await Promise.allSettled((layer?.getAnimations() ?? []).map((animation) => animation.finished));
  setComposerVerb(chatId, null);
}
