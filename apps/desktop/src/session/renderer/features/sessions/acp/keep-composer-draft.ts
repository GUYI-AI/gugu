import { reaction, runInAction } from 'mobx';
import type { RefObject } from 'react';
import type { PromptEditorRef } from '@gugu/session-ui/react/components';
import { clearCapturedNativeDraft, moveNativeDraft, nativeDraftSnapshot, settledNativeSeed, subscribeNativeOfflineDraft, writeNativeOfflineDraft } from '@/lib/nativeOfflineDraft';
import { state as sessionInputs } from '@/lib/outbox/kinds/sessionInput';
import type { AcpChatStore } from './acp-chat-store';

type Binding = { account: string; machine: string | null; saved: ReturnType<typeof nativeDraftSnapshot> };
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
  return () => { unsubscribe(); stop(); };
}

/**
 * Sending takes the words out of the composer at once, so whatever is typed while the send is on its way is a new draft
 * and no later acknowledgement has anything to remove. The returned function puts the words back in front of the draft
 * as it is then, for a send that failed; under another account it does nothing.
 */
export function takeComposerDraft(store: AcpChatStore, editorRef: RefObject<PromptEditorRef | null>) {
  const text = store.draftText;
  const binding = bindings.get(store);
  // Clearing through the saved version also marks the slot settled: an older host snapshot of these words cannot refill it.
  if (binding?.saved) clearCapturedNativeDraft(binding.account, binding.machine, store.runtimeSessionId, binding.saved);
  projectText(store, '');
  editorRef.current?.clear();
  return () => {
    if (!text || bindings.get(store)?.account !== binding?.account) return;
    const typed = store.draftText;
    store.setDraftText(typed.trim() ? `${text}\n${typed}` : text);
  };
}
