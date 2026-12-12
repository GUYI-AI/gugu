import { parseConversationLink } from '@gugu/core/shared/ui/guguLink';
import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import { isGuguServer } from '../acp/models/turns/opened-outputs';
import { catalogCall, type McpToolCall, type ToolCallItem } from '../acp/models/turns/tool-calls';
import { readDeliveryEnvelope, type DeliveryReadFacts } from '@gugu/core/local/agent/deliveryEnvelope';
import { sendReceipt } from './send-receipt';
import { asRecord, parseJson } from './sources/shared';

export type ReplyProcess = { thinkingMs: number; thoughts: number; tools: number; commands: number };

/** A row of a turn as its calls and messages: a tool group opened, anything else itself. */
export function rowItems(row: TranscriptItem): TranscriptItem[] {
  return row.kind === 'tool-group' ? row.children.flatMap(rowItems) : [row];
}

export function replyItems(turn: TranscriptTurn): TranscriptItem[] {
  return turn.items.flatMap(rowItems);
}

/**
 * A turn's items (`replyItems`) and, by item id, the input before each: the delivery the agent was answering when it
 * made that call, never a later steered input. One walk of the turn for every send in it.
 */
export type TurnInputs = { items: TranscriptItem[]; before: ReadonlyMap<string, TranscriptItem | undefined>; last: TranscriptItem | undefined };

export function turnInputs(turn: TranscriptTurn): TurnInputs {
  const items = replyItems(turn), before = new Map<string, TranscriptItem | undefined>();
  let last: TranscriptItem | undefined;
  for (const item of items) {
    before.set(item.id, last);
    if (item.kind === 'message' && item.role === 'user') last = item;
  }
  return { items, before, last };
}

export function replySource(turn: TranscriptTurn, batchOwnerId?: string, options: { includeThreads?: boolean } = {}): DeliveryReadFacts | null {
  const input = turn.items.filter(item => item.kind === 'message' && item.role === 'user').at(-1);
  if (input?.kind !== 'message') return null;
  return replySourceText(input.text, batchOwnerId, options);
}

function replySourceText(text: string, batchOwnerId?: string, options: { includeThreads?: boolean } = {}): DeliveryReadFacts | null {
  const envelope = readDeliveryEnvelope(text);
  const segments = envelope?.segments ?? [];
  const sameOwnerBatch = batchOwnerId && segments.every(segment => segment.facts?.route === 'chat'
    && segment.facts.fromId === `user:${batchOwnerId}` && segment.facts.chat === segments[0]?.facts?.chat
    && !segment.facts.thread && !segment.facts.whisperTo);
  const facts = segments.length === 1 || sameOwnerBatch ? segments.at(-1)?.facts : null;
  return facts?.route === 'chat' && facts.messageId && facts.chat && (options.includeThreads || !facts.thread) && !facts.whisperTo ? facts : null;
}

export function sourceChatMatches(facts: DeliveryReadFacts, chatId: unknown): boolean {
  if (chatId === facts.chat) return true;
  const source = facts.sourceLink ? parseConversationLink(facts.sourceLink) : null;
  return source?.messageId !== undefined && source.messageId === facts.messageId?.replace(/^msg:/, '').toLowerCase()
    && source.chatId === chatId;
}

/** Gugu's sends that may carry a file: message_send, and message_send_file, its old name (the gugu MCP's before 11-16, the phone runtime's before 12-06). */
export const FILE_SEND_TOOLS: ReadonlySet<string> = new Set(['message_send', 'message_send_file']);

function isRootGuguTool(item: ToolCallItem, tool: string): item is McpToolCall {
  return item.kind === 'mcp-tool-call' && item.tool === tool && isGuguServer(item.server) && !item.parentToolCallId;
}

// @@@send-read-once — reuse parsed fields across transcript rebuilds until the running call changes them.
const rootSends = new WeakMap<object, { tool: string; input: string | undefined; output: string | undefined; root: boolean }>();
const sentArgs = new WeakMap<object, { tool: string; input: string | undefined; args: Record<string, unknown> | null }>();

function isRootSend(item: ToolCallItem): item is McpToolCall {
  if (item.kind !== 'mcp-tool-call' || !isGuguServer(item.server) || item.parentToolCallId) return false;
  const output = item.rawOutput || item.outputText;
  const kept = rootSends.get(item);
  if (kept && kept.tool === item.tool && kept.input === item.rawInput && kept.output === output) return kept.root;
  // A file send already has a file card and caption (sentAttachmentsOf).
  const root = sendReceipt(output)?.delivery !== 'owner-native'
    && ['message_send', 'widget_send'].includes(catalogCall(item.tool, item.rawInput)?.tool ?? item.tool)
    && !carriesFile(item.rawInput);
  rootSends.set(item, { tool: item.tool, input: item.rawInput, output, root });
  return root;
}

