import { unit } from '@session-chat/core/units';
import type { ItemSegmenter, SegmentCtx, SegmentItem } from '@session-chat/core/units';
import { defaultChatTranslator } from '@session-chat/localization';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYOUT, type ChatLayout } from '@session-chat/core/layout/preset';
import type { ChatItem, ChatMessage, TranscriptTurn, TurnProcessItem, TurnCompletionItem } from '@session-chat/model';
import { flattenTier, turnProcessId } from './flatten';
import { pendingPromptTurn } from './pending-prompt';
import { conversationBackgroundOwner } from './conversation-background';
import { pendingTurnHeader, turnProcessLabel } from './turn-fold';

function passthrough(kind: string): ItemSegmenter {
  return {
    kind,
    segment: (item: SegmentItem) => [unit(item.kind, item, item, { key: 'self' })],
  };
}
const SEGMENTERS: Record<string, ItemSegmenter> = Object.fromEntries(
  [
    'message',
    'tool',
    'thinking',
    'execute',
    'execute-tool-call',
    'mcp-tool-call',
    'subagent-done-tool-call',
    'turn-outcome',
    'turn-process',
    'turn-completion',
    'tool-run',
    'session-notice',
    'compaction',
  ].map((k) => [k, passthrough(k)])
);

const user = (id: string, text = 'hello'): ChatMessage => ({ kind: 'message', id, seq: 0, role: 'user', text });
const reply = (id: string, text = 'done'): ChatMessage => ({ kind: 'message', id, seq: 0, role: 'assistant', text });
/** 通用工具行 —— 不属于任何语义折叠类别,一行就是一行。 */
const tool = (id: string): ChatItem => ({ kind: 'tool', id, seq: 0, name: 'bash', status: 'done' } as ChatItem);
/** 跑命令 —— 语义折叠的一类,连着两条就折成一句。 */
const bash = (id: string): ChatItem =>
  ({ kind: 'execute-tool-call', id, seq: 0, toolCallId: id, title: 'bash', status: 'done', parentToolCallId: null } as unknown as ChatItem);
const thinking = (id: string): ChatItem => ({ kind: 'thinking', id, seq: 0, text: 'hmm' } as ChatItem);
function turn(
  id: string,
  items: ChatItem[],
  outcome?: TranscriptTurn['outcome'],
  clock?: { startedAt?: number; endedAt?: number }
): TranscriptTurn {
  return {
    id,
    seq: 1,
    initiator: items.some((i) => i.kind === 'message' && i.role === 'user') ? 'user' : 'agent',
    items: items as TranscriptTurn['items'],
    ...(outcome ? { outcome } : {}),
    ...(clock ?? {}),
  };
}

function ctxWith(extra: Partial<SegmentCtx>): SegmentCtx {
  return {
    caches: {},
    expanded: () => false,
    active: false,
    plan: () => null,
    translate: defaultChatTranslator,
    pendingToolCallIds: () => new Set<string>(),
    terminalSnapshot: () => null,
    ...extra,
  } as unknown as SegmentCtx;
}

const kinds = (units: ReturnType<typeof flattenTier>) => units.map((u) => u.kind);
const ids = (units: ReturnType<typeof flattenTier>) => units.map((u) => u.itemId);
const header = (units: ReturnType<typeof flattenTier>) =>
  units.find((u) => u.kind === 'turn-process')?.data as TurnProcessItem | undefined;


/** 压缩线：从这一行往下，agent 手里只剩一份摘要（`startedAt` = 压缩开始的时刻）。 */
const compaction = (id: string, startedAt: number): ChatItem =>
  ({ kind: 'compaction', id, seq: 0, compactionId: id, status: 'completed', summary: '', startedAt } as unknown as ChatItem);
const DONE: TranscriptTurn['outcome'] = { kind: 'done' };
const FULL = turn('t1', [user('u1'), thinking('th1'), tool('c1'), reply('a-mid', 'partial'), tool('c2'), reply('a1')], DONE);

