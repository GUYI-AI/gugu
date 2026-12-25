import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createChatContext } from '@session-chat/chat-context';
import { createChatState } from '@session-chat/state/chat-state';
import { createChatView } from '@session-chat/chat-view';
import type { TranscriptTurn } from '@session-chat/model';
import { until, untilStable } from '../../../../tests/support/awaitCondition';

const msg = (id: string, role: 'user' | 'assistant', text: string) => ({ kind: 'message', id, seq: 0, role, text } as const);
const openCall = (id: string, target: { path?: string; url?: string }) => ({
  kind: 'mcp-tool-call',
  id,
  seq: 0,
  toolCallId: id,
  title: 'mcp__gugu__session_open_in_tab',
  server: 'gugu',
  tool: 'session_open_in_tab',
  status: 'done',
  rawInput: JSON.stringify(target),
  outputText: JSON.stringify({ opened: true, ...target, intent: 'pinned' }),
  parentToolCallId: null,
});
const TURN: TranscriptTurn = {
  id: 't1',
  seq: 1,
  initiator: 'user',
  startedAt: 1_000,
  endedAt: 61_000,
  items: [
    msg('u1', 'user', '把今天的调研做成一页汇报'),
    msg('a-mid', 'assistant', '先把资料整理一下。'),
    openCall('o1', { path: '/Users/me/reports/汇报-10-15.html' }),
    openCall('o2', { url: 'https://github.com/nmhjklnm/gugu/issues/7193' }),
    msg('a-final', 'assistant', '汇报做好了,已经在右边打开。'),
  ] as TranscriptTurn['items'],
  outcome: { kind: 'done' },
};

