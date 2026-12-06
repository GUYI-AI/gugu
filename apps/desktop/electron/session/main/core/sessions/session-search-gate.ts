import { userIdFromSupabaseAccessToken } from '@gugu/core';
import { createBearerSupabaseClient } from '@gugu/core/cloud/bearerSupabaseClient';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import type { TranscriptTurn } from '@gugu/session-core/acp';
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
 * the session page (no envelope, `_meta.guguOrigin` 'manual'), or a chat message whose sender the server reads as them. Decided by
 * message, never by turn (personal-conversation.ts @@@no-turn-ownership): who opened a turn is not a fact anything can
 * rely on, a turn holds several messages, so a single message from anyone else refuses it. Nothing the agent passes is
 * read. Every step that cannot be read refuses too, and says which step it was.
 */
export async function assertOwnerAsked(sessionId: string, reads: OwnerAskedReads): Promise<void> {
  const turn = await reads.activeTurn(sessionId);
  if (turn === undefined) refuse('this session\'s runtime could not be read, so who asked is unknown');
  if (!turn) refuse('no turn of this session is running, so who asked is unknown');
  const owner = await reads.owner();
  if (!owner) refuse('nobody is signed in on this machine, so its owner is unknown');
  const messages = turn.items.flatMap(item => item.kind === 'message' && item.role === 'user' ? [item] : []);
  if (!messages.length) refuse('this turn holds no message, so who asked is unknown');
  for (const message of messages) {
    const segments = readDeliveryEnvelope(message.text)?.segments ?? [];
    // No envelope: typed in this session's page by the person signed in here (origin 'manual'), and nothing else.
    if (!segments.length) {
      const origin = message._meta?.guguOrigin;
      if (origin === 'manual') continue;
      refuse(`a message of this turn was not typed by your owner in this session (origin ${String(origin ?? 'unrecorded')})`);
    }
    // An envelope is checked whatever its origin: a person's direct message is queued as 'manual' too (inject-prompt.ts
    // promptOrigin), and the sender it names is only what the envelope says. The server says who sent it.
    for (const { facts } of segments) {
      if (facts?.route !== 'chat' || !facts.messageId) refuse(`a message of this turn came by ${String(facts?.route ?? 'an unknown route')}, not from your owner in a chat`);
      const id = facts.messageId.replace(/^msg:/, '');
      const sender: string | null = await reads.senderOf(owner, id).catch((error: unknown) =>
        refuse(`the sender of message msg:${id} could not be read (${error instanceof Error ? error.message : String(error)})`));
      if (sender !== owner) refuse(`message msg:${id} of this turn was sent by someone other than your owner`);
    }
  }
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
