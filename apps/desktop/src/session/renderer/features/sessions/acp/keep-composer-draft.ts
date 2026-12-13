import { reaction } from 'mobx';
import { readNativeOfflineDraft, writeNativeOfflineDraft } from '@/lib/nativeOfflineDraft';
import { state as sessionInputs } from '@/lib/outbox/kinds/sessionInput';
import { appendToDraft } from '@/store/chatContext';
import type { AcpChatStore } from './acp-chat-store';

/** The runtime echoes drafts but does not persist them. Keep the same local text as the offline timeline. */
export function keepComposerDraft(store: AcpChatStore, machine: string | null, account: string | null) {
  const own = sessionInputs();
  if (store.isTransient || !account || own.accountId !== account || !own.valid()) return;
  const id = store.runtimeSessionId;
  const kept = readNativeOfflineDraft(machine, id);
  const stop = reaction(() => store.draftText, text => {
    if (own.accountId === account && own.valid() && text !== readNativeOfflineDraft(machine, id)) {
      writeNativeOfflineDraft(machine, id, text);
    }
  });
  if (kept && kept !== store.draftText) store.setDraftText(appendToDraft(store.draftText, kept));
  return stop;
}