describe('turn outputs on a mounted ChatView', () => {
  it('sit above the final reply as one group and preserve file and page opening', async () => {
    const onOpenOutput = vi.fn();
    const onOutputMenu = vi.fn();
    await page.viewport(1000, 800);
    const ctx = createChatContext({ locale: () => 'en-US' });
    ctx.setLayout({ preset: 'double', userGutter: 72 });
    const state = createChatState(ctx);
    state.transcript.history.seed([TURN]);
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;top:0;left:0;width:720px;height:520px;';
    document.body.appendChild(host);
    const view = createChatView({
      context: ctx,
      state,
      parent: host,
      commands: { onOpenOutput, onOutputMenu, outputOpenMode: () => ({ label: '侧边栏', menu: true }) },
    });
    const cards = () => Array.from(host.querySelectorAll<HTMLElement>('[data-output-id]'));
    try {
      await until('cards mount', () => cards().length, (n) => n === 2);
      await untilStable('rows settle', () => {
        const canvas = host.querySelector<HTMLElement>('[data-chat-canvas]');
        return [canvas?.querySelector('[data-chat-rows]')?.childElementCount ?? -1, canvas?.offsetHeight ?? -1];
      });
      const finalReply = Array.from(host.querySelectorAll<HTMLElement>('[data-chat-canvas] [data-chat-rows] > *')).find((row) =>
        row.textContent?.includes('汇报做好了')
      );
      expect(finalReply, 'final reply row').toBeDefined();
      expect(host.querySelectorAll('[data-slot="turn-outputs"]')).toHaveLength(1);
      for (const card of cards()) {
        expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(finalReply!.getBoundingClientRect().top + 0.5);
      }
      expect(cards()[0]!.textContent).toContain('汇报-10-15.html');

      await page.screenshot({ element: host, path: '__screenshots__/turn-outputs-cards.png' });
      expect(cards()[0]!.offsetWidth).toBe(260);
      expect(cards()[1]!.offsetLeft - cards()[0]!.offsetLeft).toBe(268);
      host.style.width = '390px';
      await untilStable('rows settle at phone width', () => cards().map((card) => card.getBoundingClientRect().width));
      for (const card of cards()) expect(card.getBoundingClientRect().right).toBeLessThanOrEqual(390.5);
      await page.screenshot({ element: host, path: '__screenshots__/turn-outputs-cards-phone.png' });

      const mode = cards()[0]!.querySelector<HTMLElement>('[data-slot="file-card-open-with"]')!;
      expect(mode.title).toBe('侧边栏');
      mode.click();
      expect(onOutputMenu).toHaveBeenCalledWith(expect.objectContaining({ anchor: mode }));
      // 阴控:点「⋯」只弹菜单,❌ 同时按默认方式打开
      expect(onOpenOutput).not.toHaveBeenCalled();

      // The whole card opens, its padding included; the ⋯ stays on top of it.
      const box = cards()[0]!.getBoundingClientRect(), end = mode.getBoundingClientRect();
      const hit = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('button');
      const main = cards()[0]!.querySelector<HTMLButtonElement>('button[data-pane-opener]')!;
      expect([hit(box.left + 3, box.top + box.height / 2), hit(box.left + 60, box.bottom - 2)]).toEqual([main, main]);
      expect(hit(end.left + 14, end.top + 14)).toBe(mode);
      main.click();
      expect(onOpenOutput).toHaveBeenCalledWith(
        expect.objectContaining({ output: { kind: 'file', path: '/Users/me/reports/汇报-10-15.html' } })
      );
      cards()[1]!.querySelector<HTMLButtonElement>('button[data-pane-opener]')!.click();
      expect(onOpenOutput).toHaveBeenLastCalledWith(
        expect.objectContaining({ output: { kind: 'page', url: 'https://github.com/nmhjklnm/gugu/issues/7193' } })
      );
    } finally {
      view.dispose();
      host.remove();
    }
  });

  // #7305(owner 10-16 截图:停止键亮着,对话最后已经挂出两张卡):卡是这一轮交出来的东西,跑完或被停下才出。
  it('while the turn is still running there is no card; it appears once the turn settles', async () => {
    await page.viewport(1000, 800);
    const ctx = createChatContext({ locale: () => 'en-US' });
    ctx.setLayout({ preset: 'double', userGutter: 72 });
    const state = createChatState(ctx);
    const { endedAt: _endedAt, outcome: _outcome, ...running } = TURN;
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;top:0;left:0;width:720px;height:520px;';
    document.body.appendChild(host);
    const view = createChatView({ context: ctx, state, parent: host, commands: { onOpenOutput: () => undefined } });
    const cards = () => host.querySelectorAll('[data-output-id]').length;
    const canvasText = () => host.querySelector<HTMLElement>('[data-chat-canvas]')?.textContent ?? '';
    try {
      state.transcript.activeTurn.set({ ...running, items: running.items.slice(0, -1) });
      await until('running turn renders', canvasText, (text) => text.includes('先把资料整理一下'));
      await untilStable('running rows settle', () => [host.querySelector('[data-chat-canvas] [data-chat-rows]')?.childElementCount ?? -1, cards()]);
      await page.screenshot({ element: host, path: '__screenshots__/turn-outputs-running.png' });
      expect(cards(), 'cards while the turn is running').toBe(0);

      // 跑到最后一帧(回复也到了),还没结算:仍然没有卡
      state.transcript.activeTurn.set(running);
      await until('final reply renders', canvasText, (text) => text.includes('汇报做好了'));
      expect(cards(), 'cards on the last frame before settle').toBe(0);
      // 结算走产品那条路:最后一帧留在活动层,对账回来的 seed 把结算好的这一轮放进已提交层(acp-chat-store._refreshHistory)
      state.transcript.history.seed([TURN]);
      await until('cards mount after the turn settles', cards, (n) => n === 2);
      await page.screenshot({ element: host, path: '__screenshots__/turn-outputs-settled.png' });
    } finally {
      view.dispose();
      host.remove();
    }
  });
});

