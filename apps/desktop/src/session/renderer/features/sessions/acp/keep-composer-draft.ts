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

/** An acknowledgement targets the submitted version, not the editor that happens to be mounted. */
export function captureComposerDraft(store: AcpChatStore, editorRef: RefObject<PromptEditorRef | null>) {
  const editor = editorRef.current;
  const revision = store.draftSubmissionId;
  const sent = store.draftText;
  const binding = bindings.get(store);
  const submitted = binding?.saved ?? revision;
  const account = binding?.account ?? sessionInputs().accountId;
  const id = store.runtimeSessionId;
  // Words typed on after Enter, before the outbox accepts (often the next pinyin already composing), change the draft.
  // Only they stay: the accepted words come off its start. Any other edit keeps the whole draft.
  const keepLaterWords = () => {
    if (!sent || store.draftText.length <= sent.length || !store.draftText.startsWith(sent)) return;
    if (editor && editorRef.current === editor) editor.dropLeading(sent);
    else projectText(store, store.draftText.slice(sent.length));
  };
  return () => {
    const current = bindings.get(store);
    const target = binding ?? (current?.account === account ? current : undefined);
    if (target && (typeof submitted !== 'string' || target.saved) &&
        !clearCapturedNativeDraft(target.account, target.machine, id, submitted)) { keepLaterWords(); return; }
    if (revision === store.draftSubmissionId && current?.account === binding?.account) projectText(store, '');
    else if (current?.account === binding?.account) keepLaterWords();
    if (editor && editorRef.current === editor && !store.draftText) editor.clear();
  };
}
