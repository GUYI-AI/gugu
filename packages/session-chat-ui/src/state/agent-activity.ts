import { HELD_BODY_CHARS } from '@gugu/session-core/session-record/transport-trim';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import type { TurnInputs } from '@gugu/session-core/session-record/reply-process';
import { sendAddressesOf, type SendAddresses } from '@gugu/session-core/session-record/send-addresses';
import { keepUnchangedUnits, presentedField, withUnitFields, type RenderUnit, type SegmentCtx } from '../core/units';
import type { ChatMessage, TranscriptItem, TurnCompletionItem } from '../model';
import { messageSenderTarget, type MessageSenderTarget } from '../lib/sender-target';

// Keep previews identical before and after the complete turn is loaded.
const snippet = (text: string) => text.slice(0, HELD_BODY_CHARS).replace(/[\uD800-\uDBFF]$/, '');

export type ActivityActor = { id: string; name: string; target: MessageSenderTarget };
export type AgentActivityEvent = {
  id: string;
  sharedInput?: true;
  direction: 'received' | 'sent' | 'sending';
  actors: readonly ActivityActor[];
  messages?: readonly { space: ActivityActor; text: string }[];
  group?: ActivityActor;
  /** A confirmed group send that names the viewer: the agent answered the viewer there (A2G, folded like any other). */
  toViewer?: true;
  count: number;
  live: boolean;
};
export type AgentActivityGroup = { id: string; events: readonly AgentActivityEvent[]; messageIds?: readonly string[] };
const activityId = (id: string) => `agent-activity:${id}`;

type ActivityContext = Pick<SegmentCtx, 'actor' | 'chatName' | 'chatKind' | 'translate' | 'viewerId' | 'rowPresentation'>;

const actorName = (address: string, fallback: string | null | undefined, readActor: ActivityContext['actor'], t: ActivityContext['translate']) =>
  readActor?.(address)?.name || fallback || t('transcript.activityAgent');
const groupName = (id: string, readName: ActivityContext['chatName'], t: ActivityContext['translate']) =>
  readName?.(id) || t('transcript.activityGroup');

function actor(address: string, ctx: ActivityContext, fallback?: string | null): ActivityActor | null {
  const known = ctx.actor?.(address);
  const match = /^(user|session):(.+)$/.exec(known?.id ?? address);
  if (!match) return null;
  return presentedField<ActivityActor, 'name', Parameters<typeof actorName>>({ id: known?.id ?? address, name: '',
    target: address.startsWith('session:') ? { kind: 'session', sessionId: address.slice(8) }
      : match[1] === 'session' ? { kind: 'session', sessionId: match[2] } : { kind: 'sender', userId: match[2] } }, 'name', actorName, [address, fallback, (ctx.rowPresentation ?? ctx).actor, (ctx.rowPresentation ?? ctx).translate]);
}

/** Identity comes from the authenticated envelope, never names or message prose. Mixed batches stay visible. */
export function incomingActivity(item: ChatMessage, ctx: ActivityContext, live = false): AgentActivityEvent | null {
  // Host custody must not expose a proven Agent input before its native echo arrives.
  if (item.role !== 'user' || (item.sendStatus && item.sendStatus.state !== 'receiving')) return null;
  const segments = (item.guguDelivery ?? readDeliveryEnvelope(item.text))?.segments;
  if (!segments?.length) return null;
  // A pending human input can still be rejected by the host. Keep it visible until accepted.
  const sharedInput = !item.sendStatus && segments.every(({ facts }) => facts?.route === 'chat' && facts.fromId
    && (facts.chatKind === 'group' || facts.chatKind === 'topic'));
  if (!sharedInput && segments.some(part => {
    const facts = part.facts;
    if (!facts?.fromId) return true;
    // Legacy session-direct envelopes omit from_type. The existing identity directory/roster
    // may still prove the sender is an agent; absence of both facts remains unknown and visible.
    return facts.fromType ? facts.fromType !== 'agent' : ctx.actor?.(facts.fromId)?.type !== 'agent';
  })) return null;
  const actors = segments.map(part => actor(part.facts!.fromId!, ctx, part.facts!.from));
  if (actors.some(value => !value)) return null;
  const messages = segments.map(({ facts, body }, i) => {
    const source = messageSenderTarget(facts);
    const chatId = facts?.chat;
    const target = source?.kind === 'chat' ? source
      : chatId && !facts.sourceLink && (facts.chatKind === 'group' || facts.chatKind === 'topic') && ctx.chatKind?.(chatId) === facts.chatKind
        ? { kind: 'chat' as const, chatId } : undefined;
    const space = target?.kind === 'chat'
      ? presentedField<ActivityActor, 'name', Parameters<typeof groupName>>({ id: target.chatId, name: '', target },
          'name', groupName, [target.chatId, (ctx.rowPresentation ?? ctx).chatName, (ctx.rowPresentation ?? ctx).translate])
      : actors[i]!;
    return { space, text: snippet(body) };
  });
  return { id: item.id, messages, ...(sharedInput ? { sharedInput: true as const } : {}), direction: 'received', actors: actors as ActivityActor[], count: segments.length, live };
}