describe('initial non-conversation transcript', () => {
  it('classic (switch off) emits every row exactly as before', () => {
    const units = flattenTier([FULL], ctxWith({}), SEGMENTERS);
    expect(ids(units)).toEqual(['u1', 'th1', 'c1', 'a-mid', 'c2', 'a1']);
    expect(kinds(units)).not.toContain('turn-process');
  });

  it('a cancelled turn keeps its rows and its outcome line, no header', () => {
    const cancelled = turn('t3', [user('u3'), tool('c3'), reply('a3')], { kind: 'cancelled', reason: 'cancelled' });
    const units = flattenTier([cancelled], ctxWith({}), SEGMENTERS);
    expect(ids(units)).toEqual(['u3', 'c3', 'a3', 't3:outcome']);
  });

  it('初始非对话投影收到内容后不再显示占位', () => {
    const units = flattenTier([FULL], ctxWith({ active: true }), SEGMENTERS);
    expect(kinds(units)).not.toContain('turn-process');
    expect(ids(units)).toContain('c1');
  });

  // owner 10-07:上游首字节常常几十秒,那段时间里这一轮只有用户那一句 —— 头从这一刻就在(`pendingTurnHeader`)。
  // owner 10-23:还没有可折的过程时它是占位,写「正在思考…」、不数秒(`placeholderTurnHeader`)。
  it('活动层只有用户那一句:头已经在、只占位不数秒', () => {
    const live = turn('t12', [user('u12')], undefined, { startedAt: 7_000 });
    const units = flattenTier([live], ctxWith({ active: true }), SEGMENTERS);
    expect(ids(units)).toEqual(['u12', turnProcessId('t12')]);
    expect(header(units)).toMatchObject({ live: true, placeholder: true, turnId: 't12' });
    expect(header(units)).not.toHaveProperty('startedAt');
    expect(header(units)).not.toHaveProperty('withBody');
  });

  // 乐观行(发出了、真的那一轮还没开出,新会话可能还在建立)与真开出来的一轮,头一样是占位。
  it('乐观行与刚开出的真一轮:头都是占位,不计时', () => {
    const sentAt = new Date(2026, 9, 16, 9, 30).getTime();
    const units = flattenTier([pendingPromptTurn({ id: 'p1', text: 'hi', sentAt })], ctxWith({ active: true }), SEGMENTERS);
    expect(ids(units)).toEqual(['p1', turnProcessId('pending:p1:turn')]);
    expect(header(units)).toMatchObject({ live: true, placeholder: true });
    expect(header(units)).not.toHaveProperty('startedAt');
    const real = flattenTier([turn('t15', [user('u15')], undefined, { startedAt: sentAt })], ctxWith({ active: true }), SEGMENTERS);
    expect(header(real)).toMatchObject({ live: true, placeholder: true });
    expect(header(real)).not.toHaveProperty('startedAt');
  });

  it('有答案而无过程时不留空头，最后空轮保留收到确认', () => {
    const answered = turn('t13', [user('u13'), reply('a13', 'on it')], DONE, { startedAt: 7_000, endedAt: 9_000 });
    expect(kinds(flattenTier([answered], ctxWith({}), SEGMENTERS))).not.toContain('turn-process');
    const settled = turn('t14', [user('u14')], DONE, { startedAt: 7_000, endedAt: 9_000 });
    expect(header(flattenTier([settled], ctxWith({}), SEGMENTERS))).toMatchObject({ id: 't14:process', empty: true });
  });
});

describe('#6006 input navigation through process folds', () => {
  it.each([false, true])('keeps every later input addressable when active=%s', (active) => {
    const t = turn('t', [
      user('first'), tool('work1'), reply('progress'),
      user('group', '<gugu_delivery route="chat"><![CDATA[group input]]></gugu_delivery>'),
      tool('work2'), user('topic'), reply('final'),
    ], { kind: 'done' });
    const units = flattenTier([t], ctxWith({ active, agentConversation: true }), SEGMENTERS);
    expect(ids(units)).toEqual(expect.arrayContaining(['first', 'group', 'topic', 'final']));
    // The fix must not disable process folding to make navigation pass.
    if (!active) expect(ids(units)).not.toContain('work1');
  });
});

