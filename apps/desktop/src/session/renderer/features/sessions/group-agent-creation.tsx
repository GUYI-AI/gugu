import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import { readComposerVerbChat, setComposerVerb, takeComposerCarry, useComposerVerb, useComposerVerbRequest } from '@/lib/composerVerbBridge';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { composerDrafts } from './composer-drafts';
import { cancelComposerVerb, composerVerbLook, sessionDispatchDraftKey } from './composer-verb-tag';
import { ComposerVerbDock } from './session-dispatch-composer';
import { AgentCreationBlock } from './agent-creation-block';
import { onAgentCardLaunch, usePendingAgentCards } from '@/lib/messages/pendingAgentCardBridge';

export const GroupAgentChatBody = observer(function GroupAgentChatBody({ chatId, children }: { chatId: string; children: ReactNode }) {
  const verb = useComposerVerb(chatId);
  const request = useComposerVerbRequest(chatId);
  const creating = verb === 'task' && readComposerVerbChat(chatId)?.joinable === true;
  // @@@pending-agent-card - sent: the chat is back at once with the card in place, and the creation page fades out over it.
  // It stays mounted (its draft, its error) until creating is over: done clears the verb; failed takes the card back, and
  // the page is there again with the words and the reason.
  const sent = usePendingAgentCards(creating ? chatId : null).length > 0;
  const box = useRef<HTMLDivElement>(null);
  const [launched, setLaunched] = useState(false);
  // Sent: the page leaves as it was the instant send was pressed — a still copy of it fades out — ❌ showing its emptied
  // box and its suggestions again while the card is on its way. The page itself stays, hidden, until creating is over.
  const held = useRef<(() => void) | null>(null);
  useEffect(() => onAgentCardLaunch(chatId, () => {
    const layer = box.current?.querySelector<HTMLElement>(':scope > [data-agent-creation-layer]');
    if (layer) held.current = leaveAsIs(layer);
    setLaunched(true);
  }), [chatId]);
  // Creating failed (the card was taken back, the page is still here): the page is there again, with its words and reason.
  const failed = launched && creating && !sent && !composerDrafts.creating(sessionDispatchDraftKey(chatId));
  useEffect(() => { if (!creating || failed) setLaunched(false); }, [creating, failed]);
  // A copy held without a fade (reduced motion) goes before the frame the card is in place is drawn, or the page is back.
  useLayoutEffect(() => { if (sent || !launched) { held.current?.(); held.current = null; } }, [sent, launched]);
  // The chat stays laid out under the page (invisible, ❌ display:none): its list keeps its place and its tail, so the card
  // shows where it belongs the frame it is sent, ❌ the list catching up a frame later.
  return (
    <div ref={box} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div className={`${creating && !sent ? 'invisible' : ''} flex min-h-0 min-w-0 flex-1 flex-col`}>
        {children}
      </div>
      {creating
        // Hidden by display, ❌ visibility: under reduced motion every property change is a 0.01ms transition
        // (tokens.css), and a visibility one keeps the emptied page on screen for a frame or two.
        ? <div data-agent-creation-layer={chatId} data-launched={launched || undefined} className="gg-agent-creation-layer"><GroupAgentCreation key={`${chatId}:${request}`} chatId={chatId} /></div>
        : <ComposerVerbDock chatId={chatId} />}
    </div>
  );
});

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
      onCreated={() => setComposerVerb(chatId, null)}
    />
  );
});

/** A CSS time as milliseconds ("300ms", "0.3s"). */
function milliseconds(value: string): number {
  const time = value.trim();
  return time.endsWith('ms') ? parseFloat(time) : parseFloat(time) * 1000;
}

/**
 * A still copy of the page as it is now, over it, fading out over --dur-slow on --ease; gone when its fade is over. Under
 * reduced motion it does not fade: it stays as it is until the card is in place, then goes (the returned release), ❌ gone
 * at once — that left a blank frame or two between the page and the chat with its card.
 */
function leaveAsIs(layer: HTMLElement): (() => void) | null {
  const still = layer.cloneNode(true) as HTMLElement;
  still.removeAttribute('data-agent-creation-layer');
  for (const node of [still, ...still.querySelectorAll<HTMLElement>('[data-testid],[id]')]) { node.removeAttribute('data-testid'); node.removeAttribute('id'); }
  still.setAttribute('aria-hidden', 'true');
  still.inert = true;
  still.classList.add('gg-agent-creation-leaving');
  layer.after(still);
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return () => still.remove();
  // The chat's own box lies where the copy's box is: its placeholder waits for the copy to go, ❌ two lines of words in one place.
  const box = layer.parentElement;
  box?.setAttribute('data-agent-launching', '');
  const style = getComputedStyle(still);
  const fade = still.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: milliseconds(style.getPropertyValue('--dur-slow')), easing: style.getPropertyValue('--ease').trim(), fill: 'forwards',
  });
  void fade.finished.finally(() => { still.remove(); box?.removeAttribute('data-agent-launching'); });
  return null;
}
