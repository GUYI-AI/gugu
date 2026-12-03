import { isDeepEqual } from '@gugu/session-shared';
import type { PromptInput, QueuedPrompt, QueuedPromptEdit } from '@gugu/session-core/acp/client';
import type { ComposerQueuedPrompt } from '@gugu/session-ui/react/components';
import { runInAction } from 'mobx';
import { deleteQueuedSessionInput, editQueuedSessionInput, reorderQueuedSessionInputs } from '@/lib/outbox/kinds/sessionInput';
import { sessionSendQueueOrder } from '@/lib/sessionSendQueueOrder';
import { conversationQueueText, editedConversationQueueText } from '@shared/core/sessions/conversation-queue-text';
import { isVisibleQueuedPrompt } from '@shared/core/sessions/visible-queued-prompt';
import type { AcpChatStore } from './acp-chat-store';
import { sendHeldInputNow } from './send-held-input-now';

/**
 * `AcpChatStore`'s queued prompts: the queue shown above the composer (the runtime's queue, the stored one while the
 * session is stopped, and this computer's unsent entries), editing an entry in the composer, deleting, reordering and
 * sending one now. The store keeps a same-named delegate for each exported function here, with its MobX annotation, so
 * actions, computeds and `this` are what they were. Calls back into the group go through the store.
 */
type QueueHost = Pick<AcpChatStore,
  | 'session' | 'runtimeSessionId' | 'draftText' | 'queuedEditDraft' | 'queueEditPending'
  | 'queuedPrompts' | 'queuedPromptEdit' | 'editQueuedPrompt'
  | '_senderInputs' | '_storedQueue' | '_queueEditTimer' | '_requireSession' | '_toastError'>;

export function queuedPrompts(store: QueueHost): ComposerQueuedPrompt[] {
  const local = queuedPromptModels(store).filter(prompt => store._senderInputs.some(input => input.id === prompt.id && input.sendQueue));
  if (!store.session) return [
    ...store._storedQueue.flatMap((prompt, index): ComposerQueuedPrompt[] => {
      if (!prompt.origin) throw new Error(`Stored queued prompt ${index} has no explicit origin`);
      return prompt.origin === 'communication' ? [] : [{
        id: `stored:${index}`, text: prompt.text, origin: prompt.origin, locked: true,
      }];
    }),
    ...local.map(prompt => ({ id: prompt.id, text: conversationQueueText(prompt.text), origin: 'manual' as const })),
  ];
  return queuedPromptModels(store).filter(isVisibleQueuedPrompt).map(
    (prompt) => ({ id: prompt.id, text: conversationQueueText(prompt.text), origin: prompt.origin })
  );
}

export function queuedPromptEdit(store: QueueHost): AcpChatStore['queuedPromptEdit'] {
  const prompt = queuedPromptModels(store).find((entry) => entry.queueEdit);
  if (!prompt?.queueEdit) return null;
  return {
    id: prompt.id,
    text: store.queuedEditDraft?.id === prompt.id ? store.queuedEditDraft.text : prompt.queueEdit.draftText,
    originalDraftText: prompt.queueEdit.originalDraftText,
    pending: store.queueEditPending,
  };
}

function queuedPromptModels(store: QueueHost): QueuedPrompt[] {
  return [...store.session?.sessionState.current().queuedPrompts ?? [],
    ...store._senderInputs.filter(input => input.sendQueue).sort((a, b) => a.sendQueue!.order - b.sendQueue!.order).map(input => ({
      id: input.id, text: input.text, origin: 'manual' as const, createdAt: input.createdAt, updatedAt: input.createdAt,
      ...(input.files ? { files: input.files } : {}), ...(input.attachments ? { attachments: input.attachments } : {}),
      ...(input.annotations ? { annotations: input.annotations } : {}),
      ...(input.sendQueue!.edit ? { queueEdit: input.sendQueue!.edit } : {}),
    }))];
}

export async function editQueuedPrompt(store: QueueHost, id: string, text: string, queueEdit?: QueuedPromptEdit | null): Promise<boolean> {
  if (store._senderInputs.some(input => input.id === id && input.sendQueue)) {
    return editQueuedSessionInput(id, text, queueEdit).catch((error: unknown) => { store._toastError('acpFailure.editQueued', error); return false; });
  }
  const session = store._requireSession('acpFailure.editQueued');
  if (!session) return false;
  const existing = session.sessionState.current().queuedPrompts.find((prompt) => prompt.id === id);
  if (!existing) return false;
  const input: PromptInput = {
    text: editedConversationQueueText(existing.text, text), hiddenContext: existing.hiddenContext, attachments: existing.attachments, files: existing.files, annotations: existing.annotations,
    ...(existing.origin ? { origin: existing.origin } : {}),
  };
  try {
    const result = await session.editQueuedPrompt(id, input, queueEdit);
    if (!result.success) store._toastError('acpFailure.editQueued', result.error);
    return result.success;
  } catch (error: unknown) {
    store._toastError('acpFailure.editQueued', error);
    return false;
  }
}

export async function beginQueuedPromptEdit(store: QueueHost, id: string): Promise<void> {
  if (store.queueEditPending || store.queuedPromptEdit) return;
  const prompt = queuedPromptModels(store).find((entry) => entry.id === id);
  if (!prompt) return;
  store.queueEditPending = true;
  try {
    await store.editQueuedPrompt(id, conversationQueueText(prompt.text), { draftText: conversationQueueText(prompt.text), originalDraftText: store.draftText });
  } finally {
    runInAction(() => { store.queueEditPending = false; });
  }
}

