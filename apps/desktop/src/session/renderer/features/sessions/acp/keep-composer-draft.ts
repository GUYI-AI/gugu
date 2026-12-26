import { reaction, runInAction } from 'mobx';
import type { RefObject } from 'react';
import { withoutInlineImages, type PromptEditorRef } from '@gugu/session-ui/react/components';
import { clearCapturedNativeDraft, moveNativeDraft, nativeDraftSnapshot, returnNativeDraft, settledNativeSeed, subscribeNativeOfflineDraft, writeNativeOfflineDraft } from '@/lib/nativeOfflineDraft';
import { state as sessionInputs } from '@/lib/outbox/kinds/sessionInput';
import { appendToDraft } from '@/store/chatDraftWrites';
import type { AcpChatStore } from './acp-chat-store';

// `closed`: its composer let go of the slot (unmounted, another account, another device).
type Binding = { account: string; machine: string | null; saved: ReturnType<typeof nativeDraftSnapshot>; closed?: boolean };
const bindings = new WeakMap<AcpChatStore, Binding>();

function projectText(store: AcpChatStore, text: string) {
  if (text !== store.draftText) store.setDraftText(text);
  store.draftAwaitingSlot = false;
}

/** The durable row is authoritative even while hidden. Only an edit, never showing a pane, publishes text. */
export function keepComposerDraft(store: AcpChatStore, machine: string | null | undefined, account: string | null) {
  const own = sessionInputs();
  if (store.isTransient || !account || own.accountId !== account || !own.valid() || machine === undefined) return;
  const id = store.runtimeSessionId;
  const previous = bindings.get(store);
  const read = () => nativeDraftSnapshot(machine, id);
  const current = () => own.accountId === account && own.valid();
  const saved = read();
  if (previous && previous.account !== account) {
    runInAction(() => { store.draftText = ''; });
  } else if (previous && previous.machine !== machine && previous.saved &&
             previous.saved === nativeDraftSnapshot(previous.machine, id) && !saved) {
    // Changing the owner corrects the address, not the version the outbox is waiting for.
    moveNativeDraft(previous.machine, machine, id, previous.saved);
  } else if (store.draftAwaitingSlot ||
             (!previous && !saved && store.draftText && !settledNativeSeed(machine, id)?.(store.draftText))) {
    writeNativeOfflineDraft(machine, id, store.draftText, store.draftSubmissionId);
  }
  const binding: Binding = { account, machine, saved: read() };
  bindings.set(store, binding);
  const project = () => {
    binding.saved = read();
    store.isSettledSeed = settledNativeSeed(machine, id);
    projectText(store, binding.saved?.text ?? '');
  };
  project();
  const unsubscribe = subscribeNativeOfflineDraft(() => {
    if (current() && read() !== binding.saved) project();
  });
  const stop = reaction(() => store.draftText, text => {
    if (current() && text !== (read()?.text ?? '')) writeNativeOfflineDraft(machine, id, text);
  });
  return () => { binding.closed = true; unsubscribe(); stop(); };
}

/** Puts words into the slot this composer holds now, also after it closed; an open composer follows its slot. */
export function draftReturn(store: AcpChatStore): (text: string) => void {
  const from = bindings.get(store), id = store.runtimeSessionId;
  return text => from ? returnNativeDraft(from.account, from.machine, id, text) : store.setDraftText(appendToDraft(store.draftText, text));
}

/**
 * Sending takes the words out of the composer at once, so whatever is typed while the send is on its way is a new draft
 * and no later acknowledgement has anything to remove. The returned function puts a failed send back where it was
 * written. While this composer still shows that slot, `attach` returns its pictures and the words go in front of the
 * draft as one edit, once any IME composition has ended. Otherwise the words go in front of what that slot holds now,
 * under the account and device the send left from; its pictures were only held by the closed composer.
 */
export function takeComposerDraft(store: AcpChatStore, editorRef: RefObject<PromptEditorRef | null>) {
  const text = store.draftText;
  const from = bindings.get(store);
  const id = store.runtimeSessionId;
  // Clearing through the saved version also marks the slot settled: an older host snapshot of these words cannot refill it.
  if (from?.saved) clearCapturedNativeDraft(from.account, from.machine, id, from.saved);
  projectText(store, '');
  editorRef.current?.clear();
  const putBack = (attach: () => void) => {
    const now = bindings.get(store), editor = editorRef.current;
    const shown = !!editor && (from ? !!now && !now.closed && now.account === from.account && now.machine === from.machine : !now);
    if (shown && editor.isComposing()) { setTimeout(() => putBack(attach), 100); return; }
    if (shown) {
      attach();
      if (text) editor.getText().trim() ? editor.insertText(text, 'start') : editor.setText(text);
    } else if (from && text) returnNativeDraft(from.account, from.machine, id, withoutInlineImages(text));
  };
  return putBack;
}