function sentGroup(addresses: SendAddresses, ctx: ActivityContext, messageId?: string) {
  const target = addresses.target;
  if (target.kind !== 'chat' || target.whisper) return;
  const id = target.conversationId || target.chatId;
  if (!id) return;
  const kind = addresses.chatKind ?? ctx.chatKind?.(id);
  if (kind !== 'group' && kind !== 'topic') return;
  return presentedField<ActivityActor, 'name', Parameters<typeof groupName>>({ id, name: '', target: { kind: 'chat', chatId: id, ...(messageId ? { messageId } : {}) } },
    'name', groupName, [id, (ctx.rowPresentation ?? ctx).chatName, (ctx.rowPresentation ?? ctx).translate]);
}

// Local narration reuses the trigger ID. It is not a second delivery, nor an owner notification.
export function replyActivityFor(reply: ChatMessage, ctx: ActivityContext, input: AgentActivityEvent | undefined, keepVisible: boolean) {
  if (input?.sharedInput && !keepVisible && !reply.sentAddresses && !reply.sentTo && !reply.ownerNotification
    && !reply.id.includes(':sent:') && !reply.publicationFailed) return input;
  const count = reply.sentAttachments?.length ? new Set(reply.sentAttachments.map(file => file.messageId)).size : 1;
  return outgoingActivity(reply.id.replace(/:sent:[^:]+$/, ''), reply.sentAddresses, ctx, count,
    /:sent:([^:]+)$/.exec(reply.id)?.[1], reply.text, input?.sharedInput) ?? undefined;
}

function sharedReply(group: ActivityActor, id: string, text: string, count: number, toViewer: boolean): AgentActivityEvent {
  return { id, direction: 'sent', actors: [], group, messages: [{ space: group, text: snippet(text) }],
    ...(toViewer ? { toViewer: true } : {}), count, live: false };
}

export function outgoingActivity(id: string, addresses: SendAddresses | undefined | null, ctx: ActivityContext, count = 1,
  sentMessageId?: string, text = '', sharedInput = false): AgentActivityEvent | null {
  if (!addresses) return null;
  const group = sentGroup(addresses, ctx, sentMessageId);
  if (group && addresses.confirmed) {
    const viewer = ctx.viewerId?.replace(/^user:/, '');
    const toViewer = Boolean(viewer && addresses.recipients?.includes(`user:${viewer}`));
    if (sharedInput || toViewer) return sharedReply(group, id, text, count, toViewer);
  }
  const recipients = addresses.recipients ?? (addresses.recipientsExplicit === false && group ? [] : null);
  if (!recipients || !recipients.length && !group) return null;
  if (recipients.some(address => ctx.actor?.(address)?.type !== 'agent')) return null;
  const actors = recipients.map(address => actor(address, ctx));
  if (actors.some(value => !value)) return null;
  return { id, direction: addresses.confirmed ? 'sent' : 'sending', actors: actors as ActivityActor[],
    messages: (group ? [group] : actors as ActivityActor[]).map(space => ({ space, text: snippet(text) })),
    ...(group ? { group } : {}), count: addresses.confirmed ? count : 0, live: !addresses.confirmed };
}

export function pendingActivity(items: readonly TranscriptItem[], inputs: TurnInputs, ctx: SegmentCtx): AgentActivityEvent | null {
  const pending = items.findLast(item => item.kind === 'mcp-tool-call' && item.status === 'running');
  return pending ? outgoingActivity(pending.id, sendAddressesOf(pending, inputs), ctx) : null;
}

export function hasUnconfirmedSend(items: readonly TranscriptItem[], inputs: TurnInputs): boolean {
  return items.some(item => {
    if (item.kind !== 'mcp-tool-call' || item.status !== 'done') return false;
    const addresses = sendAddressesOf(item, inputs);
    return addresses !== null && !addresses.confirmed;
  });
}