function carriesFile(input: string | undefined): boolean {
  const args = parseJson(input ?? '');
  return Boolean(args?.file || args?.file_path || args?.files);
}

// Readers share the parsed input cached for this call; they must not mutate it.
function sendArgs(item: McpToolCall): Readonly<Record<string, unknown>> | null {
  const kept = sentArgs.get(item);
  if (kept && kept.tool === item.tool && kept.input === item.rawInput) return kept.args;
  const nested = catalogCall(item.tool, item.rawInput)?.args;
  const args = nested == null ? parseJson(item.rawInput ?? '') : asRecord(nested);
  sentArgs.set(item, { tool: item.tool, input: item.rawInput, args });
  return args;
}

/** Where an agent's own send went, as the session timeline names it. */
export type AgentSendTarget =
  | {
      kind: 'chat';
      /** Canonical conversation ID from the send or its source link; otherwise the host resolves `chatId`. */
      conversationId: string | null;
      /** The send's original address, for the host to resolve when there is no canonical source link. */
      chatId?: string;
      /** The thread this session is bound to: a send to the delivery's own chat lands there (the server, not the agent, picks it). */
      threadRootId: string | null;
      whisper: boolean;
      /**
       * A send back into the private chat it was answering: the other person in it, by name. The host's name for a
       * private chat is the agent's own from the owner's side, so 「发到 Claude 1」 would read as sent to itself.
       */
      peer?: string;
      recipientUserId?: string;
    }
  | { kind: 'session'; count: number };

export type AgentSend = { text: string; to: AgentSendTarget };

const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The delivery that the agent was answering when it made this call: the last input before it in the turn. */
function inputFactsBefore(inputs: TurnInputs, item: TranscriptItem): DeliveryReadFacts | null {
  const input = inputs.before.has(item.id) ? inputs.before.get(item.id) : inputs.last;
  if (input?.kind !== 'message') return null;
  const facts = readDeliveryEnvelope(input.text)?.segments.at(-1)?.facts;
  return facts?.route === 'chat' ? facts : null;
}

function deliveredChatId(item: TranscriptItem): string | null {
  return item.kind === 'mcp-tool-call' && item.status === 'done' ? sentMessageReceipt(item)?.chatId ?? null : null;
}

function sentConversationId(args: Record<string, unknown>, delivered: string | null | undefined, facts: DeliveryReadFacts | null): string | null {
  const linked = delivered ?? (facts && facts.sourceLink ? parseConversationLink(facts.sourceLink)?.chatId ?? null : null);
  return linked ?? (typeof args.chat_id === 'string' && CONVERSATION_ID.test(args.chat_id) ? args.chat_id.toLowerCase() : null);
}

function sendRecipient(args: Record<string, unknown>, facts: DeliveryReadFacts | null): { peer: string; recipientUserId: string | undefined } {
  const peer = facts && facts.chatKind === 'dm' && facts.from ? facts.from.replace(/\s*[(（][^()（）]*[)）]\s*$/, '').trim() : '';
  const recipientUserId = typeof args.chat_id === 'string' && args.chat_id.startsWith('user:') ? args.chat_id.slice(5)
    : facts && facts.chatKind === 'dm' && facts.fromId?.startsWith('user:') ? facts.fromId.slice(5) : undefined;
  return { peer, recipientUserId };
}

function chatSendTarget(args: Record<string, unknown>, item: TranscriptItem, inputs?: TurnInputs): Extract<AgentSendTarget, { kind: 'chat' }> {
  const whisper = args.whisper === true;
  const facts = inputs ? inputFactsBefore(inputs, item) : null;
  const delivered = deliveredChatId(item);
  const here = facts !== null && (sourceChatMatches(facts, args.chat_id) || (!!delivered && sourceChatMatches(facts, delivered)));
  const source = here ? facts : null;
  const conversationId = sentConversationId(args, delivered, source);
  const { peer, recipientUserId } = sendRecipient(args, source);
  return { kind: 'chat', conversationId,
    ...(!conversationId && typeof args.chat_id === 'string' ? { chatId: args.chat_id } : {}),
    threadRootId: here && !whisper ? facts.thread : null, whisper, ...(peer ? { peer } : {}), ...(recipientUserId ? { recipientUserId } : {}) };
}