// 时间头上的秒数:固定的 now,❌ 读墙钟(挂载后的 DOM 读数只判「有秒数」,数对不对在这里判)。
describe('turnProcessLabel', () => {
  const t = defaultChatTranslator;
  it('跑着:从这一轮开始到 now 的时长', () => {
    expect(turnProcessLabel({ live: true, startedAt: 10_000 }, 26_400, t)).toBe('Worked for 16s');
    expect(turnProcessLabel({ live: true, startedAt: 10_000 }, 72_000, t)).toBe('Worked for 1m02s');
  });
  it('占位 ⇒ 正在思考,❌ 编一个时长', () => {
    expect(turnProcessLabel({ live: true, placeholder: true }, 26_400, t)).toBe('Thinking…');
  });
  it('跑着、有过程但不知道起点(回放来的一轮)⇒ 处理中,❌ 冒充「正在思考」', () => {
    expect(turnProcessLabel({ live: true }, 26_400, t)).toBe('Working…');
  });
  it('落定:总时长,与 now 无关', () => {
    expect(turnProcessLabel({ startedAt: 10_000, endedAt: 52_000 }, 999_999, t)).toBe('Took 42s');
  });
  it('now 比起点还早(时钟往回跳)⇒ 0s,❌ 负数', () => {
    expect(turnProcessLabel({ live: true, startedAt: 10_000 }, 9_000, t)).toBe('Worked for 0s');
  });
  it('启动中:带上在哪一步;没有步骤或在连模型服务时只说那一句', () => {
    expect(turnProcessLabel({ live: true, starting: 'starting:engine', startedAt: 10_000 }, 26_400, t)).toBe('Starting · starting engine');
    expect(turnProcessLabel({ live: true, starting: 'restoring:session' }, 26_400, t)).toBe('Restoring · opening session');
    expect(turnProcessLabel({ live: true, starting: 'restoring' }, 26_400, t)).toBe('Restoring');
    expect(turnProcessLabel({ live: true, starting: 'connecting' }, 26_400, t)).toBe('Connecting to Gugu model service');
  });
});

describe('tool-only completion reading (#7324)', () => {
  const clock = { startedAt: 10_000, endedAt: 17_000 };
  const reading = (turns: TranscriptTurn[], active = false) =>
    flattenTier(turns, ctxWith({ active }), SEGMENTERS)
      .find((unit) => unit.kind === 'turn-completion')?.data as TurnCompletionItem | undefined;

  it('uses an actual successful turn ending, not a successful tool result', () => {
    const items = [user('u'), tool('send')];
    expect(reading([turn('t', items, DONE, clock)])?.text).toBe('bash');
    expect(reading([turn('t', items, undefined, clock)], true)).toBeUndefined();
    expect(reading([turn('t', items, undefined, clock)])).toBeUndefined();
  });

  it('keeps final replies and non-successful outcomes on their existing paths', () => {
    expect(reading([turn('t', [user('u'), tool('send'), reply('a')], DONE, clock)])).toBeUndefined();
    for (const outcome of [{ kind: 'cancelled' }, { kind: 'error' }] as const) {
      const units = flattenTier([turn('t', [user('u'), tool('send')], outcome, clock)], ctxWith({}), SEGMENTERS);
      expect(header(units)).toBeUndefined();
      expect(kinds(units)).toContain('turn-outcome');
    }
  });

  it.each(['', '  ', '[NO_REPLY]', '[NO_REPLY][NO_REPLY]', ' [NO_REPLY]\n'])('does not treat %j as a visible closing reply', (text) => {
    expect(reading([turn('t', [user('u'), tool('send'), reply('a', text)], DONE, clock)])?.text).toBe('bash');
  });

  it('places actions after a final tool even when the agent spoke before calling it', () => {
    expect(reading([turn('t', [user('u'), reply('preface', 'I will send the reply'), tool('send')], DONE, clock)])?.text)
      .toBe('I will send the reply\n\nbash');
  });
});