const pixel = { mimeType: 'image/gif', data: 'R0lGODlhAQABAAAAACwAAAAAAQABAAA=' };
const screenshot = {
  kind: 'mcp-tool-call', id: 'shot', seq: 3, toolCallId: 'shot', title: 'mcp__browser_use__browser_take_screenshot',
  server: 'browser_use', tool: 'browser_take_screenshot', status: 'running',
} as const;

for (const theme of ['light', 'dark'] as const) {
  it(`${theme}: resolves a generated image in its original tile across a user steer`, async () => {
    const ctx = createChatContext({ locale: () => 'en-US' });
    ctx.setLayout({ preset: 'double', userGutter: 72, agentConversation: true });
    const state = createChatState(ctx);
    const onViewAttachment = vi.fn();
    const host = document.createElement('div');
    host.classList.add(theme === 'dark' ? 'emdark' : 'emlight');
    host.style.cssText = 'position:fixed;inset:0;width:960px;height:760px;background:var(--chat-bg);color:var(--chat-fg)';
    document.body.appendChild(host);
    const view = createChatView({ context: ctx, state, parent: host, commands: { onViewAttachment } });
    const call = { kind: 'unknown-tool-call', id: 'generate', seq: 1, toolCallId: 'call-1', at: Date.now() - 5_000,
      title: 'image_gen.imagegen', name: 'image_gen.imagegen', toolKind: 'other', status: 'running' } as const;
    const steer = { ...msg('u2', 'user', 'Make the next version warmer.'), seq: 2 };
    const edit = { ...call, id: 'edit', toolCallId: 'call-2', seq: 3, at: Date.now() };
    const start = msg('u1', 'user', 'Draw a bookstore in the rain.');
    const active = { id: 't-img', seq: 1, initiator: 'user', startedAt: 100, items: [start, call] } satisfies TranscriptTurn;
    const tile = () => host.querySelector<HTMLElement>('[data-output-id="generate:image:0"]');
    try {
      state.transcript.activeTurn.set(active);
      await until('generation reserves the first slot', () => tile()?.dataset.state, value => value === 'pending');
      const placeholder = tile()?.querySelector('[data-slot="output-pending"]');
      expect(placeholder?.querySelector('[role="status"]')?.textContent).toContain('Generating image');
      expect(tile()?.querySelector('button')?.disabled).toBe(true);
      expect(tile()?.querySelector('[role="progressbar"]')).toBeNull();
      const outputRow = () => tile()?.closest<HTMLElement>('[data-row-kind="turn-outputs"]');
      const originalRowId = outputRow()?.dataset.itemId;
      expect(originalRowId).toBeTruthy();
      await page.screenshot({ element: host, path: `__screenshots__/image-generation-${theme}-running.png` });

      state.transcript.activeTurn.set({ ...active, items: [start, call, steer, edit] });
      const followup = () => host.querySelector('[data-agent-conversation-message="u2"]');
      const next = () => host.querySelector('[data-output-id="edit:image:0"]');
      await until('both segments render', () => !!followup() && !!next(), Boolean);
      expect(tile()?.dataset.state).toBe('pending');
      expect(outputRow()?.dataset.itemId).toBe(originalRowId);
      expect(Number.parseFloat(tile()!.style.getPropertyValue('--output-delay'))).toBeLessThanOrEqual(-5_000);
      expect(tile()!.compareDocumentPosition(followup()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(followup()!.compareDocumentPosition(next()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const pending = tile();

      const completed = { ...call, status: 'done' as const, images: [pixel], completedAt: Date.now() - 2_000 };
      state.transcript.activeTurn.set({ ...active, items: [start, completed, steer, edit] });
      await until('the existing tile shows the completed image', () => tile()?.querySelector('img')?.naturalWidth, value => value === 1);
      expect(tile()).toBe(pending);
      expect(tile()?.querySelector('[data-slot="output-pending"]')).toBeNull();
      if (window.matchMedia('(prefers-reduced-motion: no-preference) and (forced-colors: none)').matches) {
        expect(tile()?.querySelector('img')?.getAnimations().some(animation => animation.playState === 'running')).toBe(true);
      }
      expect(outputRow()?.dataset.itemId).toBe(originalRowId);

      const reply = { ...msg('a1', 'assistant', 'The first illustration is ready.'), seq: 4 };
      state.transcript.activeTurn.set({ ...active, items: [start, completed, steer, edit, reply] });
      await until('the reply appears', () => host.textContent, value => value?.includes(reply.text) ?? false);
      expect(outputRow()?.dataset.itemId).toBe(originalRowId);
      expect(tile()!.compareDocumentPosition(followup()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(host.querySelectorAll('[data-slot="turn-outputs"]')).toHaveLength(2);
      tile()?.querySelector('button')?.click();
      expect(onViewAttachment).toHaveBeenCalledWith(expect.objectContaining({ source: 'tool-output',
        attachment: expect.objectContaining({ dataUrl: `data:${pixel.mimeType};base64,${pixel.data}` }) }));
      await page.screenshot({ element: host, path: `__screenshots__/image-generation-${theme}-finished.png` });
    } finally {
      view.dispose();
      host.remove();
    }
  });
}

it('puts a typed call in the original segment and replaces it there after a steer', async () => {
  const ctx = createChatContext({ locale: () => 'en-US' });
  ctx.setLayout({ preset: 'double', userGutter: 72, agentConversation: true });
  const state = createChatState(ctx);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;width:680px;height:780px;';
  document.body.appendChild(host);
  const onViewAttachment = vi.fn();
  const view = createChatView({ context: ctx, state, parent: host, commands: { onViewAttachment } });
  const output = () => host.querySelector<HTMLElement>('[data-output-id="shot:image:0"]');
  const items = [msg('start', 'user', 'Capture the document'), screenshot, msg('steer', 'user', 'Use the second page')];
  const active = (steps: unknown[]) => ({ id: 'test', seq: 0, initiator: 'user' as const, startedAt: 100, items: steps.map((item, seq) => ({ ...(item as object), seq })) as TranscriptTurn['items'] });
  try {
    state.transcript.activeTurn.set(active(items));
    await until('the capture has a slot', () => output()?.dataset.state, value => value === 'pending');
    const id = output()!.dataset.outputId;
    const boundary = host.querySelector('[data-agent-conversation-message="steer"]')!;
    expect(output()!.compareDocumentPosition(boundary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    state.transcript.activeTurn.set(active([items[0], { ...screenshot, status: 'done', images: [pixel] }, items[2],
      msg('end', 'assistant', 'The capture is ready.')]));
    await until('the image replaces its slot', () => output()?.querySelector('img')?.complete, Boolean);
    expect(output()?.dataset.outputId).toBe(id);
    expect(output()!.compareDocumentPosition(boundary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    output()?.querySelector('button')?.click();
    expect(onViewAttachment).toHaveBeenCalledWith(expect.objectContaining({
      source: 'tool-output', attachment: expect.objectContaining({ dataUrl: `data:${pixel.mimeType};base64,${pixel.data}` }),
    }));
  } finally {
    view.dispose();
    host.remove();
  }
});

it('reads only the referenced image and gives the viewer its bytes', async () => {
  const ctx = createChatContext({ locale: () => 'en-US' });
  ctx.setLayout({ preset: 'double', userGutter: 72 });
  const state = createChatState(ctx);
  const readToolImage = vi.fn(async () => pixel);
  const onViewAttachment = vi.fn();
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;width:680px;height:670px;';
  document.body.appendChild(host);
  state.transcript.history.seed([{ ...TURN, items: [
    TURN.items[0], { ...screenshot, status: 'done', imageRefs: [{ mimeType: pixel.mimeType, chars: pixel.data.length }] },
    { ...TURN.items.at(-1)!, seq: 4 },
  ] as TranscriptTurn['items'] }]);
  const view = createChatView({ context: ctx, state, parent: host, commands: { readToolImage, onViewAttachment } });
  try {
    const picture = () => host.querySelector<HTMLImageElement>('[data-output-id="shot:image:0"] img');
    await until('the archived result renders', () => picture()?.naturalWidth, width => width === 1);
    expect(readToolImage).toHaveBeenCalledExactlyOnceWith('shot', 0);
    picture()!.closest('button')!.click();
    expect(onViewAttachment).toHaveBeenCalledOnce();
  } finally {
    view.dispose();
    host.remove();
  }
});

it('draws an opened image from its own bytes and keeps the icon when they cannot be read', async () => {
  const ctx = createChatContext({ locale: () => 'en-US' });
  ctx.setLayout({ preset: 'double', userGutter: 72 });
  const state = createChatState(ctx);
  const png = new Blob([Uint8Array.from(atob(pixel.data), (c) => c.charCodeAt(0))], { type: pixel.mimeType });
  const readOutputImage = vi.fn(async (output: { kind: string; path?: string }) => {
    if (output.path?.endsWith('missing.png')) throw new Error('gone');
    return output.path?.endsWith('.png') ? png : null;
  });
  const onOpenOutput = vi.fn();
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;width:680px;height:670px;';
  document.body.appendChild(host);
  state.transcript.history.seed([{ ...TURN, items: [
    TURN.items[0],
    openCall('o1', { path: '/Users/me/reports/系统架构.png' }),
    openCall('o2', { path: '/Users/me/reports/missing.png' }),
    openCall('o3', { path: '/Users/me/reports/汇报.html' }),
    TURN.items.at(-1),
  ] as TranscriptTurn['items'] }]);
  const view = createChatView({ context: ctx, state, parent: host, commands: { readOutputImage, onOpenOutput } });
  const card = (id: string) => host.querySelector<HTMLElement>(`[data-output-id="${id}:opened"]`);
  try {
    await until('the opened image draws', () => card('o1')?.querySelector('img')?.naturalWidth, (width) => width === 1);
    expect(card('o1')!.querySelector('img')!.src).toMatch(/^blob:/);
    expect(card('o1')!.querySelector('[data-file-icon]')).toBeNull();
    await until('the unreadable image settles', () => readOutputImage.mock.calls.length, (n) => n === 2);
    expect(card('o2')!.querySelector('img')).toBeNull();
    expect(card('o2')!.querySelector('[data-file-icon="image"]')).not.toBeNull();
    // Only images are read; a document keeps its mark.
    expect(readOutputImage.mock.calls.map(([output]) => output.path)).not.toContain('/Users/me/reports/汇报.html');
    expect(card('o3')!.querySelector('img')).toBeNull();
    card('o1')!.querySelector('button')!.click();
    expect(onOpenOutput).toHaveBeenCalledOnce();
  } finally {
    view.dispose();
    host.remove();
  }
});

it('a file that cannot be opened here says why, to the eye, the pointer and a screen reader', async () => {
  const ctx = createChatContext({ locale: () => 'en-US' });
  const state = createChatState(ctx);
  state.transcript.history.seed([TURN]);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;width:680px;height:520px;';
  document.body.appendChild(host);
  const view = createChatView({ context: ctx, state, parent: host, commands: { onOpenOutput: () => undefined, outputUnavailable: () => 'Opens only on the device' } });
  const button = () => host.querySelector<HTMLButtonElement>('[data-output-id] > button');
  try {
    await until('the card mounts', () => !!button());
    expect(button()!.disabled).toBe(true);
    expect(button()!.hasAttribute('aria-label'), 'a label would hide the reason from a screen reader').toBe(false);
    expect(button()!.textContent).toContain('Opens only on the device');
    expect(button()!.parentElement!.title).toBe('Opens only on the device');
  } finally {
    view.dispose();
    host.remove();
  }
});
