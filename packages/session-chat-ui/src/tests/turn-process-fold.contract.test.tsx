/** @jsxImportSource solid-js */
import { describe, expect, it } from 'vitest';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import { turnProcessUnitDef } from '@session-chat/components/rows/turn-process/turn-process.def';
import { createChatCaches } from '@session-chat/core/caches';
import type { MeasureCtx } from '@session-chat/core/define';
import type { ChatMessage, TranscriptTurn } from '@session-chat/model';
import { createChatState } from '@session-chat/state/chat-state';
import { turnProcessId } from '@session-chat/state/flatten';
import { until, untilStable } from '../../../../tests/support/awaitCondition';
import { runningText } from '@session-chat/styles/effects.css';

/**
 * 视图落定(#6346):等事实,不数固定帧数。行集合由虚拟列表在调度帧里投影(viewHeight 来自
 * ResizeObserver),折叠/展开还带 200ms 的高度 tween —— 都不是帧数能保证的。等行数与画布高度在连续若干帧里
 * 不再变(字体已由 contract-setup 在所有用例之前加载完,不是这里的变量)。
 * 调用前先等「这次操作已经开始生效」的事实(行数越过阈值 / 头出现),免得在变化开始前就判定稳定。
 */
async function settled(host: HTMLElement): Promise<void> {
  await untilStable('transcript rows settle', () => {
    const canvas = host.querySelector<HTMLElement>('[data-chat-canvas]');
    return [canvas?.querySelector('[data-chat-rows]')?.childElementCount ?? -1, canvas?.offsetHeight ?? -1];
  });
}

const msg = (id: string, seq: number, role: ChatMessage['role'], text: string): ChatMessage => ({
  kind: 'message',
  id,
  seq,
  role,
  text,
});
describe('一轮开始了、还没有可折的过程:头占位', () => {
  const STARTED_AT = Date.now() - 7_000;
  const ONLY_PROMPT: TranscriptTurn = {
    id: 'pending-1',
    seq: 3,
    initiator: 'user',
    startedAt: STARTED_AT,
    items: [msg('pu1', 0, 'user', 'Work out 89 times 64')] as TranscriptTurn['items'],
  } as TranscriptTurn;
  const thinking = {
    kind: 'thinking', id: 'pth1', seq: 1, segmentId: 'pth1', text: 'Multiplying first.', status: 'thinking', startedAt: STARTED_AT + 5_000,
  } as TranscriptTurn['items'][number];

  it('保留初始单栏的占位、微光和测量；收到思考以后让位', async () => {
    const ctx = createChatContext({ locale: () => 'en-US' });
    const state = createChatState(ctx);
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;top:0;left:0;width:800px;height:600px;';
    document.body.appendChild(host);
    const view = createChatView({ context: ctx, state, parent: host });
    const header = () => host.querySelector<HTMLElement>('[data-slot="turn-process"]');
    const thinkingRow = () => host.querySelector('[data-row-kind="thinking"]');
    try {
      state.transcript.activeTurn.set(ONLY_PROMPT);
      await until('pending turn header mounts', () => header() != null);
      await settled(host);
      const h = header()!;
      expect(h.dataset.live).toBe('true');
      expect(h.dataset.turnId).toBe(ONLY_PROMPT.id);
      expect(h.textContent).toMatch(/Working for \d+s/);
      // 占位下面没有可展开的东西:❌ 一个点了没反应的箭头
      expect(h.querySelector('[data-collapse-id]')).toBeNull();
      const label = h.querySelector('[data-slot="collapse-header"] > span') as HTMLElement;
      expect(label.classList.contains(runningText)).toBe(true);
      const mctx: MeasureCtx = { theme: ctx.theme, width: 640, isCollapsed: () => false, expanded: () => false, caches: createChatCaches(), expandedId: null };
      const item = { kind: 'turn-process' as const, id: turnProcessId(ONLY_PROMPT.id), turnId: ONLY_PROMPT.id, live: true, placeholder: true };
      expect(h.offsetHeight).toBe(turnProcessUnitDef.measure(item, mctx, turnProcessUnitDef.vars!));

      state.transcript.activeTurn.set({ ...ONLY_PROMPT, items: [...ONLY_PROMPT.items, thinking] } as TranscriptTurn);
      await until('thinking row mounts', () => thinkingRow() != null);
      // The placeholder stays for its fade-out as an inert copy before it is gone.
      await until('pending turn header leaves', () => header() == null);
    } finally {
      view.dispose();
      ctx.dispose();
      state.dispose();
      document.body.removeChild(host);
    }
  });

  it('末轮空时保留无展开按钮的确认，后面有新轮后收起', async () => {
    const ctx = createChatContext({ locale: () => 'en-US' });
    const state = createChatState(ctx);
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;top:0;left:0;width:800px;height:600px;';
    document.body.appendChild(host);
    const view = createChatView({ context: ctx, state, parent: host });
    try {
      const empty = { ...ONLY_PROMPT, endedAt: STARTED_AT + 1_000, outcome: { kind: 'done' } } as TranscriptTurn;
      state.transcript.history.seed([empty]);
      await until('prompt row mounts', () => (host.textContent ?? '').includes('Work out 89 times 64'));
      await settled(host);
      const acknowledgement = host.querySelector('[data-slot="turn-process"]');
      expect(acknowledgement).not.toBeNull();
      expect(acknowledgement?.querySelector('[data-collapse-id]')).toBeNull();
      state.transcript.history.seed([empty, { id: 'new', seq: empty.seq + 1, initiator: 'user', outcome: { kind: 'done' },
        items: [msg('new-answer', 0, 'assistant', 'New answer')] } as TranscriptTurn]);
      await until('new answer mounts', () => (host.textContent ?? '').includes('New answer'));
      await settled(host);
      expect(host.querySelector('[data-slot="turn-process"]')).toBeNull();
    } finally {
      view.dispose();
      ctx.dispose();
      state.dispose();
      document.body.removeChild(host);
    }
  });
});
