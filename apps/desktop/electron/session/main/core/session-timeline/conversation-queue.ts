import { getAcpRuntimeClient } from '@main/core/acp/runtime-process/host';
import { readAcpSessionState } from '@main/core/acp/session-summary-reader';
import type { SessionpageQueueAction } from '@gugu/session-core/session-record/contract';
import { CONTEXT_COMMAND } from '@gugu/session-core/acp/commands';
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
  if (sessionLife().takesMidReply(sessionId)) return requireSuccess(client.steerQueuedPrompt(target));
  await requireSuccess(client.changeQueuePromptOrder({ sessionId, ids: [prompt.id, ...prompts.filter(item => item.id !== prompt.id).map(item => item.id)] }));
  if (state.isGenerating && state.activeTurnId) await requireSuccess(client.cancelTurn({ sessionId, turnId: state.activeTurnId }));
}

/** The action names the host's waiting rows: changed there (true); none of them: the runtime's own queue (false). */
async function changedHostRows(sessionId: string, action: SessionpageQueueAction): Promise<boolean> {
  const view = sessionLife().read(sessionId);
  const hosted = new Map(view.pending.items.filter(item => waitingMessage(item)).map(item => [item.messageId, item.text]));
  const ids = action.kind === 'reorder' ? action.ids : [action.id];
  if (!ids.some(id => hosted.has(id))) return false;
  if (!ids.every(id => hosted.has(id))) throw new Error('The queue changed; reload it before reordering');
  // The turn running before the row moves: the only one send now may stop (the row may open the next one itself).
  const turnId = action.kind === 'send-now' ? await runningTurn(sessionId) : null;
  // A second window can still hold the old queue snapshot after the first insert was accepted.
  if (action.kind === 'send-now' && sessionLife().read(sessionId).pending.items.some(item =>
    item.messageId === action.id && waitingMessage(item) && item.inserted)) {
    if (view.pending.items.some(item => item.messageId === action.id && item.insertCancellationRetry)) {
      await cancelForQueuedInsert(sessionId, action.id, turnId, true);
    }
    return true;
  }
  if (!await changeHostQueue(sessionId, action, hosted)) throw new Error('The queued message already went');
  if (action.kind === 'send-now') await cancelForQueuedInsert(sessionId, action.id, turnId, false);
  return true;
}

/** A denial is already first at idle. End only the ACP turn it still waits behind.
 * A terminal has no addressable turn ID: its own idle event opens the next turn. */
export async function sendNowEndingTurn(sessionId: string, messageId: string, refusedTurn: symbol | undefined): Promise<void> {
  if (!refusedTurn) return;
  const turn = await runningTurn(sessionId);
  if (!turn || sessionLife().busyTurn(sessionId) !== refusedTurn) return;
  if (sessionLife().read(sessionId).pending.items.some(item => item.messageId === messageId && item.state === 'queued')) {
    await cancelTurn(sessionId, turn);
  }
}

/** An inserted message (Enter while the agent works, or send now): it goes into the running turn where the agent takes one
 * mid-reply; otherwise that turn is stopped and the message goes at the idle (interrupt and send). One rule for every surface.
 * The turn stopped is the one the message still waits behind, asked of the session life in the tick the stop is sent: a turn
 * that ended meanwhile has already let the message go, and the turn it opened is never stopped. */
export async function makeRoomForInsert(sessionId: string, messageId: string, turnId?: string | null): Promise<void> {
  // Read before the check: the turn the message waits behind is this one or none (the runtime ignores it once it ended).
  const turn = turnId === undefined ? await runningTurn(sessionId) : turnId;
  if (!sessionLife().insertWaitsBehindTurn(sessionId, messageId)) return;
  await cancelTurn(sessionId, turn);
}

async function cancelForQueuedInsert(sessionId: string, messageId: string, turnId: string | null, retry: boolean): Promise<void> {
  if (turnId === null || !sessionLife().insertWaitsBehindTurn(sessionId, messageId)) return;
  const client = await getAcpRuntimeClient();
  if (retry && await runningTurn(sessionId) !== turnId) return;
  const finish = sessionLife().beginInsertCancellation(sessionId, messageId, turnId, retry);
  if (!finish) return;
  let refused = false;
  try {
    const result = await client.cancelTurn({ sessionId, turnId });
    if (result.success) return;
    const failure = result.error;
    // Only protocol-level refusals of the request itself are definitive. Internal/provider errors,
    // timeouts and lost replies may arrive after cancellation already took effect.
    const refusedRequest = failure.type === 'invalid_state' || (failure.type === 'cancel_failed'
      && [-32600, -32601, -32602].some(code => code === failure.cause?.code));
    refused = refusedRequest && await runningTurn(sessionId) === turnId;
    throw new Error(JSON.stringify(failure));
  } finally {
    finish(refused);
  }
}

async function runningTurn(sessionId: string): Promise<string | null> {
  const state = await readAcpSessionState(sessionId);
  return state?.isGenerating ? state.activeTurnId : null;
}

/** Stops that turn only: a cancel that arrives after it ended stops nothing. */
async function cancelTurn(sessionId: string, turnId: string | null): Promise<void> {
  if (turnId === null) return;
  const result = await (await getAcpRuntimeClient()).cancelTurn({ sessionId, turnId });
  if (!result.success) throw new Error(typeof result.error === 'string' ? result.error : JSON.stringify(result.error));
}

function assertQueueAction(action: SessionpageQueueAction | null | undefined): void {
  if (!action || !['edit', 'delete', 'reorder', 'send-now'].includes(action.kind)) throw new Error('Unsupported queue action');
  if (action.kind === 'reorder' ? !Array.isArray(action.ids) || action.ids.some(id => typeof id !== 'string') : typeof action.id !== 'string') throw new Error('Invalid queue action');
  if (action.kind === 'edit' && (typeof action.text !== 'string' || action.queueEdit && (typeof action.queueEdit.draftText !== 'string' || typeof action.queueEdit.originalDraftText !== 'string'))) throw new Error('Invalid queue edit');
  // A waiting `/compact` is sent or deleted, and no message becomes one by an edit: what was sent after it is already in line.
  if (action.kind === 'edit' && CONTEXT_COMMAND.test(action.text)) throw new Error('queued_message_not_a_command');
}
