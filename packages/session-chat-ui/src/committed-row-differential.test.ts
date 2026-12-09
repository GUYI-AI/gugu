// @vitest-environment jsdom
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { expect, it } from 'vitest';
import { SEGMENTERS, UNIT_REGISTRY } from './components/engine/unit-registry';
import { createChatCaches } from './core/caches';
import type { RenderUnit, SegmentCtx } from './core/units';
import type { TranscriptItem, TranscriptTurn } from './model';
import { retainedActivityRows } from './state/agent-activity';
import type { CommittedGroups } from './state/committed-groups';
import { markHistoryReverted } from '@gugu/session-core/acp';
import { createGroupPlanCache, displayTurnGroups, flattenTier, projectTier } from './state/flatten';

const actorId = 'session:remote';
const chatId = 'example-chat';
const start = Date.UTC(2026, 7, 15, 12);
const day = 86_400_000;
const messageId = (n: number) => '11111111-2222-4333-8444-' + String(n).padStart(12, '0');
type Example = 'plain' | 'delivery' | 'send' | 'local-send' | 'local-file' | 'continued' | 'quiet';
const variants: readonly Example[] = ['plain', 'delivery', 'send', 'local-send', 'local-file', 'continued', 'quiet'];

function turn(n: number, kind: Example, startedAt = start + n * 3300): TranscriptTurn {
  const id = 'turn-' + n, userId = id + '-user', toolId = id + '-tool';
  const input: TranscriptItem = {
    kind: 'message', role: 'user', id: userId, seq: 0, at: startedAt,
    text: kind === 'delivery' || kind === 'local-send'
      ? renderDeliveryEnvelope({ route: 'chat', from: 'Legacy display name', fromId: actorId,
        messageId: 'msg:' + messageId(n), at: '', chat: kind === 'local-send' ? chatId : 'source-chat', chatKind: 'dm',
        content: 'Preview\n[Folder file gugu-file://proof — screenshot.png]' })
      : kind === 'local-file' ? '![screenshot.png](gugu-file://' + messageId(9999) + ')' : 'Question ' + n,
  };
  const tool: TranscriptItem = {
    kind: 'execute-tool-call', id: toolId, toolCallId: toolId, seq: 1, at: startedAt + 600,
    title: 'Read ' + n, command: 'cat example', outputText: 'line', status: 'running', terminalId: 'term',
  };
  const send: TranscriptItem = {
    kind: 'mcp-tool-call', id: id + '-send', toolCallId: id + '-send', server: 'gugu', tool: 'message_send', seq: 2,
    title: 'Send', status: 'done', rawInput: JSON.stringify({ chat_id: chatId, text: 'Sent ' + n }),
    outputText: JSON.stringify({ message_id: messageId(n + 5000) }),
  };
  const result: TranscriptItem = { kind: 'message', role: 'assistant', id: id + '-reply', seq: 3, at: startedAt + 900, text: 'Answer ' + n };
  const compact: TranscriptItem = { kind: 'compaction', id: id + '-compact', seq: 0, compactionId: id, startedAt, status: 'completed', summary: 'Resume ' + n };
  return {
    id, seq: n, startedAt, endedAt: startedAt + 911, outcome: { kind: 'done' },
    initiator: kind === 'continued' || kind === 'quiet' ? 'agent' : 'user',
    items: kind === 'quiet' ? [] : kind === 'continued' ? [compact, result] : [input, tool, ...(kind === 'send' || kind === 'local-send' ? [send] : []), result],
  };
}

// Read all enumerable projected fields (including lazy names, labels, permissions, and the live delivery getter).
// Keeping a per-row snapshot also avoids testing object identity when the oracle always reconstructs its rows.
function readValue(value: unknown): unknown {
  if (typeof value === 'function') return '<function>';
  if (Array.isArray(value)) return value.map(readValue);
  if (value instanceof Map) return [...value].map(([k, v]) => [readValue(k), readValue(v)]);
  if (value instanceof Set) return [...value].map(readValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key,
    key === 'readDeliveryContent' && typeof child === 'function' ? readValue(child()) : readValue(child)]));
}
function snapshot(units: readonly RenderUnit[]) { return units.map(readValue); }

function rng(seed: number) {
  return (n: number) => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) % n;
  };
}

// History edits preserve the same seeded random draws; the exercise below runs host-only mutations separately.
function editHistory(input: {
  turns: TranscriptTurn[];
  next: number;
  index: number;
  op: number;
  step: number;
  pick(n: number): number;
}) {
  let { turns, next } = input;
  const { index, op, step, pick } = input;
  const target = turns[index];
  if (op === 0 && turns.length < 24) {
    turns = [...turns, turn(next++, variants[pick(variants.length)])];
  }
  if (op === 1 && turns.length < 24) {
    turns = [turn(next++, variants[pick(variants.length)], turns[0].startedAt! - (pick(3) + 1) * day), ...turns];
  }
  if (op === 2 && turns.length > 6) turns = turns.slice(0, Math.max(6, index));
  if (op === 3) {
    const status = pick(2) ? 'error' : 'done';
    turns = turns.map(t => t !== target ? t : { ...t, items: t.items.map(it =>
      it.kind === 'execute-tool-call' ? { ...it, status, outputText: 'output ' + step } : it) });
  }
  if (op === 14) {
    turns = turns.map(t => t !== target ? t : { ...t, items: t.items.map((it): TranscriptItem =>
      it.kind === 'message' && it.role === 'assistant' ? { ...it, text: 'Revision ' + step } : it) });
  }
  return { turns, next };
}

