import { attachmentRefSchema } from '@gugu/session-core/acp/client';
import { attachmentPromptText } from '@gugu/core/shared/attachmentFolderLine';
import { runInAction } from 'mobx';
import { changeRejectedSessionInput, queuedSessionInputs } from '@/lib/outbox/kinds/sessionInput';
import type { AcpChatStore, AcpPromptAttachment } from './acp-chat-store';

/**
 * `AcpChatStore`'s edit / revert group: editing an earlier user message and reverting the conversation to it.
 * The store keeps a same-named delegate for each function here, with its MobX annotation, so actions, computeds and
 * `this` are what they were. Calls back into the group go through the store, as they did through `this`.
 */
type EditHost = Pick<AcpChatStore,
  | 'session' | 'chatState' | 'runtimeSessionId' | 'affordances' | 'runningBackgroundTaskIds'
  | 'reverting' | 'messageEdit' | 'draftText'
  | 'canRevertHistory' | 'canRevertMessage' | 'canRestoreFiles' | 'isRejectedInput' | 'revertMessage'
  | 'submitPrompt' | 'setDraftText'
  | '_historyGeneration' | '_readRevertedHistory' | '_syncMessageCount' | '_messageAction' | '_toastError'>;

function revertMessageItem(store: EditHost, itemId: string) {
  return store.chatState.transcript.state.committedTurns.flatMap((turn) => turn.items)
    .find((item) => item.kind === 'message' && item.role === 'user' && item.id === itemId);
}

export function canRevertHistory(store: EditHost): boolean {
  return !!store.session && store.session.config.current().canRevert && !store.reverting && !store.affordances.isBusy
    && store.session.sessionState.current().lifecycle === 'ready'
    && !store.affordances.hasPendingPermission && !(store.runningBackgroundTaskIds?.length)
    && !store.session.sessionState.current().queuedPrompts.length;
}

export function canRevertMessage(store: EditHost, itemId: string): boolean {
  if (store.isRejectedInput(itemId)) return true;
  const item = revertMessageItem(store, itemId);
  return store.canRevertHistory && item?.kind === 'message' && !!item.revertAnchor;
}

export function beginMessageEdit(store: EditHost, itemId: string): void {
  const input = queuedSessionInputs(store.runtimeSessionId).find(input => input.id === itemId && input.admission === 'rejected');
  if (input) { store.messageEdit = { itemId, text: input.text }; return; }
  const item = revertMessageItem(store, itemId);
  if (!store.canRevertMessage(itemId) || item?.kind !== 'message') return;
  store.messageEdit = { itemId, text: item.text };
}

export function changeMessageEdit(store: EditHost, itemId: string, text: string): void {
  if (store.messageEdit?.itemId === itemId && !store.reverting) store.messageEdit = { ...store.messageEdit, text };
}

/** Whether reverting to this message can also restore the files changed from it on (the provider says so per message). */
export function canRestoreFiles(store: EditHost, itemId: string): boolean {
  const item = revertMessageItem(store, itemId);
  return item?.kind === 'message' && item.revertFiles === true;
}

export function changeMessageEditRestoreFiles(store: EditHost, itemId: string, restoreFiles: boolean): void {
  if (store.messageEdit?.itemId === itemId && !store.reverting) store.messageEdit = { ...store.messageEdit, restoreFiles };
}

export function cancelMessageEdit(store: EditHost, itemId: string): void {
  if (store.messageEdit?.itemId === itemId && !store.reverting) store.messageEdit = null;
}

export async function sendMessageEdit(store: EditHost, itemId: string): Promise<void> {
  const edit = store.messageEdit;
  if (edit?.itemId === itemId && edit.text.trim() && store.isRejectedInput(itemId) && !store.reverting) {
    store.reverting = true;
    try {
      await store._messageAction(itemId, async () => {
        await changeRejectedSessionInput(itemId, { kind: 'edit', text: edit.text });
        runInAction(() => { store.messageEdit = null; });
        await changeRejectedSessionInput(itemId, { kind: 'retry' });
      });
    } finally { runInAction(() => { store.reverting = false; }); }
    return;
  }
  const item = revertMessageItem(store, itemId);
  if (!edit || edit.itemId !== itemId || !edit.text.trim() || item?.kind !== 'message' || !store.canRevertMessage(itemId)) return;
  // Validate and retain the original immutable image references before truncating history.
  let attachments: AcpPromptAttachment[];
  try {
    attachments = (item.attachments ?? []).map((attachment) => ({ ref: { type: 'attachment', ...attachmentRefSchema.parse(attachment) } }));
  } catch (error) { store._toastError('acpFailure.attachment', error); return; }
  const session = store.session;
  if (!await store.revertMessage(itemId, false, edit.restoreFiles === true && store.canRestoreFiles(itemId)) || store.session !== session) return;
  runInAction(() => { store.messageEdit = null; });
  // History is already cut back: a send that fails keeps the edited words in the draft. Its comments go again with it, and
  // its files with the lines their agent reads (a transcript keeps only what it shows of them).
  const files = item.files?.map(file => ({ ...file, promptText: attachmentPromptText(file) }));
  await store.submitPrompt(edit.text, attachments, files, undefined, item.annotations).catch(() => store.setDraftText([edit.text, store.draftText].filter(Boolean).join('\n')));
}

/** Defaults (`restoreDraft = true`, `restoreFiles = false`) are on the store's `revertMessage`. */
export async function revertMessage(store: EditHost, itemId: string, restoreDraft: boolean, restoreFiles: boolean): Promise<boolean> {
  const item = revertMessageItem(store, itemId);
  const session = store.session;
  if (!session || item?.kind !== 'message' || !item.revertAnchor || !store.canRevertMessage(itemId)) return false;
  const draftBefore = store.draftText;
  const generation = ++store._historyGeneration;
  runInAction(() => { store.reverting = true; });
  try {
    const result = await session.revertSession(item.revertAnchor, restoreFiles);
    if (!result.success) { store._toastError('acpFailure.revert', result.error); return false; }
    if (store.session !== session || generation !== store._historyGeneration) return false;
    if (!await store._readRevertedHistory(generation, session)) return false;
    runInAction(() => {
      store.chatState.session.setPendingPrompt(null);
      if (restoreDraft && store.draftText === draftBefore) store.setDraftText(item.text);
      store._syncMessageCount();
    });
    return true;
  } catch (error) { store._toastError('acpFailure.revert', error); return false; }
  finally { runInAction(() => { store.reverting = false; }); }
}
