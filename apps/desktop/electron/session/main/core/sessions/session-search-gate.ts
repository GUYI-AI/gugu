import { userIdFromSupabaseAccessToken } from '@gugu/core';
import { createBearerSupabaseClient } from '@gugu/core/cloud/bearerSupabaseClient';
import { mapWithConcurrency } from '@gugu/core/shared/mapWithConcurrency';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { isOwnerTypedInput } from '@gugu/session-core/session-record/personal-conversation';
import { currentAccountAccessToken } from '../apps/account-token';
import { readActiveTurn } from './session-activity-source';

/** What the check needs from outside: the running turn, who is signed in here, and who sent a chat message. */
export interface OwnerAskedReads {
  /** null: no turn running; undefined: the runtime could not be read. */
  activeTurn(sessionId: string): Promise<TranscriptTurn | null | undefined>;
  /** The account signed in on this machine: the owner of its sessions. null: nobody is. */
  owner(): Promise<string | null>;
  /** The sender of one chat message, as the server reads it for `owner`; null: no such message they can read. */
  senderOf(owner: string, messageId: string): Promise<string | null>;
}

/**
 * session_search answers only when every message the session is acting on now is its owner's own: one they typed in
 * the session page (`isOwnerTypedInput`), or a chat message whose sender the server reads as them. Decided by
 * message, never by turn (personal-conversation.ts @@@no-turn-ownership): who opened a turn is not a fact anything can
 * rely on, a turn holds several messages, so a single message from anyone else refuses it. Nothing the agent passes is
 * read. Every step that cannot be read refuses too, and says which step it was. The senders are read side by side;
 * the steps are still judged in the turn's order, so the refusal names the first step that fails.
 */
export async function assertOwnerAsked(sessionId: string, reads: OwnerAskedReads): Promise<void> {
  // Read together, judged in order: the turn's outcome (a failure included) before the owner's, whichever came first.
  const [turnRead, ownerRead] = await Promise.allSettled([reads.activeTurn(sessionId), reads.owner()]);
  if (turnRead.status === 'rejected') throw turnRead.reason;
  const turn = turnRead.value;
  if (turn === undefined) refuse('this session\'s runtime could not be read, so who asked is unknown');
  if (!turn) refuse('no turn of this session is running, so who asked is unknown');
  if (ownerRead.status === 'rejected') throw ownerRead.reason;
  const owner = ownerRead.value;
  if (!owner) refuse('nobody is signed in on this machine, so its owner is unknown');
  const messages = turn.items.flatMap(item => item.kind === 'message' && item.role === 'user' ? [item] : []);
  if (!messages.length) refuse('this turn holds no message, so who asked is unknown');
  const steps = ownerAskedSteps(messages);
  const ids = steps.flatMap(step => 'messageId' in step ? [step.messageId] : []);
  const senders = await mapWithConcurrency(ids, id => reads.senderOf(owner, id).then(
    sender => ({ sender }), (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) })));
  let read = 0;
  for (const step of steps) {
    if ('refusal' in step) refuse(step.refusal);
    const id = step.messageId;
    const answer = senders[read++]!;
    if ('error' in answer) refuse(`the sender of message msg:${id} could not be read (${answer.error})`);
    if (answer.sender !== owner) refuse(`message msg:${id} of this turn was sent by someone other than your owner`);
  }
}

/** The turn's messages as steps in order: a chat message whose sender the server must name, or a refusal; none after one. */
function ownerAskedSteps(messages: TranscriptTurn['items']): ({ messageId: string } | { refusal: string })[] {
  const steps: ({ messageId: string } | { refusal: string })[] = [];
  for (const message of messages) {
    if (message.kind !== 'message') continue;
    const segments = readDeliveryEnvelope(message.text)?.segments ?? [];
    if (!segments.length) {
      if (isOwnerTypedInput(message)) continue;
      return [...steps, { refusal: `a message of this turn was not typed by your owner in this session (origin ${String(message._meta?.guguOrigin ?? 'unrecorded')})` }];
    }
    // An envelope is checked whatever its origin: a human DM is queued as 'manual' (inject-prompt.ts promptOrigin; only an
    // agent's owner can open one with it), and the sender it names is only what the envelope says. The server says who sent it.
    for (const { facts } of segments) {
      if (facts?.route !== 'chat' || !facts.messageId) {
        return [...steps, { refusal: `a message of this turn came by ${String(facts?.route ?? 'an unknown route')}, not from your owner in a chat` }];
      }
      steps.push({ messageId: facts.messageId.replace(/^msg:/, '') });
    }
  }
  return steps;
}

function refuse(why: string): never {
  throw new Error(`session_search: ${why}. It answers only when every message of this turn is your owner's own.`);
}

/** The live reads: the runtime's running turn, this machine's signed-in account, and the server's chat.messages_by_id_as. */
export const liveOwnerAskedReads: OwnerAskedReads = {
  activeTurn: readActiveTurn,
  async owner() {
    const token = await currentAccountAccessToken();
    return token ? userIdFromSupabaseAccessToken(token) : null;
  },
  async senderOf(owner, messageId) {
    const token = await currentAccountAccessToken();
    if (!token) throw new Error('not signed in');
    const { data, error } = await createBearerSupabaseClient(token, 'chat').rpc('messages_by_id_as', { p_as: owner, p_id: messageId });
    if (error) throw new Error(error.message);
    return ((data as { sender_user_id: string | null }[] | null) ?? [])[0]?.sender_user_id ?? null;
  },
};