function editFold(op: number, target: TranscriptTurn, folds: Record<string, boolean>, rows: readonly RenderUnit[]) {
  if (op === 4) {
    const id = target.id + ':process';
    folds[id] = !folds[id];
  }
  if (op === 5) {
    const id = rows.flatMap(row => [row, ...(row.children ?? [])]).find(row => row.kind === 'tool-run')?.itemId;
    if (id) folds[id] = !folds[id];
  }
}

function exercise(style: 'agent' | 'process' | 'flat', seed: number) {
  const pick = rng(seed);
  const folds: Record<string, boolean> = Object.create(null);
  let latest = '';
  let version = 0;
  let actorType: 'agent' | 'human' = 'agent';
  let directoryId = actorId;
  let destination: string | null = 'group';
  let approval = new Set<string>();
  let failures = new Set<string>();
  let dims = { width: 120, height: 60 };
  let delivered = false;
  let terminal = '';
  const context: SegmentCtx = {
    active: false, settled: true, agentConversation: style === 'agent', foldTurnProcess: style !== 'flat',
    caches: createChatCaches(), viewerId: 'viewer',
    plan: () => null, translate: key => version + ':' + key, terminalSnapshot: () => terminal ? { terminalId: 'term', owner: 'agent', canKill: false, command: 'cat example', args: [], cwd: '/', output: terminal, truncated: false, exitStatus: null } : null,
    expanded: () => false, isTurnProcessExpanded: id => Boolean(folds[id]), isBubbleExpanded: id => Boolean(folds[id]),
    pendingToolCallIds: () => approval, actor: id => id === actorId ? { name: 'Agent ' + version, type: actorType, id: directoryId } : null,
    chatKind: id => id === chatId ? destination : null, chatName: id => id === chatId ? 'Group ' + version : null,
    folderFileSize: id => id === messageId(9999) ? dims : undefined,
    deliveredMessage: id => delivered ? { text: 'Original readback',
      attachments: [{ id, name: 'original.png', kind: 'image', href: 'gugu-message-file://' + id }],
    } : undefined,
  };
  let next = 20;
  let turns = [turn(1, 'delivery'), turn(2, 'delivery'), turn(3, 'send'), turn(4, 'local-file'), turn(5, 'continued'), turn(6, 'quiet'), markHistoryReverted(turn(7, 'plain'), 2, start + 3 * day), turn(8, 'local-send')];
  const plan = createGroupPlanCache();
  let cached: CommittedGroups = new Map();
  let prior: readonly RenderUnit[] = [], oraclePrior: readonly RenderUnit[] = [];
  const verify = (description: string, allHits = false) => {
    const host: SegmentCtx = { ...context, latestTurnId: latest, nativePublicationFailures: failures };
    const groups = displayTurnGroups(turns, host, undefined, plan);
    const nextGroups: CommittedGroups = new Map();
    prior = retainedActivityRows(prior, projectTier(groups, host, SEGMENTERS, UNIT_REGISTRY, {}, undefined, { previous: cached, next: nextGroups, folds }));
    oraclePrior = retainedActivityRows(oraclePrior, flattenTier(turns, host, SEGMENTERS, UNIT_REGISTRY));
    expect(nextGroups.size, description + ': enumerate the entire tier').toBe(groups.length);
    expect(snapshot(prior), description).toStrictEqual(snapshot(oraclePrior));
    if (allHits) expect([...nextGroups].filter(([id, entry]) => entry !== cached.get(id)).map(([id]) => id), description).toEqual([]);
    cached = nextGroups;
  };
  const count = Array(15).fill(0) as number[];
  verify('initial');
  expect(JSON.stringify(snapshot(prior))).toContain('"imageDimensions":{"width":120,"height":60}');
  turns = [...turns];
  verify('reseed identical references: every existing group retains its output', true);
  delivered = true;
  verify('attachment readback updates the row without reprojecting history', true);
  expect(JSON.stringify(snapshot(prior))).toContain('Original readback');
  delivered = false;
  if (style === 'agent') {
    expect(JSON.stringify(snapshot(prior))).toContain('Group 0');
    expect(JSON.stringify(snapshot(prior))).toContain('Agent 0');
    const names = prior.filter(row => row.kind === 'agent-activity');
    version++;
    verify('stable query functions, new translations, actor names and group names');
    expect(JSON.stringify(snapshot(prior))).toContain('Group 1');
    expect(JSON.stringify(snapshot(prior))).toContain('Agent 1');
    for (const previous of names) expect(prior.find(row => row.id === previous.id)).toBe(previous);
  }
  for (let step = 0; step < 180; step++) {
    const op = pick(count.length);
    count[op]++;
    const index = pick(turns.length);
    const target = turns[index];
    ({ turns, next } = editHistory({ turns, next, index, op, step, pick }));
    editFold(op, target, folds, prior);
    if (op === 6) { version++; terminal = 'terminal ' + version; }
    if (op === 7) { actorType = actorType === 'agent' ? 'human' : 'agent'; directoryId = pick(2) ? actorId : 'user:remapped'; }
    if (op === 8) destination = destination === 'group' ? 'dm' : 'group';
    if (op === 9) dims = { width: dims.height, height: dims.width };
    if (op === 10) delivered = !delivered;
    if (op === 11) approval = approval.size ? new Set() : new Set([target.id + '-tool']);
    if (op === 12) failures = failures.size ? new Set() : new Set([target.id + '-user']);
    if (op === 13) latest = latest ? '' : target.id;
    verify(`${style} seed=${seed} step=${step} op=${op} turn=${target.id}`);
  }
  expect(count.every(Boolean)).toBe(true);
  expect(prior.length).toBeGreaterThan(0);
}

it.each([
  ['agent', 0xcafe1209], ['agent', 0x9cc18001], ['process', 0x10c2ba3d], ['flat', 0x00631531],
] as const)('matches a fresh committed full rebuild for %s (seed %i)', exercise, 45_000);