describe('agent conversation segment process', () => {
  const process = (units: ReturnType<typeof flattenTier>) => units.map(unit => unit.kind === 'turn-process' ? unit.data : (unit.data as ChatMessage).conversationProcess).find(Boolean) as ChatMessage['conversationProcess'];
  const completed = () => turn('footer', [user('u'), thinking('think'), tool('call'), reply('answer')],
    { kind: 'done', reason: 'end_turn' }, { startedAt: 1000, endedAt: 25000 });
  const conversation = (record: TranscriptTurn, active = false, open = false) => flattenTier([record], ctxWith({ active, agentConversation: true,
    isTurnProcessExpanded: () => open }), SEGMENTERS).flatMap(unit => unit.children ?? [unit]);
  it('binds every completed segment to its stable process head, with only tools counted', () => {
    const units = conversation(completed());
    expect(ids(units).indexOf('footer:process:head')).toBe(ids(units).indexOf('answer') - 1);
    expect(process(units)).toMatchObject({ id: turnProcessId('footer'), startedAt: 1000, endedAt: 25000, steps: 1 });
    expect(units.find(unit => unit.itemId === 'answer')?.data).toMatchObject({ conversationPart: 'body', conversationHead: 'footer:process:head' });
    expect(ids(units)).not.toContain('call');
  });
  it('keeps semantic summaries and disclosed steps in their original order above the reply', () => {
    const units = conversation(completed(), false, true);
    expect(ids(units)).toEqual(['u', 'footer:process:head', 'footer:run:think', 'think', 'call', 'answer']);
  });
  it('keeps a live reply visible when its process is collapsed', () => {
    const running = turn('running', [user('u'), reply('answer'), tool('search')]);
    const open = conversation(running, true);
    expect(process(open)?.live).toBe(true);
    expect((open.find(unit => unit.itemId === 'answer')?.data as ChatMessage).conversationNarration).toBeUndefined();
    expect(ids(open).indexOf('search')).toBeLessThan(ids(open).indexOf('answer'));
    const closed = conversation(running, true, true);
    expect(ids(closed)).toContain('answer');
    expect(ids(closed)).not.toContain('search');
  });
  it('shows the latest words while running and preserves earlier narration after settling', () => {
    const initial = reply('commentary', '我现在去查一查。');
    const record = turn('weather', [user('u'), initial, tool('search'), reply('result', '北京今天晴')], DONE, { startedAt: 1000, endedAt: 9000 });
    for (const active of [true, false]) {
      const units = conversation(record, active, !active);
      expect(units.filter(unit => (unit.data as ChatMessage).conversationPart === 'body').map(unit => unit.itemId)).toEqual(['result']);
      expect(units.filter(unit => (unit.data as ChatMessage).conversationNarration).map(unit => unit.itemId)).toEqual(['commentary']);
    }
    expect(initial).not.toHaveProperty('conversationNarration');
  });
  it('seals each message_send into its own chronological segment', () => {
    const sent = (call: string, id: string): ChatMessage => reply(`${call}:sent:${id}`, id);
    const record = turn('sends', [user('u'), tool('call'), sent('call', 'm1'), tool('call2'), sent('call2', 'm2'), reply('answer')], DONE,
      { startedAt: 1000, endedAt: 9000 });
    for (const open of [false, true]) {
      const units = conversation(record, false, open);
      const bodies = units.filter(unit => (unit.data as ChatMessage).conversationPart === 'body');
      expect(bodies.map(unit => unit.itemId)).toEqual(['call:sent:m1', 'call2:sent:m2', 'answer']);
      expect(units.filter(unit => (unit.data as ChatMessage).conversationPart === 'head')).toHaveLength(3);
      expect(bodies.every(unit => !!(unit.data as ChatMessage).conversationHead)).toBe(true);
      expect(ids(units)).not.toContain('call');
      expect(ids(units)).not.toContain('call2');
    }
  });
  // Option A (owner 2026-11-30, keeping #2587): a compaction is a step of its turn; a turn that only compacts is that step.
  it('draws a turn that only compacts as its compaction step, with no process header, live and settled', () => {
    for (const status of ['in_progress', 'completed'] as const) {
      const record = turn('compact', [user('u'), { ...compaction('cp', 1000), status } as ChatItem], status === 'completed' ? DONE : undefined, { startedAt: 1000 });
      const units = conversation(record, status === 'in_progress');
      expect(kinds(units)).toEqual(['message', 'compaction']);
      expect(process(units)).toBeUndefined();
    }
  });
  it('keeps a mid-turn compaction as its own step inside the process, out of the tool sentence', () => {
    const record = turn('auto', [user('u'), bash('b1'), compaction('cp', 2000), bash('b2'), reply('answer')], DONE, { startedAt: 1000, endedAt: 9000 });
    expect(ids(conversation(record))).not.toContain('cp');
    const open = conversation(record, false, true);
    expect(ids(open)).toContain('cp');
    const runs = open.filter(unit => unit.kind === 'tool-run').map(unit => (unit.data as { label: string }).label);
    expect(runs.join(' ')).not.toMatch(/compact/i);
    expect(ids(open).indexOf('cp')).toBeLessThan(ids(open).indexOf('answer'));
  });
  it('counts work on a live process-only segment, and collapses its body', () => {
    const record = turn('busy', [user('u'), tool('a'), tool('b'), tool('c')], undefined, { startedAt: 1000 });
    const units = conversation(record, true);
    expect(process(units)).toMatchObject({ steps: 3, live: true });
    expect(conversation(record, true, true).length).toBeLessThan(units.length);
  });
  it('keeps runtime triggers out of both observable process paths', () => {
    for (const trigger of [{ kind: 'delivery' as const, chatIds: ['g1'] }, { kind: 'schedule' as const }, { kind: 'agent' as const }]) {
      for (const speech of [[], [reply('said')]]) {
        const record = { ...turn('t', [user('u'), tool('a'), ...speech]), trigger };
        expect(process(conversation(record, true))).not.toHaveProperty('trigger');
        expect(process(conversation(record))).not.toHaveProperty('trigger');
      }
    }
    expect(process(conversation(turn('bg', [reply('said'), tool('a')]), true))).not.toHaveProperty('trigger');
    expect(process(conversation(turn('owner', [user('u'), tool('a')]), true))).not.toHaveProperty('trigger');
  });
  it('summarizes single tools and uses speech to separate consecutive tool groups', () => {
    const record = turn('pings', [user('u'), bash('p1'), reply('mid'), bash('p2'), reply('final')], DONE);
    const units = conversation(record, false, true);
    expect(units.filter(unit => unit.kind === 'tool-run').map(unit => unit.data)).toMatchObject([
      { stepCount: 1, label: 'Ran 1 shell command' }, { stepCount: 1, label: 'Ran 1 shell command' },
    ]);
    expect(ids(units).filter(id => ['p1', 'mid', 'p2', 'final'].includes(id))).toEqual(['p1', 'mid', 'p2', 'final']);
  });
  it.each([true, false])('folds MCP with commands and thinking in a single summary (live: %s)', active => {
    const details = (id: string, name: string): ChatItem => ({
      kind: 'mcp-tool-call', id, seq: 0, toolCallId: id, status: 'done',
      title: name, server: 'gugu', tool: name,
    });
    const record = turn('mcp-run', [
      user('u'), bash('first'), details('session', 'session_get'), thinking('thought'),
      details('catalog', 'catalog_list'), bash('last'), ...(active ? [] : [reply('answer')]),
    ], active ? undefined : DONE);
    const runs = conversation(record, active, !active).filter(unit => unit.kind === 'tool-run');
    expect(runs.map(unit => unit.data)).toMatchObject([
      { stepCount: 5, label: 'Thought 1 time, ran 2 shell commands, called 2 MCP tools' },
    ]);
  });
  it('keeps the failure outcome visible beside the same readable reply/process structure', () => {
    const record = completed(); record.outcome = { kind: 'error', reason: 'prompt_failed' };
    const units = conversation(record, false, true);
    expect(ids(units)).toContain('call');
    expect(ids(units)).toContain('answer');
    expect(kinds(units)).toContain('turn-outcome');
    expect(process(units)?.live).toBeUndefined();
  });
});


