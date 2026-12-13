import type { QueuedPrompt, QueuedPromptEdit } from '@gugu/session-core/acp/client';
import type { SessionpageQueueAction } from '@gugu/session-core/session-record/contract';
import type { ComposerQueuedPrompt } from '@gugu/session-ui/react/components';
import { runInAction } from 'mobx';
import { sessionSendQueueOrder } from '@/lib/sessionSendQueueOrder';
import { conversationQueueText } from '@shared/core/sessions/conversation-queue-text';
import { isVisibleQueuedPrompt } from '@shared/core/sessions/visible-queued-prompt';
import type { AcpChatStore } from './acp-chat-store';
import { changeSessionQueue, sessionLifeView } from '../stores/session-life-views';
import { waitingInQueue } from '@/lib/agents/pendingSessionDeliveries';

/**
 * `AcpChatStore`'s queued prompts: the queue shown above the composer, editing an entry in the composer, deleting,
 * reordering and sending one now. The waiting messages are their host's rows; a message this computer sent while the
 * agent worked is drawn here (locked) only until its host holds it; an older runtime may still hold a queue of its own.
 * Every change goes to the host (`changeSessionQueue`), which sorts out which owner the message has. The store keeps a
 * same-named delegate for each exported function here, with its MobX annotation, so actions, computeds and `this` are
 * what they were.
 */
type QueueHost = Pick<AcpChatStore,
  | 'session' | 'runtimeSessionId' | 'draftText' | 'queuedEditDraft' | 'queueEditPending'
  | 'queuedPrompts' | 'queuedPromptEdit' | 'editQueuedPrompt'
  | 'transcriptPendingId' | '_senderInputs' | '_storedQueue' | '_queueEditTimer' | '_toastError'>;

export function queuedPrompts(store: QueueHost): ComposerQueuedPrompt[] {
  const stored = store.session ? [] : store._storedQueue.flatMap((prompt, index): ComposerQueuedPrompt[] => {
    if (!prompt.origin) throw new Error(`Stored queued prompt ${index} has no explicit origin`);
    return prompt.origin === 'communication' ? [] : [{ id: `stored:${index}`, text: prompt.text, origin: prompt.origin, locked: true }];
  });
  return [...stored, ...queuedPromptModels(store).filter((prompt): prompt is DisplayQueuedPrompt & { origin: 'manual' | 'typed' } => isVisibleQueuedPrompt(prompt)).map(prompt => ({
    id: prompt.id, text: conversationQueueText(prompt.text), origin: prompt.origin,
    ...(prompt.insertCancellationRetry ? { insertCancellationRetry: true, locked: true } : {}),
    ...(prompt.awaitingReceipt ? { awaitingReceipt: true, locked: true } : {}),
    ...(sending(store).some(input => input.id === prompt.id) ? { locked: true } : {}),
  }))];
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

type DisplayQueuedPrompt = QueuedPrompt & { awaitingReceipt?: true; insertCancellationRetry?: true };

/** The host's waiting rows, in the order they go. */
function hostedPrompts(store: QueueHost): DisplayQueuedPrompt[] {
  const view = sessionLifeView(store.runtimeSessionId);
  return (view?.pending.items ?? []).filter(row => waitingInQueue(view, row)).map(row => ({
    id: row.messageId, text: row.text, origin: 'manual' as const, createdAt: row.sentAt ?? 0, updatedAt: row.sentAt ?? 0,
    ...(row.insertCancellationRetry ? { insertCancellationRetry: true as const }
      : row.inserted ? { awaitingReceipt: true as const } : {}),
    ...(row.annotations?.length ? { annotations: [...row.annotations] } : {}),
    ...(row.queueEdit ? { queueEdit: row.queueEdit } : {}),
  }));
}

/** An input waiting behind a send also needs a place here until the transcript or the host takes it. */
function sending(store: QueueHost) {
  const hosted = sessionLifeView(store.runtimeSessionId)?.pending.items ?? [];
  return store._senderInputs.filter(input => input.queued !== undefined && input.id !== store.transcriptPendingId && input.admission !== 'rejected' && !input.failure && !hosted.some(row => row.messageId === input.id));
}

function queuedPromptModels(store: QueueHost): DisplayQueuedPrompt[] {
  return [...store.session?.sessionState.current().queuedPrompts ?? [], ...hostedPrompts(store),
    ...sending(store).map(input => ({ id: input.id, text: input.text, origin: 'manual' as const, createdAt: input.createdAt, updatedAt: input.createdAt }))];
}

function change(store: QueueHost, action: SessionpageQueueAction): Promise<boolean> {
  return changeSessionQueue(store.runtimeSessionId, action).then(() => true, (error: unknown) => {
    store._toastError('acpFailure.editQueued', error);
    return false;
  });
}

export function editQueuedPrompt(store: QueueHost, id: string, text: string, queueEdit?: QueuedPromptEdit | null): Promise<boolean> {
  return change(store, { kind: 'edit', id, text, ...(queueEdit === undefined ? {} : { queueEdit }) });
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
  void change(store, { kind: 'delete', id });
}

export function reorderQueuedPrompts(store: QueueHost, ids: string[]): void {
  const hosted = new Set(hostedPrompts(store).map(prompt => prompt.id));
  const locked = new Set(store.queuedPrompts.filter(prompt => prompt.locked).map(prompt => prompt.id));
  // A locked row (stored, or not yet held by its host) keeps its place.
  if (ids.some((id, index) => locked.has(id) && store.queuedPrompts[index]?.id !== id)) return;
  const current = store.queuedPrompts.map(prompt => prompt.id).filter(id => !locked.has(id));
  const order = sessionSendQueueOrder(current, hosted, ids.filter(id => !locked.has(id)));
  if (!order) return;
  // Each owner hears only of an order of its own that changed.
  const changed = (next: string[]) => next.some((id, index) => id !== current.filter(each => next.includes(each))[index]);
  if (changed(order.hosted)) void change(store, { kind: 'reorder', ids: order.hosted });
  if (changed(order.runtime)) void change(store, { kind: 'reorder', ids: order.runtime });
}

const inserting = new WeakMap<AcpChatStore, Set<string>>();

/** Goes now: into the running turn where the harness takes one (#6574), else that turn stops first (the host decides). */
export function sendQueuedPromptNow(store: AcpChatStore, id: string): void {
  const active = inserting.get(store) ?? new Set<string>();
  if (active.has(id) || hostedPrompts(store).some(prompt => prompt.id === id && prompt.awaitingReceipt)) return;
  inserting.set(store, active);
  active.add(id);
  void store._messageAction(id, () => changeSessionQueue(store.runtimeSessionId, { kind: 'send-now', id }))
    .finally(() => { active.delete(id); });
}
