/** @jsxImportSource solid-js */
/**
 * Chromium contract for the `base` layout user pill (#4874 「对话视图」).
 *
 * Three things must hold at once, and each is read off the live DOM:
 *   1. measure() === offsetHeight under `base` exactly as under `classic`
 *      (the hug is paint, never layout).
 *   2. The pill sits on the right edge of the row and never enters the gutter.
 *   3. A short message hugs its text; a long one fills what the gutter leaves.
 * `classic` is the positive control: same code path, full-width card.
 */
import { CachesContext } from '@session-chat/components/contexts/CachesContext';
import { CommandsContext } from '@session-chat/components/contexts/CommandsContext';
import { ThemeContext } from '@session-chat/components/contexts/ThemeContext';
import { createChatCaches } from '@session-chat/core/caches';
import { DEFAULT_CONFIG, buildChatTheme } from '@session-chat/core/config';
import type { ChatLayout } from '@session-chat/core/layout/preset';
import type { MeasureCtx, RenderCtx } from '@session-chat/core/define';
import type { ChatMessage } from '@session-chat/model';
import type { ChatCommands } from '@session-chat/commands';
import { render } from 'solid-js/web';
import { describe, expect, it, vi } from 'vitest';
import { cdp } from 'vitest/browser';
import { messageUnitDef, normalizeMessage } from './message.def';

const WIDTH = 640;
const GUTTER = 72;
const SINGLE: ChatLayout = { preset: 'single', userGutter: 0 };
const DOUBLE: ChatLayout = { preset: 'double', userGutter: GUTTER };

const SHORT: ChatMessage = { kind: 'message', id: 'u-short', role: 'user', text: 'Hello, can you help me?' };
const KEPT = '83f78a54-dd2e-464e-a3f2-63830653f64c';
const BRIEF = 'b1f6e0c2-5a3e-4a1d-9c0e-2f4b7c9d8e11';
const LONG: ChatMessage = {
  kind: 'message',
  id: 'u-long',
  role: 'user',
  text: 'Can you refactor the authentication module to use JWT tokens instead of session cookies, and add rate limiting middleware for the API endpoints?',
};

const nextPaint = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

type Reading = {
  computed: number;
  /** 整行的高(附件条 + 气泡)—— `measure()` 报的就是这个数。 */
  dom: number;
  /** 只有气泡那一半。夹住长消息的上限只夹它。 */
  cardH: number;
  /** 这一行画出来的附件 chip 数(#5269)。 */
  chips: number;
  /** 每一枚 chip 画出来的宽高。 */
  boxes: Array<[number, number]>;
  text: string;
  /** 画出来的气泡数:只有附件、没有正文时是 0。 */
  cards: number;
  left: number;
  right: number;
  width: number;
  hostRight: number;
  background: string;
  borderWidth: string;
  actionTop: number;
  actionRight: number;
  cardBottom: number;
  actionButtons: number;
  actionOpacity: string;
  focusedActionOpacity: string;
};