/** Text and file sends share a destination; a captionless file does not have `text` to parse. */
export function messageSendTargetOf(item: TranscriptItem, inputs?: TurnInputs): Extract<AgentSendTarget, { kind: 'chat' }> | null {
  if (item.kind !== 'mcp-tool-call' || item.status === 'error' || item.parentToolCallId || !isGuguServer(item.server)
    || !FILE_SEND_TOOLS.has(item.tool)) return null;
  const args = parseJson(item.rawInput ?? '');
  return typeof args?.chat_id === 'string' && args.chat_id.trim() ? chatSendTarget(args, item, inputs) : null;
}

/** A top-level send with readable text. Failed, nested or truncated sends stay as tool rows. */
export function agentSendOf(item: TranscriptItem, inputs?: TurnInputs): AgentSend | null {
  if (!('toolCallId' in item) || item.status === 'error') return null;
  const relay = isRootGuguTool(item, 'session_message');
  if (!relay && !isRootSend(item)) return null;
  const args = sendArgs(item);
  if (typeof args?.text !== 'string' || !args.text.trim()) return null;
  if (relay) {
    const sent = successfulSessionSend(item);
    if (item.status === 'done' && (item.rawOutput || item.outputText) && !sent) return null;
    return { text: args.text, to: { kind: 'session', count: sent?.messageIds.length ?? (Array.isArray(args.to) ? args.to.length : 0) } };
  }
  return { text: args.text, to: chatSendTarget(args, item, inputs) };
}

/** Every recipient must have a successful delivery receipt; partial failures remain readable as tool output. */
export function successfulSessionSend(item: ToolCallItem): { text: string; id: string; messageIds: string[] } | null {
  if (!isRootGuguTool(item, 'session_message') || item.status !== 'done') return null;
  const recipients = sendReceipt(item.rawOutput || item.outputText)?.recipients;
  if (!Array.isArray(recipients)) return null;
  const messageIds: string[] = [];
  for (const raw of recipients as readonly unknown[]) {
    const recipient = asRecord(raw);
    if (typeof recipient?.message_id !== 'string' || typeof recipient.status !== 'string'
      || !['queued', 'accepted', 'delivered'].includes(recipient.status)) return null;
    const id = recipient.message_id.replace(/^msg:/, '');
    if (!CONVERSATION_ID.test(id)) return null;
    messageIds.push(id.toLowerCase());
  }
  const id = messageIds.at(0);
  const text = parseJson(item.rawInput ?? '')?.text;
  return id && typeof text === 'string' && text.trim() ? { text, id, messageIds } : null;
}

/** Only the explicit send to this input's destination can preview an IM reply. */
export function replySend(item: ToolCallItem, facts: DeliveryReadFacts): { text: string; replyToMessageId?: string } | null {
  if (!isRootSend(item) || !item.rawInput) return null;
  const args = sendArgs(item);
  if (typeof args?.text !== 'string' || !sourceChatMatches(facts, args.chat_id) || args.whisper === true) return null;
  const reply = args.reply_to_message_id;
  if (reply === undefined) return { text: args.text };
  if (typeof reply !== 'string') return null;
  const replyToMessageId = reply.replace(/^msg:/, '');
  return replyToMessageId === facts.messageId?.replace(/^msg:/, '') ? { text: args.text, replyToMessageId } : null;
}

/** Actual successful sends owned by this agent, including proactive sends to another chat. */
export function successfulMessageSend(item: ToolCallItem): { text: string; id: string; chat: string; replyTo?: string } | null {
  if (!isRootSend(item) || item.status !== 'done' || !item.rawInput) return null;
  const id = sentMessageId(item);
  if (!id) return null;
  const args = sendArgs(item);
  if (typeof args?.chat_id !== 'string' || !args.chat_id || typeof args.text !== 'string') return null;
  const replyTo = typeof args.reply_to_message_id === 'string' ? args.reply_to_message_id.replace(/^msg:/, '') : '';
  return { id, text: args.text, chat: args.chat_id, ...(replyTo ? { replyTo } : {}) };
}

