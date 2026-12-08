import { getAcpRuntimeClient } from '@main/core/acp/runtime-process/host';
import { readAcpSessionState } from '@main/core/acp/session-summary-reader';
import type { SessionpageQueueAction } from '@gugu/session-core/session-record/contract';
import { isVisibleQueuedPrompt } from '@shared/core/sessions/visible-queued-prompt';
import { editedConversationQueueText } from '@shared/core/sessions/conversation-queue-text';
import { sessionLife } from '@main/core/sessions/session-life';
import { waitingMessage } from '@shared/core/sessions/session-life';

/** The person's waiting messages the host holds (`waitingMessage`): changed in place; send now inserts one (it goes next;
 * one the person's stop held lets the stop go: session-life starts for it). */
async function changeHostQueue(sessionId: string, action: SessionpageQueueAction, hosted: ReadonlyMap<string, string>): Promise<boolean> {
  const life = sessionLife();
  if (action.kind === 'reorder') return life.reviseQueued(sessionId, { kind: 'order', messageIds: action.ids });
  if (action.kind === 'delete') { await life.discardRow(sessionId, action.id); return true; }
  if (action.kind === 'send-now') return life.reviseQueued(sessionId, { kind: 'insert', messageId: action.id });
  if (!action.text.trim()) throw new Error('The queued message is empty');
  return life.reviseQueued(sessionId, { kind: 'text', messageId: action.id, text: editedConversationQueueText(hosted.get(action.id)!, action.text), queueEdit: action.queueEdit ?? null });
}

/** The timeline is account-scoped. A waiting message is the host's row; what an older runtime still queues stays there. */
export async function changeConversationQueue(sessionId: string, action: SessionpageQueueAction): Promise<void> {
  assertQueueAction(action);
  if (await changedHostRows(sessionId, action)) return;
  const state = await readAcpSessionState(sessionId);
  if (!state) throw new Error('The session has no live queue');
  const client = await getAcpRuntimeClient();
  const prompts = state.queuedPrompts;
  const requireSuccess = (result: Promise<{ success: boolean; error?: unknown }>) => result.then(({ success, error }) => {
    if (!success) throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
  });
  if (action.kind === 'reorder') {
    const visible = prompts.filter(isVisibleQueuedPrompt);
    if (action.ids.length !== visible.length || new Set(action.ids).size !== visible.length || action.ids.some(id => !visible.some(prompt => prompt.id === id)))
      throw new Error('The queue changed; reload it before reordering');
    let index = 0;
    const ids = prompts.map(prompt => isVisibleQueuedPrompt(prompt) ? action.ids[index++] : prompt.id);
    return requireSuccess(client.changeQueuePromptOrder({ sessionId, ids }));
  }
  const prompt = prompts.find(item => item.id === action.id && isVisibleQueuedPrompt(item));
  if (!prompt) throw new Error('The queued message is no longer available');
  if (action.kind === 'edit') {
    if (!action.text.trim()) throw new Error('The queued message is empty');
    return requireSuccess(client.editQueuedPrompt({ sessionId, id: prompt.id, input: { text: editedConversationQueueText(prompt.text, action.text), hiddenContext: prompt.hiddenContext, attachments: prompt.attachments, annotations: prompt.annotations, origin: prompt.origin }, queueEdit: action.queueEdit ?? null }));
  }
  const target = { sessionId, id: prompt.id };
  if (action.kind === 'delete') return requireSuccess(client.deleteQueuedPrompt(target));
  if (action.steers) return requireSuccess(client.steerQueuedPrompt(target));
  await requireSuccess(client.changeQueuePromptOrder({ sessionId, ids: [prompt.id, ...prompts.filter(item => item.id !== prompt.id).map(item => item.id)] }));
  if (state.isGenerating) await requireSuccess(client.cancelTurn({ sessionId }));
}

/** The action names the host's waiting rows: changed there (true); none of them: the runtime's own queue (false). */
async function changedHostRows(sessionId: string, action: SessionpageQueueAction): Promise<boolean> {
  const view = sessionLife().read(sessionId);
  const hosted = new Map(view.pending.items.filter(item => waitingMessage(item, view.hold)).map(item => [item.messageId, item.text]));
  const ids = action.kind === 'reorder' ? action.ids : [action.id];
  if (!ids.some(id => hosted.has(id))) return false;
  if (!ids.every(id => hosted.has(id))) throw new Error('The queue changed; reload it before reordering');
  if (!await changeHostQueue(sessionId, action, hosted)) throw new Error('The queued message already went');
  if (action.kind === 'send-now' && !action.steers) await cancelWorkingTurn(sessionId);
  return true;
}

/** The person's own waiting message goes now: first in the queue, and a working turn ends so it opens the next one. */
export async function sendNowEndingTurn(sessionId: string, messageId: string): Promise<void> {
  sessionLife().reviseQueued(sessionId, { kind: 'insert', messageId });
  await cancelWorkingTurn(sessionId);
}

/** Send now on an agent that takes nothing mid-reply: its turn ends, and the inserted message goes at that idle. */
async function cancelWorkingTurn(sessionId: string): Promise<void> {
  if (!(await readAcpSessionState(sessionId))?.isGenerating) return;
  const result = await (await getAcpRuntimeClient()).cancelTurn({ sessionId });
  if (!result.success) throw new Error(typeof result.error === 'string' ? result.error : JSON.stringify(result.error));
}

function assertQueueAction(action: SessionpageQueueAction | null | undefined): void {
  if (!action || !['edit', 'delete', 'reorder', 'send-now'].includes(action.kind)) throw new Error('Unsupported queue action');
  if (action.kind === 'reorder' ? !Array.isArray(action.ids) || action.ids.some(id => typeof id !== 'string') : typeof action.id !== 'string') throw new Error('Invalid queue action');
  if (action.kind === 'edit' && (typeof action.text !== 'string' || action.queueEdit && (typeof action.queueEdit.draftText !== 'string' || typeof action.queueEdit.originalDraftText !== 'string'))) throw new Error('Invalid queue edit');
}
