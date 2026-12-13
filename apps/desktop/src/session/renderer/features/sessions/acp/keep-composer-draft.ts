import { reaction, runInAction } from 'mobx';
import type { RefObject } from 'react';
import type { PromptEditorRef } from '@gugu/session-ui/react/components';
import { clearCapturedNativeDraft, nativeDraftSnapshot, writeNativeOfflineDraft } from '@/lib/nativeOfflineDraft';
import { state as sessionInputs } from '@/lib/outbox/kinds/sessionInput';
import { appendToDraft } from '@/store/chatContext';
import type { AcpChatStore } from './acp-chat-store';

type Binding = { account: string; machine: string | null; saved: ReturnType<typeof nativeDraftSnapshot> };
const bindings = new WeakMap<AcpChatStore, Binding>();

/** Wait for ownership. A retained pane can outlive the tab and the account's outbox. */
export function keepComposerDraft(store: AcpChatStore, machine: string | null | undefined, account: string | null, shown = true) {
  const own = sessionInputs();
  if (store.isTransient || !account || own.accountId !== account || !own.valid() || machine === undefined) return;
  const id = store.runtimeSessionId;
  const previous = bindings.get(store);
  const binding = { account, machine, saved: nativeDraftSnapshot(machine, id) };
  bindings.set(store, binding);
  if (previous && previous.account !== account) {
    // Do not send a clear to the host or copy a retained editor into another account.
    runInAction(() => { store.draftText = ''; });
  }
  const stop = reaction(() => store.draftText, text => {
    if (own.accountId !== account || !own.valid()) return;
    const saved = nativeDraftSnapshot(machine, id);
    // The offline editor may have taken over the same slot while this pane was hidden.
    if (!shown && saved !== binding.saved) return;
    if (text !== (saved?.text ?? '')) writeNativeOfflineDraft(machine, id, text);
    binding.saved = nativeDraftSnapshot(machine, id);
  });
  const kept = binding.saved?.text;
  if (shown && kept && kept !== store.draftText) store.setDraftText(appendToDraft(store.draftText, kept));
  if (!kept && store.draftText) {
    writeNativeOfflineDraft(machine, id, store.draftText);
    binding.saved = nativeDraftSnapshot(machine, id);
  }
  if (previous?.account === account && previous.machine !== machine && previous.saved &&
      previous.saved === nativeDraftSnapshot(previous.machine, id) && binding.saved?.text === store.draftText) {
    writeNativeOfflineDraft(previous.machine, id, '');
  }
  return stop;
}

/** Freeze both revisions before asynchronous file delivery. The panel can reuse its ref for another conversation. */
export function captureComposerDraft(store: AcpChatStore, editorRef: RefObject<PromptEditorRef | null>) {
  const editor = editorRef.current;
  const revision = store.draftSubmissionId;
  const binding = bindings.get(store);
  const saved = binding?.saved;
  const id = store.runtimeSessionId;
  return () => {
    if (revision !== store.draftSubmissionId) return;
    if (binding && saved) clearCapturedNativeDraft(binding.account, binding.machine, id, saved);
    const current = bindings.get(store);
    if (binding?.account !== current?.account || binding?.machine !== current?.machine || saved !== current?.saved) return;
    if (editor && editorRef.current === editor) editor.clear();
    else store.setDraftText('');
  };
}
