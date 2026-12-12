import { productTourTaskCancelled, productTourTaskCreated, readProductTourTask, useProductTourTask } from '@/lib/productTourTask';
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
  const cards = usePendingAgentCards(creating ? chatId : null);
  const sent = cards.length > 0;
  const box = useRef<HTMLDivElement>(null);
  const [launched, setLaunched] = useState(false);
  // Sent: the page leaves as it was the instant send was pressed — a still copy of it goes — ❌ showing its emptied box and
  // its suggestions again while the card is on its way. The page itself stays, hidden, until creating is over.
  const still = useRef<HTMLElement | null>(null);
  useEffect(() => onAgentCardLaunch(chatId, () => {
    const layer = box.current?.querySelector<HTMLElement>(':scope > [data-agent-creation-layer]');
    if (layer) still.current = leaveAsIs(layer);
    setLaunched(true);
  }), [chatId]);
  // Creating failed (the card was taken back, the page is still here): the page is there again, with its words and reason.
  const failed = launched && creating && !sent && !composerDrafts.creating(sessionDispatchDraftKey(chatId));
  useEffect(() => { if (!creating || failed) setLaunched(false); }, [creating, failed]);
  // The card is in place (this commit draws it): it is never under the copy — opaque from its first frame, as every message
  // is. Under reduced motion the copy goes now, with nothing in between; otherwise its fade goes on around the card.
  useLayoutEffect(() => {
    const copy = still.current;
    if (!copy || (launched && !sent)) return;
    still.current = null;
    if (!sent || reducedMotion()) { copy.remove(); return; }
    if (box.current) clearAroundCard(copy, box.current, cards.map((c) => c.id));
  }, [sent, launched, cards]);
  return (
    <div ref={box} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div inert={creating && !sent} aria-hidden={creating && !sent ? true : undefined} className="isolate flex min-h-0 min-w-0 flex-1 flex-col">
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
  const tourTask = useProductTourTask(chatId);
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
        verb: composerVerbLook('task', {
          label: translate('sessionDispatch.agent'), testId: 'task-dispatch',
          onCancel: () => { cancelComposerVerb(chatId, draftKey); if (tourTask) productTourTaskCancelled(chatId); },
        }),
        agentCardChatId: chatId,
        birthChatId: chatId,
        tourTask,
      }}
      onCreated={({ cardId, sessionId }) => {
        setComposerVerb(chatId, null);
        if (tourTask && readProductTourTask(chatId) === tourTask) productTourTaskCreated(chatId, cardId ? { cardId, sessionId } : undefined);
      }}
    />
  );
});

/** A CSS time as milliseconds ("300ms", "0.3s"). */
function milliseconds(value: string): number {
  const time = value.trim();
  return time.endsWith('ms') ? parseFloat(time) : parseFloat(time) * 1000;
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A still copy of the page as it is now, over it. It fades out over --dur-slow on --ease and is gone when its fade is over;
 * under reduced motion it does not fade and the caller takes it away once the card is in place (❌ at once, which left a
 * frame or two with neither the page nor the card).
 */
function leaveAsIs(layer: HTMLElement): HTMLElement {
  const still = layer.cloneNode(true) as HTMLElement;
  still.removeAttribute('data-agent-creation-layer');
  for (const node of [still, ...still.querySelectorAll<HTMLElement>('[data-testid],[id]')]) { node.removeAttribute('data-testid'); node.removeAttribute('id'); }
  still.setAttribute('aria-hidden', 'true');
  still.inert = true;
  still.classList.add('gg-agent-creation-leaving');
  layer.after(still);
  if (reducedMotion()) return still;
  // The chat's own box lies where the copy's box is: its placeholder waits for the copy to go, ❌ two lines of words in one place.
  const box = layer.parentElement;
  box?.setAttribute('data-agent-launching', '');
  const style = getComputedStyle(still);
  const fade = still.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: milliseconds(style.getPropertyValue('--dur-slow')), easing: style.getPropertyValue('--ease').trim(), fill: 'forwards',
  });
  void fade.finished.finally(() => { still.remove(); box?.removeAttribute('data-agent-launching'); });
  return still;
}

/**
 * Cut the card's place (with room for its halo) out of the fading copy — the moment the list has drawn the card, which can
 * be a commit after this one (a mutation callback runs before that frame is painted).
 */
const CARD_HALO_ROOM = 10;
function clearAroundCard(copy: HTMLElement, chat: HTMLElement, ids: string[]) {
  const find = () => ids.map((id) => chat.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(id)}"] [data-testid="composer-card"]`)).find(Boolean);
  const cut = (card: HTMLElement) => {
    const outer = copy.getBoundingClientRect();
    const hole = card.getBoundingClientRect();
    const x = hole.left - outer.left - CARD_HALO_ROOM, y = hole.top - outer.top - CARD_HALO_ROOM;
    const w = hole.width + 2 * CARD_HALO_ROOM, h = hole.height + 2 * CARD_HALO_ROOM;
    copy.style.clipPath = `path(evenodd, "M0 0H${outer.width}V${outer.height}H0Z M${x} ${y}h${w}v${h}h${-w}Z")`;
  };
  const card = find();
  if (card) { cut(card); return; }
  const watch = new MutationObserver(() => {
    if (!copy.isConnected) { watch.disconnect(); return; }
    const drawn = find();
    if (drawn) { watch.disconnect(); cut(drawn); }
  });
  watch.observe(chat, { childList: true, subtree: true });
}
