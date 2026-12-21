import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { turnInputs } from '@gugu/session-core/session-record/reply-process';
import { sendAddressesOf, type SendAddresses } from '@gugu/session-core/session-record/send-addresses';
import { normalizeMessage } from './message-presentation';
import { keepUnchangedUnits, type RenderUnit, type SegmentCtx } from '../core/units';
import type { ChatMessage } from '../model';
import type { DisplayTurnGroup, Seam, Segmenters, UnitDefs } from './flatten';
import { conversationSpeaker } from './conversation-density';

type GroupQueries = ReturnType<typeof groupQueries>;
function groupQueries(group: DisplayTurnGroup) {
  const actors = new Set<string>(), chats = new Set<string>(), tools = new Set<string>(), pictures = new Set<string>();
  const destinations = (send: SendAddresses | undefined | null) => {
    if (!send) return;
    for (const id of send.recipients ?? []) actors.add(id);
    if (send.target.kind === 'chat') {
      const id = send.target.conversationId || send.target.chatId;
      if (id) chats.add(id);
    }
  };
  for (const inputs of group.run.map(turnInputs)) for (const item of inputs.items) {
    if ('toolCallId' in item) tools.add(item.toolCallId);
    if (item.kind === 'mcp-tool-call') destinations(sendAddressesOf(item, inputs));
    if (item.kind !== 'message') continue;
    const message = item as ChatMessage;
    destinations(message.sentAddresses);
    if (message.role !== 'user') continue;
    for (const part of (message.guguDelivery ?? readDeliveryEnvelope(message.text))?.segments ?? []) {
      if (part.facts?.fromId) actors.add(part.facts.fromId);
      if (part.facts?.chat && !part.facts.sourceLink && (part.facts.chatKind === 'group' || part.facts.chatKind === 'topic')) chats.add(part.facts.chat);
    }
    if (message.text.includes('gugu-file://')) normalizeMessage(message, undefined, id => { pictures.add(id); return undefined; });
  }
  return { actors: [...actors], chats: [...chats], tools: [...tools], pictures: [...pictures] };
}

type GroupOutput = { units: RenderUnit[]; seam: Seam };
type ProjectGroup = (group: DisplayTurnGroup, ctx: SegmentCtx, segmenters: Segmenters, defs: UnitDefs, seam: Seam) => GroupOutput;
type RetainedGroup = { group: DisplayTurnGroup; queries: GroupQueries; key: unknown[]; facts: readonly unknown[]; folds: Map<string, boolean>; output: GroupOutput };
export type CommittedGroups = Map<string, RetainedGroup>;
export type CachePass = { previous: CommittedGroups; next: CommittedGroups; folds: Readonly<Record<string, boolean>> };

const sameInputs = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
const denyRowRead = (): never => { throw new Error('A settled group cannot read live row presentation'); };

const emptyFacts = { actors: [], kinds: [], allowed: [], sizes: [], values: [] } as const;
function groupFacts(queries: GroupQueries, host: SegmentCtx) {
  if (!queries.actors.length && !queries.chats.length && !queries.pictures.length && !queries.tools.length) return emptyFacts;
  const actors = queries.actors.map(id => host.actor?.(id));
  const kinds = queries.chats.map(id => host.chatKind?.(id));
  const allowed = queries.tools.filter(id => host.pendingToolCallIds().has(id));
  const sizes = queries.pictures.map(id => host.folderFileSize?.(id));
  return { actors, kinds, allowed, sizes, values: [...actors.flatMap(actor => [actor?.id, actor?.type]),
    ...kinds, ...sizes.flatMap(size => [size?.width, size?.height]), ...allowed] };
}

function sameFolds(previous: ReadonlyMap<string, boolean>, current: CachePass['folds']) {
  for (const [id, open] of previous) if (open !== Boolean(current[id])) return false;
  return true;
}

export function readCommittedGroup(group: DisplayTurnGroup, host: SegmentCtx, segmenters: Segmenters, defs: UnitDefs, seam: Seam, pass: CachePass, projectGroup: ProjectGroup) {
  const old = pass.previous.get(group.turn.id);
  const sameRun = old?.group === group;
  const queries = sameRun ? old.queries : groupQueries(group);
  const facts = groupFacts(queries, host);
  const key = [host.agentConversation, host.phone, host.viewerId, host.caches, host.nativePublicationFailures,
    seam.kind, seam.day, seam.utterance, seam.message && conversationSpeaker(seam.message)];
  if (old && sameRun && sameInputs(old.key, key) && sameInputs(old.facts, facts.values) && sameFolds(old.folds, pass.folds)) {
    pass.next.set(group.turn.id, old);
    return old.output;
  }
  const { actors, kinds, allowed, sizes } = facts;
  const folds = new Map<string, boolean>();
  const open = (id: string) => { const value = Boolean(pass.folds[id]); folds.set(id, value); return value; };
  function value<T>(ids: readonly string[], values: readonly T[], id: string) {
    const index = ids.indexOf(id);
    if (index < 0) throw new Error('Undeclared settled group input: ' + id);
    return values[index];
  }
  const permissions = new Set(allowed);
  // All shape reads resolve against values above. Presentation methods are available only on the row.
  const inputs = {
    active: false, settled: true, agentConversation: host.agentConversation, phone: host.phone,
    viewerId: host.viewerId, revealAllFolds: false, latestTurnId: group.latest ? group.turn.id : '', caches: host.caches,
    rowPresentation: host, nativePublicationFailures: host.nativePublicationFailures,
    actor: (id: string) => value(queries.actors, actors, id) ?? null, chatKind: (id: string) => value(queries.chats, kinds, id) ?? null,
    folderFileSize: (id: string) => value(queries.pictures, sizes, id), expanded: open, isTurnProcessExpanded: open, isBubbleExpanded: open,
    pendingToolCallIds: () => permissions, chatName: denyRowRead, translate: denyRowRead, deliveredMessage: denyRowRead,
    plan: denyRowRead, liveSubagent: denyRowRead, permissionFor: denyRowRead, terminalSnapshot: denyRowRead,
    condition: denyRowRead, pendingStarting: denyRowRead, backgroundTasks: denyRowRead,
  } satisfies { [K in keyof Required<SegmentCtx>]: SegmentCtx[K] };
  const output = projectGroup(group, inputs, segmenters, defs, seam);
  if (old) output.units = keepUnchangedUnits(old.output.units, output.units);
  pass.next.set(group.turn.id, { group, queries, key, facts: facts.values, folds, output });
  return output;
}