export function changeQueuedPromptEdit(store: QueueHost, text: string): void {
  const edit = store.queuedPromptEdit;
  if (!edit || edit.pending) return;
  store.queuedEditDraft = { id: edit.id, text };
  if (store._queueEditTimer !== null) clearTimeout(store._queueEditTimer);
  store._queueEditTimer = setTimeout(() => {
    store._queueEditTimer = null;
    const current = store.queuedPromptEdit;
    const prompt = queuedPromptModels(store).find((entry) => entry.id === edit.id);
    if (!current || current.id !== edit.id || !prompt) return;
    void store.editQueuedPrompt(edit.id, conversationQueueText(prompt.text), {
      draftText: current.text, originalDraftText: current.originalDraftText,
    });
  }, 300);
}

export async function finishQueuedPromptEdit(store: QueueHost, text: string | null): Promise<void> {
  const edit = store.queuedPromptEdit;
  if (!edit || edit.pending || (text !== null && !text.trim())) return;
  const prompt = queuedPromptModels(store).find((entry) => entry.id === edit.id);
  if (!prompt) return;
  if (store._queueEditTimer !== null) clearTimeout(store._queueEditTimer);
  store._queueEditTimer = null;
  store.queueEditPending = true;
  try {
    const saved = await store.editQueuedPrompt(edit.id, text ?? conversationQueueText(prompt.text), null);
    if (saved) runInAction(() => { store.queuedEditDraft = null; });
  } finally {
    runInAction(() => { store.queueEditPending = false; });
  }
}

export function deleteQueuedPrompt(store: QueueHost, id: string): void {
  if (store._senderInputs.some(input => input.id === id && input.sendQueue)) {
    void deleteQueuedSessionInput(id).catch((error: unknown) => store._toastError('acpFailure.editQueued', error));
    return;
  }
  const session = store._requireSession('acpFailure.editQueued');
  if (!session) return;
  void session
    .deleteQueuedPrompt(id)
    .then((result) => {
      if (!result.success) store._toastError('acpFailure.editQueued', result.error);
    })
    .catch((error: unknown) => store._toastError('acpFailure.editQueued', error));
}

export function reorderQueuedPrompts(store: QueueHost, ids: string[]): void {
  const local = store._senderInputs.filter(input => input.sendQueue).sort((a, b) => a.sendQueue!.order - b.sendQueue!.order).map(input => input.id);
  // Local unsent entries remain editable without an attached native session.
  // A host-owned reorder still needs that session, including stale/unknown ids.
  if (!store.session && (!local.length || ids.some(id => !local.includes(id)))) {
    store._requireSession('acpFailure.editQueued');
    return;
  }
  const order = sessionSendQueueOrder(store.queuedPrompts.map(prompt => prompt.id), new Set(local), ids);
  if (!order) return;
  if (!isDeepEqual(local, order.local)) {
    void reorderQueuedSessionInputs(store.runtimeSessionId, order.local).catch((error: unknown) => store._toastError('acpFailure.editQueued', error));
  }
  ids = order.host;
  if (isDeepEqual(ids, store.session?.sessionState.current().queuedPrompts.filter(isVisibleQueuedPrompt).map(prompt => prompt.id) ?? [])) return;
  const session = store._requireSession('acpFailure.editQueued');
  if (!session) return;
  const current = session.sessionState.current().queuedPrompts;
  const visibleIds = current.filter(isVisibleQueuedPrompt).map((prompt) => prompt.id);
  if (ids.length !== visibleIds.length || ids.some((id) => !visibleIds.includes(id))) {
    store._toastError('acpFailure.editQueued', new Error('Visible queue ids do not match visible prompts'));
    return;
  }
  const byId = new Map(current.map((prompt) => [prompt.id, prompt]));
  const visibleSlots = current
    .map((prompt, index) => (isVisibleQueuedPrompt(prompt) ? index : -1))
    .filter((index) => index >= 0);
  const reordered = [...current];
  visibleSlots.forEach((slot, index) => {
    const prompt = byId.get(ids[index]);
    if (!prompt) return;
    reordered[slot] = prompt;
  });
  void session
    .changeQueuePromptOrder(reordered.map((prompt) => prompt.id))
    .then((result) => {
      if (!result.success) store._toastError('acpFailure.editQueued', result.error);
    })
    .catch((error: unknown) => store._toastError('acpFailure.editQueued', error));
}

/** `steers`:这家能插话(#6574)⇒ 交给运行时插进当前回合;否则挪到队首,在跑就取消当前回合。 */
export function sendQueuedPromptNow(store: AcpChatStore, id: string, opts: { steers: boolean }): void {
  void store._messageAction(id, () => sendNow(store, id, opts.steers));
}

async function sendNow(store: AcpChatStore, id: string, steers: boolean): Promise<void> {
  if (store._senderInputs.some(input => input.id === id && input.sendQueue)) {
    await sendHeldInputNow(store, id, steers);
    return;
  }
  const session = store.session;
  if (!session) throw new Error('ACP session is not connected');
  const current = session.sessionState.current().queuedPrompts;
  if (!current.some((prompt) => prompt.id === id)) return;

  if (steers) {
    // 在不在跑由运行时当场判:这里读到的「在跑」可能已经过时,插不进就留在队首。
    const steerResult = await session.steerQueuedPrompt(id);
    if (!steerResult.success) throw steerResult.error;
    return;
  }

  const ids = [id, ...current.map((prompt) => prompt.id).filter((promptId) => promptId !== id)];
  const reorderResult = await session.changeQueuePromptOrder(ids);
  if (!reorderResult.success) throw reorderResult.error;

  if (!store.affordances.isWorking) return;
  const cancelResult = await session.cancelTurn();
  if (!cancelResult.success) throw cancelResult.error;
}
