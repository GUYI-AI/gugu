import { reaction, runInAction } from 'mobx';
import type { RefObject } from 'react';
import type { PromptEditorRef } from '@gugu/session-ui/react/components';
import { clearCapturedNativeDraft, nativeDraftSnapshot, settledNativeSeed, subscribeNativeOfflineDraft, writeNativeOfflineDraft } from '@/lib/nativeOfflineDraft';
import { state as sessionInputs } from '@/lib/outbox/kinds/sessionInput';
import type { AcpChatStore } from './acp-chat-store';

type Binding = { account: string; machine: string | null; saved: ReturnType<typeof nativeDraftSnapshot> };
const bindings = new WeakMap<AcpChatStore, Binding>();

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
  } else if (previous && previous.machine !== machine && previous.saved?.text &&
             previous.saved === nativeDraftSnapshot(previous.machine, id) && !saved) {
    // Changing the owner corrects the address, not the version the outbox is waiting for.
    writeNativeOfflineDraft(machine, id, previous.saved.text, previous.saved.version);
    writeNativeOfflineDraft(previous.machine, id, '');
  } else if (!previous && !saved && store.draftText &&
             (store.hasPendingDraft || !settledNativeSeed(machine, id)?.(store.draftText))) {
    writeNativeOfflineDraft(machine, id, store.draftText, store.draftSubmissionId);
  }
  const binding: Binding = { account, machine, saved: read() };
  bindings.set(store, binding);
  const project = () => {
    binding.saved = read();
    store.isSettledSeed = settledNativeSeed(machine, id);
    const text = binding.saved?.text ?? '';
    if (text !== store.draftText) store.setDraftText(text);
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
  const binding = bindings.get(store);
  const version = binding?.saved?.version ?? binding?.saved ?? revision;
  const account = binding?.account ?? sessionInputs().accountId;
  const id = store.runtimeSessionId;
  return () => {
    const current = bindings.get(store);
    const target = current?.account === account ? current : binding;
    if (target?.saved && !clearCapturedNativeDraft(target.account, target.machine, id, version)) return;
    if (revision === store.draftSubmissionId && current?.account === binding?.account) store.setDraftText('');
    if (editor && editorRef.current === editor && !store.draftText) editor.clear();
  };
}