async function mountUser(item: ChatMessage, layout: ChatLayout, commands: ChatCommands = {}, focusActions = false): Promise<Reading> {
  const theme = buildChatTheme(DEFAULT_CONFIG, layout);
  const caches = createChatCaches();
  const measureCtx: MeasureCtx = {
    theme,
    width: WIDTH,
    isCollapsed: () => false,
    expanded: () => false,
    caches,
    expandedId: null,
  };
  const renderCtx: RenderCtx = {
    viewState: { isCollapsed: () => false },
    measureCtx: () => measureCtx,
  };
  const computed = messageUnitDef.measure(item, measureCtx, messageUnitDef.vars!);

  const host = document.createElement('div');
  host.style.width = `${WIDTH}px`;
  // ChatRoot stamps this on its root; the harness has no ChatRoot, so the host
  // plays that role for the paint-side selectors.
  host.dataset.chatLayout = layout.preset;
  document.body.appendChild(host);
  const Comp = messageUnitDef.Render;
  const dispose = render(
    () => (
      <ThemeContext.Provider value={() => theme}>
        <CachesContext.Provider value={caches}>
          <CommandsContext.Provider value={() => commands}>
            <Comp data={item} ctx={renderCtx} vars={messageUnitDef.vars!} />
          </CommandsContext.Provider>
        </CachesContext.Provider>
      </ThemeContext.Provider>
    ),
    host
  );
  try {
    await nextPaint();
    const cards = host.querySelectorAll('[data-user-card]').length;
    const card = host.querySelector<HTMLElement>('[data-user-card]') ?? document.createElement('div');
    // ⚠️ `measure()` 报的是**整行**的高:附件条挂在气泡外面,是气泡的兄弟(#5269)。
    // 量气泡只会量到正文那一半 —— 那正是这几条在附件条搬家后红掉的原因。
    const root = host.firstElementChild as HTMLElement;
    const hostRect = host.getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    const cs = getComputedStyle(card);
    const actions = root.querySelector<HTMLElement>('[data-user-message-actions]');
    const actionButton = actions?.querySelector('button');
    if (!actions || !actionButton) throw new Error('user message actions did not mount');
    const actionOpacity = getComputedStyle(actions).opacity;
    const initialHeight = root.offsetHeight;
    if (focusActions) {
      actionButton.focus();
      await vi.waitFor(() => expect(getComputedStyle(actions).opacity).toBe('1'));
      expect(root.offsetHeight, 'revealing actions moved the message row').toBe(initialHeight);
    }
    return {
      computed,
      dom: root.offsetHeight,
      cardH: card.offsetHeight,
      chips: root.querySelectorAll('[data-attachment-chip]').length,
      boxes: [...root.querySelectorAll<HTMLElement>('[data-attachment-chip]')].map((chip) => [chip.offsetWidth, chip.offsetHeight]),
      text: root.textContent ?? '',
      cards,
      left: rect.left - hostRect.left,
      right: rect.right - hostRect.left,
      width: rect.width,
      hostRight: hostRect.width,
      background: cs.backgroundColor,
      borderWidth: cs.borderTopWidth,
      actionTop: actionButton.getBoundingClientRect().top,
      actionRight: actions.getBoundingClientRect().right - hostRect.left,
      cardBottom: rect.bottom,
      actionButtons: actions.querySelectorAll('button').length,
      actionOpacity,
      focusedActionOpacity: getComputedStyle(actions).opacity,
    };
  } finally {
    dispose();
    host.remove();
    caches.clearAll();
  }
}