describe('explicit silence completion placement (#1669)', () => {
  const clock = { startedAt: 10_000, endedAt: 17_000 };
  const rows = (text: string, conversation = true) => flattenTier(
    [turn('silent-copy', [user('u'), tool('work'), reply('a', text)], DONE, clock)],
    ctxWith({ agentConversation: conversation }), SEGMENTERS);
  it('keeps the exact existing tool result as an inline silent copy', () => {
    const out = rows('[NO_REPLY]');
    expect(out.filter(row => row.kind === 'turn-process').at(-1)?.data).toMatchObject({ silent: true, silentCopyText: 'bash' });
    expect(out.some(row => row.kind === 'turn-completion')).toBe(false);
  });
  it('leaves ordinary tool-only completion and the classic copy row intact', () => {
    for (const out of [rows(''), rows('[NO_REPLY]', false)]) {
      expect((out.find(row => row.kind === 'turn-completion')?.data as TurnCompletionItem).text).toBe('bash');
      expect(out.some(row => (row.data as TurnProcessItem).silentCopyText !== undefined)).toBe(false);
    }
  });
  it('leaves a visible closing reply on its existing message path', () => {
    const out = rows('Done');
    expect(out.some(row => row.kind === 'turn-completion')).toBe(false);
    expect(out.some(row => (row.data as TurnProcessItem).silentCopyText !== undefined)).toBe(false);
    expect(out.some(row => row.kind === 'message' && (row.data as ChatMessage).text === 'Done')).toBe(true);
  });
});