/** Root work only; nested subagent rows must not inflate the primary's counts. */
export function replyProcess(turn: TranscriptTurn, before?: string): ReplyProcess {
  const result: ReplyProcess = { thinkingMs: 0, thoughts: 0, tools: 0, commands: 0 };
  const items = replyItems(turn);
  const inputId = items.filter(item => item.kind === 'message' && item.role === 'user').at(-1)?.id;
  let afterInput = inputId === undefined;
  for (const item of items) {
    if (item.id === inputId) { afterInput = true; continue; }
    if (!afterInput) continue;
    if (item.id === before) break;
    if (item.kind === 'thinking') {
      result.thoughts += 1;
      if (item.durationMs !== undefined) result.thinkingMs += Math.max(0, item.durationMs);
    } else if ('toolCallId' in item && !item.parentToolCallId
      && !(item.kind === 'mcp-tool-call' && isGuguServer(item.server) && item.tool === 'message_send')) {
      result.tools += 1;
      if (item.kind === 'execute-tool-call') result.commands += 1;
    }
  }
  return result;
}

/**
 * The message a successful send put into a chat, and that chat as the server resolved it: the receipt's link
 * (`source_link` in a JSON receipt, `link=` on the `sent (id=…)` line). A receipt from before the link has no `chatId`.
 */
export function sentMessageReceipt(item: McpToolCall): { id: string; chatId?: string } | null {
  const linked = (id: string, link: unknown) => {
    const chatId = typeof link === 'string' ? parseConversationLink(link)?.chatId : undefined;
    return chatId ? { id, chatId } : { id };
  };
  const parse = (raw: unknown): { id: string; chatId?: string } | null => {
    if (typeof raw === 'string') {
      // The MCP server puts its successful receipt first, then may append a delivery note or an advisory
      // (floodNotice). Those are not part of the receipt.
      const sent = /^(?:sent|replied) \(id=(?:msg:)?([a-f0-9-]{36})(?:, link=([^\s)]+))?\)/.exec(raw);
      if (sent) return linked(sent[1]!, sent[2]);
      try { return parse(JSON.parse(raw)); } catch { return null; }
    }
    const value = asRecord(raw);
    if (!value || value.isError === true) return null;
    if (typeof value.message_id === 'string') return linked(value.message_id, value.source_link);
    if (Array.isArray(value.content)) {
      for (const entry of value.content as readonly unknown[]) {
        const block = asRecord(entry);
        if (block?.type === 'text') { const receipt = parse(block.text); if (receipt) return receipt; }
      }
    }
    return null;
  };
  return parse(item.rawOutput) ?? parse(item.outputText);
}

export function sentMessageId(item: McpToolCall): string | null {
  return sentMessageReceipt(item)?.id ?? null;
}

/** A real top-level Gugu send receipt, shared by chat projections and durable work reconciliation. */
export function successfulGuguSendMessageId(item: ToolCallItem): string | null {
  if (item.kind !== 'mcp-tool-call' || !isGuguServer(item.server) || item.parentToolCallId || item.status !== 'done'
    || !FILE_SEND_TOOLS.has(item.tool)) return null;
  return sentMessageId(item);
}

export function replyProcesses(turns: readonly TranscriptTurn[], chatId: string): ReadonlyMap<string, ReplyProcess> {
  const results = new Map<string, ReplyProcess>();
  for (const turn of turns) {
    const facts = replySource(turn);
    if (!facts || !sourceChatMatches(facts, chatId)) continue;
    for (const item of replyItems(turn)) {
      // The successful result names the canonical DB message, which the private-chat renderer matches by id.
      // Do not parse transport-trimmed rawInput to recover that attribution: a long text can cut its JSON.
      if (!('toolCallId' in item) || !isRootSend(item) || item.status !== 'done') continue;
      const id = sentMessageId(item);
      if (id) results.set(id, replyProcess(turn, item.id));
    }
  }
  return results;
}

/**
 * The turns of an agent's session that belong to one chat with it (the agent DM shows its session record through the
 * task page's transcript, only this conversation): a turn is kept when one of its inputs was delivered from that chat,
 * or when the agent sent a message to that chat in it (a scheduled turn that reports back). A prompt typed on the task
 * page carries no delivery and stays out, and so does a turn that only answered another chat.
 */
export function filterTurnsForChat(turns: readonly TranscriptTurn[], chatId: string): TranscriptTurn[] {
  return turns.filter((turn) => replyItems(turn).some((item) => {
    if (item.kind === 'message' && item.role === 'user') {
      return (readDeliveryEnvelope(item.text)?.segments ?? []).some(
        (segment) => segment.facts?.route === 'chat' && sourceChatMatches(segment.facts, chatId),
      );
    }
    return 'toolCallId' in item && successfulMessageSend(item)?.chat === chatId;
  }));
}