describe('user message × layout preset contract (#4874)', () => {
  it('keyboard focus reveals the same action row without changing its height', async () => {
    // A pointer left over the row reveals it by hover before keyboard focus.
    await cdp().send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: innerHeight - 1 });
    const r = await mountUser(SHORT, DOUBLE, {}, true);
    expect(r.computed).toBe(r.dom);
    expect(r.actionOpacity).toBe(matchMedia('(hover: none)').matches ? '1' : '0');
    expect(r.focusedActionOpacity).toBe('1');
  });

  it.each([SINGLE, DOUBLE])('message actions sit below the bubble without breaking its measured height ($preset)', async (layout) => {
    const r = await mountUser(SHORT, layout, { canRevertMessage: () => true, onEditMessage: () => {} });
    expect(r.computed).toBe(r.dom);
    expect(r.actionButtons).toBe(2);
    expect(r.actionTop - r.cardBottom).toBe(4);
    expect(Math.abs(r.actionRight - r.right)).toBeLessThanOrEqual(0.5);
  });

  it('classic (positive control): full-width card, measure === offsetHeight', async () => {
    const r = await mountUser(SHORT, SINGLE);
    expect(r.computed).toBe(r.dom);
    expect(r.left).toBe(0);
    expect(r.width).toBe(WIDTH);
    expect(r.borderWidth).toBe('1px');
  });

  it('base: short message hugs its text on the right edge, outside the gutter', async () => {
    const r = await mountUser(SHORT, DOUBLE);
    expect(r.computed).toBe(r.dom);
    // Right-aligned: the pill's right edge is the row's right edge.
    expect(Math.abs(r.right - r.hostRight)).toBeLessThanOrEqual(0.5);
    // Hugging: strictly narrower than what the gutter leaves.
    expect(r.width).toBeLessThan(WIDTH - GUTTER);
    // Never enters the gutter.
    expect(r.left).toBeGreaterThanOrEqual(GUTTER);
    // Borderless pill.
    expect(r.borderWidth).toBe('0px');
  });

  // A wrapped paragraph hugs its *widest line*, which ends wherever the last
  // word that still fit ended — a few px short of the inner width. So「fills」
  // is bounded by one word (≤ 10% here), never asserted as an exact width.
  it('base: long message fills what the gutter leaves, up to one word of slack', async () => {
    const r = await mountUser(LONG, DOUBLE);
    expect(r.computed).toBe(r.dom);
    const available = WIDTH - GUTTER;
    expect(r.width).toBeLessThanOrEqual(available + 0.5);
    expect(r.width).toBeGreaterThan(available * 0.9);
    expect(r.left).toBeGreaterThanOrEqual(GUTTER - 0.5);
    expect(Math.abs(r.right - r.hostRight)).toBeLessThanOrEqual(0.5);
  });

  it('base with a zero gutter (narrow viewport) may use the whole row', async () => {
    const r = await mountUser(LONG, { preset: 'double', userGutter: 0 });
    expect(r.computed).toBe(r.dom);
    expect(r.width).toBeLessThanOrEqual(WIDTH + 0.5);
    expect(r.width).toBeGreaterThan(WIDTH * 0.9);
    // Wider than the gutter would have allowed: the gutter really is gone.
    expect(r.width).toBeGreaterThan(WIDTH - GUTTER + 0.5);
  });

  it('mutation control: the base row height is not the classic row height', async () => {
    // Same text, different padding — if `effectiveMessageVars` were ignored on
    // either side of the contract, this pair would collapse to equal numbers
    // while the two measure === offsetHeight checks above stayed green.
    const classic = await mountUser(LONG, SINGLE);
    const base = await mountUser(LONG, DOUBLE);
    expect(base.dom).not.toBe(classic.dom);
  });
});

/**
 * 正文里的 `@[name](path)` 是引用:路径绝对也好、相对也好,都留在正文里画成胶囊,不升格成附件条上的
 * 一枚 chip(11-14 owner:引用文件那条消息「有点粗糙然后 layout 也不对」)。附件条只画结构化的附件
 * (`attachments`,以及正文末尾链到文件夹文件的那几行)。更早那些靠绝对路径送达的附件,如今也是正文里一枚胶囊。
 */