it('keeps the silent roster standalone when its process children are expanded', () => {
  const process = { kind: 'turn-process', id: 'silent-owner', turnId: 'turn', silent: true, silentCopyText: 'bash' } as const;
  const head = unit('turn-process', process, process, { key: 'self' });
  const child = unit('conversation-process-steps', tool('child'), { id: 'steps' }, { key: 'self' });
  child.conversationProcessOwner = process.id;
  expect(conversationBackgroundOwner([head, child])).toBeNull();
});

describe('conversation fold boundary', () => {
  const record = turn('retirement', [user('prompt'), tool('work'), reply('answer', 'Finished.')], DONE);
  it('uses the non-conversation placeholder only while waiting for the first visible work', () => {
    const waiting = turn('retirement', [user('prompt')]);
    expect(pendingTurnHeader(waiting, true)).toEqual({ header: { id: 'retirement:process', live: true, placeholder: true }, at: 1 });
    expect(pendingTurnHeader(waiting, false)).toBeNull();
    expect(pendingTurnHeader(record, true)).toBeNull();
  });

  it('keeps the warm mount default and the host-applied conversation layout distinct', () => {
    const forLayout = (layout: ChatLayout) => ctxWith({
      agentConversation: layout.agentConversation,
    });
    const mounting = forLayout(DEFAULT_LAYOUT);
    expect(mounting.agentConversation).toBeUndefined();
    expect(DEFAULT_LAYOUT.preset).toBe('single');
    expect(ids(flattenTier([record], mounting, SEGMENTERS))).toEqual(['prompt', 'work', 'answer']);

    const ready = forLayout({ preset: 'double', userGutter: 0, agentConversation: true });
    const shown = flattenTier([record], ready, SEGMENTERS);
    expect(ids(shown)).toEqual(['prompt', 'retirement:process:head', 'answer']);
    expect(shown.map(unit => unit.kind)).toEqual(['message', 'message', 'message']);
    expect(shown.at(-1)?.data).toMatchObject({ conversationPart: 'body', text: 'Finished.' });
    const opened = flattenTier([record], { ...ready, isTurnProcessExpanded: id => id === 'retirement:process' }, SEGMENTERS);
    expect(ids(opened)).toEqual(['prompt', 'retirement:process:head', 'retirement:process:steps', 'answer']);
    expect(opened[2]?.children?.map(unit => unit.itemId)).toEqual(['retirement:run:work']);
  });
});