/** Stable flat gate: no nested, unbounded message viewport and no second copy of original bubbles. */
export function foldActivityUnits(units: readonly RenderUnit[], previous?: AgentActivityGroup): RenderUnit[] {
  const result: RenderUnit[] = [];
  let current: AgentActivityGroup | undefined = previous;
  let header: RenderUnit<AgentActivityGroup> | undefined;
  let events = new Map(previous?.events.map(event => [event.id, event]));
  let messageIds = new Set(previous?.messageIds);
  let lastChild: RenderUnit | undefined;
  const finish = () => {
    if (current) {
      current = { ...current, events: [...events.values()], messageIds: [...messageIds] };
      if (header) header.data = current;
      if (lastChild) lastChild.activityGroup = current;
    }
    current = undefined;
    header = undefined;
    events = new Map();
    messageIds = new Set();
    lastChild = undefined;
  };
  for (const unit of units) {
    const event = unit.activityEvent;
    // The tool-only copy footer follows its current activity. A reply footer carries its own activity.
    const toolFooter = unit.kind === 'turn-completion' && !(unit.data as TurnCompletionItem).reply;
    if (!event && !(current && toolFooter)) { if (current) finish(); result.push(unit); continue; }
    if (!current) {
      current = { id: activityId(event!.id), events: [] };
      header = { id: current.id, itemId: current.id, groupId: current.id, groupRole: 'solo', gapBefore: unit.gapBefore,
        kind: 'agent-activity', data: current };
      result.push(header);
    }
    // A pending send and its receipt use the call identity, so completion never double counts it.
    if (event) events.set(event.id, event);
    // In the exchange (no second header after it), ❌ behind its gate.
    if (unit.activityPinned) { result.push(unit); continue; }
    if (unit.kind === 'message' && (unit.data as ChatMessage).conversationPart !== 'head') messageIds.add(unit.itemId);
    const child = withUnitFields(unit, { activityFold: current.id, activityGroup: current,
      folds: [{ id: current.id, stored: true }, ...(unit.folds ?? [])] });
    result.push(child);
    lastChild = child;
  }
  finish();
  // Each range's final child carries its complete summary for incremental append/seam joining.
  return result;
}

/** Prepending older adjacent activity must not silently close the group being read. */
function preserveActivityIds(previous: readonly RenderUnit[], next: RenderUnit[]): RenderUnit[] {
  const old = new Map<string, string>();
  for (const row of previous) if (row.kind === 'agent-activity') {
    for (const event of (row.data as AgentActivityGroup).events) old.set(event.id, row.id);
  }
  const ids = new Map<string, string>();
  const used = new Set<string>();
  for (const row of next) if (row.kind === 'agent-activity') {
    const group = row.data as AgentActivityGroup;
    const stable = group.events.map(event => old.get(event.id)).find(id => id && !used.has(id));
    if (stable) { ids.set(group.id, stable); used.add(stable); }
  }
  const rename = (group: AgentActivityGroup): AgentActivityGroup => ids.has(group.id) ? { ...group, id: ids.get(group.id)! } : group;
  return next.map(row => row.kind === 'agent-activity' && ids.has(row.id)
    ? { ...row, id: ids.get(row.id)!, itemId: ids.get(row.id)!, groupId: ids.get(row.id)!, data: rename(row.data as AgentActivityGroup) }
    : row.activityFold && ids.has(row.activityFold) ? withUnitFields(row, { activityFold: ids.get(row.activityFold),
      activityGroup: row.activityGroup ? rename(row.activityGroup) : undefined,
      folds: row.folds?.map(gate => ids.has(gate.id) ? { ...gate, id: ids.get(gate.id)! } : gate) }) : row);
}

export function retainedActivityRows(previous: readonly RenderUnit[], next: RenderUnit[]): RenderUnit[] {
  const activity = (row: RenderUnit) => row.kind === 'agent-activity' || !!row.activityFold;
  const changed = next.filter(activity);
  if (!changed.length) return next;
  const before = previous.filter(activity);
  const retained = keepUnchangedUnits(before, preserveActivityIds(before, changed));
  let i = 0;
  return next.map(row => activity(row) ? retained[i++] : row);
}

export function trailingActivity(units: readonly RenderUnit[]): AgentActivityGroup | undefined {
  return units.at(-1)?.activityGroup;
}

/** The preceding tier owns the only header. Its summary changes in place, not its DOM identity. */
const tailHeaderIndices = new WeakMap<readonly RenderUnit[], { id: string; index: number } | null>();
export function continuedActivityHeader(prefix: readonly RenderUnit[], tail: readonly RenderUnit[]): { index: number; unit: RenderUnit } | null {
  const first = tail.at(0);
  if (!first?.activityFold || first.kind === 'agent-activity') return null;
  let data = first.activityGroup!;
  for (const child of tail) {
    if (child.activityPinned) continue;
    if (child.activityFold !== data.id) break;
    data = child.activityGroup!;
  }
  if (!tailHeaderIndices.has(prefix)) {
    const index = prefix.findLastIndex(unit => unit.kind === 'agent-activity');
    tailHeaderIndices.set(prefix, index < 0 ? null : { id: prefix[index].id, index });
  }
  const header = tailHeaderIndices.get(prefix);
  const index = header?.id === data.id ? header.index : -1;
  return index < 0 ? null : { index, unit: { ...prefix[index], data } };
}