describe('a cite stays in the words; the strip draws attachments only', () => {
  it.each([
    'hello，这张图有什么\n@[image.png](/Users/me/Library/task-attachments/t1/abc-image.png)',
    '看下 @[notes.md](/Users/me/notes.md) 这份',
    '看下 @[server.ts](src/server.ts) 这个文件',
  ])('%s', async (text) => {
    const item = normalizeMessage({ kind: 'message', id: 'u-cite', role: 'user', text });
    expect(item.attachments ?? []).toEqual([]);
    expect(item.text).toBe(text);
    const r = await mountUser(item, DOUBLE);
    expect(r.computed).toBe(r.dom);
    expect(r.chips).toBe(0);
  });

  it('an attachment draws its chip and grows the card; with no words, no empty bubble; measure === offsetHeight', async () => {
    const image = { id: 'acp-1', name: 'image.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' };
    const plain = await mountUser({ kind: 'message', id: 'u-plain', role: 'user', text: 'hello，这张图有什么' }, DOUBLE);
    const withImage = await mountUser(normalizeMessage({ kind: 'message', id: 'u-img', role: 'user', text: 'hello，这张图有什么', attachments: [image] }), DOUBLE);
    expect([withImage.chips, withImage.cards]).toEqual([1, 1]);
    expect(withImage.computed).toBe(withImage.dom);
    expect(withImage.dom).toBeGreaterThan(plain.dom);
    for (const layout of [DOUBLE, SINGLE]) {
      const only = await mountUser(normalizeMessage({ kind: 'message', id: 'u-only', role: 'user', text: '', attachments: [image] }), layout);
      expect([only.chips, only.cards]).toEqual([1, 0]);
      expect(only.computed).toBe(only.dom);
    }
  });

  it('a picture still being read is an empty frame, not the broken-picture mark; the mark only once its read came back with nothing', async () => {
    const reads = new Map<string, (url: string | null) => void>();
    const commands: ChatCommands = { resolveAttachment: (file) => new Promise((done) => reads.set(file.id, done)) };
    const theme = buildChatTheme(DEFAULT_CONFIG, DOUBLE);
    const caches = createChatCaches();
    const measureCtx: MeasureCtx = { theme, width: WIDTH, isCollapsed: () => false, expanded: () => false, caches, expandedId: null };
    const item = normalizeMessage({ kind: 'message', id: 'u-sending', role: 'user', text: 'hello',
      attachments: [{ id: 'sent-1', name: 'sent.png' }, { id: 'lost-1', name: 'lost.png' }] });
    const host = document.createElement('div');
    host.style.width = `${WIDTH}px`;
    host.dataset.chatLayout = DOUBLE.preset;
    document.body.appendChild(host);
    const Comp = messageUnitDef.Render;
    const dispose = render(() => (
      <ThemeContext.Provider value={() => theme}>
        <CachesContext.Provider value={caches}>
          <CommandsContext.Provider value={() => commands}>
            <Comp data={item} ctx={{ viewState: { isCollapsed: () => false }, measureCtx: () => measureCtx }} vars={messageUnitDef.vars!} />
          </CommandsContext.Provider>
        </CachesContext.Provider>
      </ThemeContext.Provider>
    ), host);
    const chips = () => [...host.querySelectorAll<HTMLElement>('[data-attachment-chip]')].map((chip) =>
      chip.querySelector('img') ? 'picture' : chip.querySelector('.gg-file-row-icon svg') ? 'broken' : 'frame');
    try {
      await nextPaint();
      expect(chips()).toEqual(['frame', 'frame']);
      reads.get('sent-1')!('data:image/png;base64,iVBORw0KGgo=');
      reads.get('lost-1')!(null);
      await nextPaint();
      expect(chips()).toEqual(['picture', 'broken']);
    } finally {
      dispose();
      host.remove();
    }
  });

  it('a picture placed in the words and each file linked after them are drawn above the words, at their files\' sizes once read; measure === offsetHeight', async () => {
    const text = `First: ![Image 1](gugu-file://red) then: ![Image 2](gugu-file://blue)\n\n[kept.png](gugu-file://${KEPT})`;
    const unread = normalizeMessage({ kind: 'message', id: 'u-inline', role: 'user', text });
    expect(unread.text).toBe('First: then:');
    expect(unread.attachments?.map(file => [file.id, file.name, file.kind])).toEqual([
      ['gugu-file://red', 'Image 1', 'image'], ['gugu-file://blue', 'Image 2', 'image'], [`gugu-file://${KEPT}`, 'kept.png', 'image']]);
    // The host read two of the three files' pixel sizes (`folderFileSize`); the third keeps the unknown size's box.
    const sizes = new Map([['red', { width: 1600, height: 900 }], ['blue', { width: 300, height: 1200 }]]);
    const read = normalizeMessage({ kind: 'message', id: 'u-inline', role: 'user', text }, undefined, itemId => sizes.get(itemId));
    expect(read.attachments?.map(file => file.imageDimensions)).toEqual([{ width: 1600, height: 900 }, { width: 300, height: 1200 }, undefined]);
    for (const layout of [DOUBLE, SINGLE]) {
      // A chat bubble's picture: its proportions inside 280 × 280; one of unknown size gets a box 160 high.
      expect((await mountUser(unread, layout)).boxes).toEqual([[280, 160], [280, 160], [280, 160]]);
      const mounted = await mountUser(read, layout);
      expect(mounted.boxes).toEqual([[280, 158], [70, 280], [280, 160]]);
      expect(mounted.text).not.toContain('Image 1');
      expect(mounted.computed).toBe(mounted.dom);
    }
  });

  it('a folder file is drawn once by its link; the record\'s own pictures are drawn beside it, not matched by name', () => {
    const [wide, tall] = ['5d7f3c1a-0b2e-4c6d-8e9f-1a2b3c4d5e6f', '6e8a4d2b-1c3f-4d7e-9fa0-2b3c4d5e6f70'];
    const text = `![Image 1](gugu-file://${wide})\n\n[image.png](gugu-file://${wide})\n[image.png](gugu-file://${tall})`;
    const item = normalizeMessage({ kind: 'message', id: 'u-once', role: 'user', text, attachments: [{ id: 'acp-0', name: 'image.png' }] });
    expect(item.attachments?.map(each => each.id)).toEqual(['acp-0', `gugu-file://${wide}`, `gugu-file://${tall}`]);
    expect(item.text).toBe('');
  });

  it('draws annotations within the same measured bubble, before its prose, without a duplicate attachment', async () => {
    const annotations = [{ number: 1, target: 'docs/index.html', comment: 'Make it red', promptText: 'SELECTOR #hero VIEWPORT 800x600',
      source: { kind: 'file' as const, excerpt: 'The copied file selection' } },
      { number: 2, target: 'https://example.org/', comment: 'Shorter', promptText: 'PAGE URL https://example.org/', source: { kind: 'web' as const } },
      { number: 3, target: 'Old author', comment: 'Still shown', promptText: 'PROMPT_ONLY' }];
    const item = normalizeMessage({ kind: 'message', id: 'u-note', role: 'user', text: 'apply each comment', annotations });
    expect(item.text).toBe('apply each comment');
    expect(item.attachments).toBeUndefined();
    for (const layout of [DOUBLE, SINGLE]) {
      const mounted = await mountUser(item, layout);
      expect([mounted.chips, mounted.cards]).toEqual([0, 1]);
      expect(mounted.computed).toBe(mounted.dom);
      expect(mounted.text).toMatch(/index.html.*The copied file selection.*Make it red.*example.org.*Shorter.*Still shown.*apply each comment/s);
      expect(mounted.text).not.toMatch(/SELECTOR|VIEWPORT|PAGE URL|1 · index.html|Old author|PROMPT_ONLY/);
      const only = await mountUser(normalizeMessage({ kind: 'message', id: 'u-note-only', role: 'user', text: '', annotations }), layout);
      expect([only.chips, only.cards]).toEqual([0, 1]);
      expect(only.computed).toBe(only.dom);
    }
  });
});

it('projects a file linked after the words as a file row that opens through its folder link, the words without the line', () => {
  const item = normalizeMessage({ ...SHORT, text: `${SHORT.text}\n\n[brief.txt](gugu-file://${BRIEF})` });
  expect(item.text).toBe(SHORT.text);
  expect(item.attachments).toEqual([{ id: `gugu-file://${BRIEF}`, href: `gugu-file://${BRIEF}`, name: 'brief.txt', kind: 'file' }]);
});

it('projects a linked image file as an image the host can resolve', () => {
  const item = normalizeMessage({ ...SHORT, text: `${SHORT.text}\n\n[shot.jpg](gugu-file://${KEPT})` });
  expect(item.attachments).toEqual([{ id: `gugu-file://${KEPT}`, href: `gugu-file://${KEPT}`, name: 'shot.jpg', kind: 'image' }]);
});
