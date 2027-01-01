import { runInAction } from 'mobx';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { TabStripShell } from '@renderer/features/tabs/tab-bar';
import { TabChip, TabSlot } from '@renderer/features/tabs/tab-bar/tab-chip';
import { ScreenHomeColumn, screenColumnRestoreLane } from '@renderer/features/sidebar/home-column';
import { screenColumnFolded, setScreenColumnFolded } from '@renderer/features/sidebar/inner-sidebar-fold';
import { screenLayout } from '@renderer/app/screen-layout';
import { sidebarFolds } from '@renderer/features/sidebar/sidebar-folds';
import {
  INNER_SIDEBAR_BODY_MIN_PX,
  INNER_SIDEBAR_DEFAULT_WIDTH_PX,
  INNER_SIDEBAR_MIN_WIDTH_PX,
  INNER_SIDEBAR_WIDTH_STORAGE_KEY,
} from '@renderer/lib/layout/layout-provider';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { publishChatSummaries } from '@/lib/chatSummariesBridge';
import '@/styles/tokens.css';
import '@/components/sessionpage/EmdashSessionFrame.css';
import '@renderer/index.css';
import { readInterface, writeInterface } from '@/lib/workspace/workspace';

/**
 * GUYI-AI/gugu#2642 the inner column (a group's / project's agents and topics) is resized by dragging its right edge, with
 * the same handle as the list's edge: the line only on hover, live while dragging, stored on release under its own key,
 * arrow keys step it. It stops at its minimum (no collapse mid-drag: the column has its own fold button) and never takes
 * more than 40% of the screen (@@@screen-home: the column stays outside the split message area).
 */

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
// The column's own contents have their own tests (inner-sidebar.test.tsx): here it is a face filling its slot.
vi.mock('@renderer/features/sidebar/inner-sidebar', async () => {
  const { createElement } = await import('react');
  return {
    HomeColumnBody: () => createElement('div', { 'data-region': 'inner-sidebar', className: 'relative isolate flex h-full w-full flex-col bg-background-tertiary' }, '群里的智能体与话题'),
  };
});

// The column may take 40% of its block.
const capAt = (blockWidth: number) => 0.4 * blockWidth;

let harness: ReturnType<typeof createReactHarness>;
let blockBox: HTMLDivElement;
beforeEach(async () => {
  await page.viewport(1300, 700);
  writeInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY, undefined);
  sidebarFolds.clear();
  publishChatSummaries([
    { id: 'group', kind: 'group', name: '产品讨论群', first_unread: null, calls: 0 },
    { id: 'dm', kind: 'dm', first_unread: null, calls: 0 },
  ]);
  document.documentElement.dataset.platform = 'mac';
  document.documentElement.dataset.theme = 'light';
});
afterEach(() => {
  harness?.cleanup();
  writeInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY, undefined);
  sidebarFolds.clear();
  delete document.documentElement.dataset.platform;
  delete document.documentElement.dataset.theme;
});

/** One block, `width` wide, showing a chat: its column on the left, the chat's tab strip and page on the right. */
async function renderBlock({ chatId = 'group', width = 1100 }: { chatId?: string; width?: number } = {}) {
  screenLayout.restore({ layout: { pane: 'b' }, blocks: { b: { kind: 'chat', chatId } }, focused: 'b', entry: `chat:${chatId}` });
  harness = createReactHarness();
  await harness.render(
    <div className="gugu-skin emlight" style={{ position: 'fixed', inset: 0 }}>
      <SessionLocalizationProvider>
        <div ref={(element) => { if (element) blockBox = element; }} data-screen-block="b" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, width, display: 'flex' }}>
          <ScreenHomeColumn>
            <TabStripShell>
              <TabSlot><TabChip isActive isFocusedPane label="产品讨论群" /></TabSlot>
            </TabStripShell>
            <div data-reading-surface="">reading surface</div>
          </ScreenHomeColumn>
        </div>
      </SessionLocalizationProvider>
    </div>
  );
  const q = <T extends HTMLElement>(selector: string) => harness.container.querySelector<T>(selector);
  return {
    column: () => q('[data-region="inner-sidebar"]'),
    slot: () => q('[data-panel-slot="inner"]'),
    content: () => q('[data-screen-content]')!,
    handles: () => [...harness.container.querySelectorAll<HTMLElement>('[data-panel-resize-handle]')],
    guards: () => [...harness.container.querySelectorAll<HTMLElement>('[data-panel-resize-drag-guard]')],
    handle: () => q('[data-panel-resize-handle]'),
    expand: () => q('[data-shell-restore-lane] button'),
  };
}

const width = (element: HTMLElement) => element.getBoundingClientRect().width;
const slotWidth = (ui: Awaited<ReturnType<typeof renderBlock>>) => width(ui.slot()!);
const centreX = (element: HTMLElement) => {
  const box = element.getBoundingClientRect();
  return box.left + box.width / 2;
};
/** A handle rides on a motion value, written in framer's frame step before the paint. */
const nextPaint = () => new Promise(requestAnimationFrame);
/** The slot eases to a new width (desktop-shell transition): wait for it to land. */
const settled = (ui: Awaited<ReturnType<typeof renderBlock>>, expected: number) => expect.poll(() => Math.abs(slotWidth(ui) - expected) < 0.5, { timeout: 3000 }).toBe(true);

/** A mouse drag on the handle, one move at a time (pointer 1 is the mouse, so pointer capture takes it). */
function pointer(type: 'pointerdown' | 'pointermove' | 'pointerup', target: HTMLElement, clientX: number) {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY: 200 }));
}

it('a block with no home (a direct message) has no column and no handle', async () => {
  const ui = await renderBlock({ chatId: 'dm' });
  expect(ui.column()).toBeNull();
  expect(ui.handles()).toHaveLength(0);
  expect(ui.expand()).toBeNull();
});

it('the column\'s right edge has a handle like the list\'s: a 4px separator on the edge, focusable, labelled, line only on hover', async () => {
  const ui = await renderBlock();
  await settled(ui, INNER_SIDEBAR_DEFAULT_WIDTH_PX);
  expect(ui.handles()).toHaveLength(1);
  const handle = ui.handle()!;
  expect(handle.getAttribute('role')).toBe('separator');
  expect(handle.getAttribute('aria-orientation')).toBe('vertical');
  expect(handle.getAttribute('aria-label')).toMatch(/内层栏|inner sidebar/i);
  expect(handle.tabIndex).toBe(0);
  expect(width(handle)).toBe(4);
  await nextPaint();
  const edge = ui.slot()!.getBoundingClientRect().right;
  // The column keeps its own last pixels: its scrollbar is drawn there, and a drag on it scrolls the column.
  for (const x of [edge - 3.5, edge - 1]) expect(ui.column()!.contains(document.elementFromPoint(x, 400))).toBe(true);
  expect(handle.getBoundingClientRect().left, 'it starts at the column\'s right edge').toBeCloseTo(edge);
  expect(getComputedStyle(handle).cursor).toBe('col-resize');
  const line = handle.querySelector<HTMLElement>(':scope > [data-panel-resize-indicator]')!;
  expect(getComputedStyle(handle).backgroundColor).toBe('rgba(0, 0, 0, 0)');
  expect(getComputedStyle(line).opacity).toBe('0');
  await userEvent.hover(handle);
  await expect.poll(() => getComputedStyle(line).opacity).toBe('1');
  expect(centreX(line), 'its line is drawn on the edge').toBeCloseTo(edge);
  expect(getComputedStyle(handle).backgroundColor).toBe('rgba(0, 0, 0, 0)');
  // Real hit testing on both halves of the strip: the handle takes the pointer, not the column or the tab strip.
  const box = handle.getBoundingClientRect();
  for (const x of [box.left + 0.5, box.right - 0.5]) {
    expect(document.elementFromPoint(x, 10)).toBe(handle);
    expect(document.elementFromPoint(x, 400)).toBe(handle);
  }
});

it('dragging resizes the column live; the width is stored on release under its own key', async () => {
  const ui = await renderBlock();
  await settled(ui, INNER_SIDEBAR_DEFAULT_WIDTH_PX);
  await nextPaint();
  const handle = ui.handle()!;
  const start = centreX(handle);
  pointer('pointerdown', handle, start);
  pointer('pointermove', handle, start + 60);
  await settled(ui, INNER_SIDEBAR_DEFAULT_WIDTH_PX + 60);
  expect(ui.content().getBoundingClientRect().left, 'the content gives way').toBeCloseTo(ui.slot()!.getBoundingClientRect().right);
  expect(readInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY), 'nothing is stored mid-drag').toBeUndefined();
  pointer('pointerup', handle, start + 60);
  expect(readInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY)).toBe(INNER_SIDEBAR_DEFAULT_WIDTH_PX + 60);
});

it('dragging past the minimum stops there (no collapse); past the cap it stops at 40% of the block', async () => {
  const ui = await renderBlock();
  await settled(ui, INNER_SIDEBAR_DEFAULT_WIDTH_PX);
  await nextPaint();
  const handle = ui.handle()!;
  const start = centreX(handle);
  pointer('pointerdown', handle, start);
  pointer('pointermove', handle, start - 500);
  await settled(ui, INNER_SIDEBAR_MIN_WIDTH_PX);
  pointer('pointerup', handle, start - 500);
  expect(ui.column(), 'the column is still there').not.toBeNull();
  expect(readInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY)).toBe(INNER_SIDEBAR_MIN_WIDTH_PX);

  await nextPaint();
  const again = centreX(handle);
  pointer('pointerdown', handle, again);
  pointer('pointermove', handle, again + 800);
  await settled(ui, capAt(1100));
  pointer('pointerup', handle, again + 800);
  expect(readInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY)).toBeCloseTo(capAt(1100), 0);
  expect(width(ui.content()) / 1100, 'the content keeps at least 60% of the block').toBeGreaterThanOrEqual(0.6 - 0.01);
});

it('keyboard focus shows the line and arrow keys step it by 16 and store it', async () => {
  const ui = await renderBlock();
  await settled(ui, INNER_SIDEBAR_DEFAULT_WIDTH_PX);
  const handle = ui.handle()!;
  await userEvent.hover(ui.content());
  await userEvent.keyboard('{Tab}');
  handle.focus();
  const line = handle.querySelector<HTMLElement>(':scope > [data-panel-resize-indicator]')!;
  await expect.poll(() => getComputedStyle(line).opacity).toBe('1');
  await userEvent.keyboard('{ArrowRight}');
  await settled(ui, INNER_SIDEBAR_DEFAULT_WIDTH_PX + 16);
  expect(readInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY)).toBe(INNER_SIDEBAR_DEFAULT_WIDTH_PX + 16);
  await userEvent.keyboard('{ArrowLeft}');
  await userEvent.keyboard('{ArrowLeft}');
  await settled(ui, INNER_SIDEBAR_DEFAULT_WIDTH_PX - 16);
  expect(readInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY)).toBe(INNER_SIDEBAR_DEFAULT_WIDTH_PX - 16);
});

it('a restart comes back at the stored width', async () => {
  writeInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY, 300);
  const ui = await renderBlock();
  await settled(ui, 300);
});

it('a narrower block makes the column give way; the stored width comes back with the room', async () => {
  writeInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY, 400);
  const ui = await renderBlock({ width: 1250 });
  await settled(ui, 400);
  // 900 wide: 40% of the block.
  blockBox.style.width = '900px';
  await settled(ui, capAt(900));
  expect(readInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY), 'the choice itself is kept').toBe(400);
  blockBox.style.width = '1250px';
  await settled(ui, 400);
});

it('a screen too narrow for column and content temporarily folds its shared column away, without touching the switch; its expand button opens it there', async () => {
  const ui = await renderBlock({ width: INNER_SIDEBAR_DEFAULT_WIDTH_PX + INNER_SIDEBAR_BODY_MIN_PX - 20 });
  await settled(ui, 0);
  expect(screenColumnRestoreLane('b')).toBe(true);
  expect(screenColumnFolded(), 'the block\'s own fold is untouched').toBe(false);
  await act(async () => ui.expand()!.click());
  await settled(ui, INNER_SIDEBAR_DEFAULT_WIDTH_PX);
  // The expand button is held until the move has landed, a frame after the width is within half a pixel of its end.
  await expect.poll(() => screenColumnRestoreLane('b')).toBe(false);
  // Wide again and narrow again: crowded out again (the opening held only while it was crowded).
  blockBox.style.width = '1200px';
  await expect.poll(() => width(ui.content())).toBeGreaterThan(900);
  await nextPaint();
  await nextPaint();
  blockBox.style.width = `${INNER_SIDEBAR_DEFAULT_WIDTH_PX + INNER_SIDEBAR_BODY_MIN_PX - 20}px`;
  await settled(ui, 0);
});

it('the drag guard sits over the content\'s tab strip, after it, so pressing there resizes instead of dragging the window', async () => {
  const ui = await renderBlock();
  await settled(ui, INNER_SIDEBAR_DEFAULT_WIDTH_PX);
  await nextPaint();
  const handle = ui.handle()!;
  const [guard] = ui.guards();
  expect(ui.guards()).toHaveLength(1);
  expect(guard.getBoundingClientRect().toJSON()).toEqual(handle.getBoundingClientRect().toJSON());
  expect(getComputedStyle(guard).getPropertyValue('-webkit-app-region')).toBe('no-drag');
  expect(getComputedStyle(guard).pointerEvents, 'the pointer still lands on the handle').toBe('none');
  // Drag regions stack in document order: the guard must come after the content (whose tab strip is a window drag band).
  expect(ui.content().compareDocumentPosition(guard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const strip = harness.container.querySelector<HTMLElement>('.session-tab-bar')!;
  expect(getComputedStyle(strip).getPropertyValue('-webkit-app-region'), 'the strip is a drag band: without the guard it would win').toBe('drag');
  const box = guard.getBoundingClientRect();
  const band = strip.getBoundingClientRect();
  expect(band.left, 'the strip reaches under the handle\'s right half').toBeLessThan(box.right);
  expect(band.left).toBeGreaterThanOrEqual(box.left);
});

it('folding the column takes its handle and guard away and leaves the expand button; unfolding brings them back at the same width', async () => {
  writeInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY, 320);
  const ui = await renderBlock();
  await settled(ui, 320);
  await act(async () => runInAction(() => setScreenColumnFolded(true)));
  expect(ui.handles()).toHaveLength(0);
  expect(ui.guards()).toHaveLength(0);
  await settled(ui, 0);
  expect(ui.column(), 'still mounted, clipped to nothing').not.toBeNull();
  expect(ui.expand()).not.toBeNull();
  await act(async () => ui.expand()!.click());
  await settled(ui, 320);
  expect(ui.handles()).toHaveLength(1);
});

it('allows a drag past the fold boundary to come back before release', async () => {
  const ui = await renderBlock({ width: 750 });
  await settled(ui, INNER_SIDEBAR_DEFAULT_WIDTH_PX);
  const handle = ui.handle()!;
  const start = centreX(handle);
  pointer('pointerdown', handle, start);
  pointer('pointermove', handle, start + 120);
  await settled(ui, capAt(750));
  expect(ui.handle()).toBe(handle);
  expect(readInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY)).toBeUndefined();
  pointer('pointermove', handle, start);
  await settled(ui, INNER_SIDEBAR_DEFAULT_WIDTH_PX);
  pointer('pointerup', handle, start);
  expect(readInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY)).toBe(INNER_SIDEBAR_DEFAULT_WIDTH_PX);
});

it('folds on release and keeps a manually opened wide column across small window changes', async () => {
  const ui = await renderBlock({ width: 750 });
  await settled(ui, INNER_SIDEBAR_DEFAULT_WIDTH_PX);
  const handle = ui.handle()!;
  const start = centreX(handle);
  pointer('pointerdown', handle, start);
  pointer('pointermove', handle, start + 120);
  await settled(ui, capAt(750));
  pointer('pointerup', handle, start + 120);
  await settled(ui, 0);
  expect(readInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY)).toBe(capAt(750));
  await act(async () => ui.expand()!.click());
  await settled(ui, capAt(750));
  for (const width of [699, 700, 699]) {
    blockBox.style.width = width + 'px';
    await settled(ui, capAt(width));
    expect(ui.handle()).not.toBeNull();
  }
});

it('discards an unfinished resize when a shortcut switches to a DM before release', async () => {
  const saved = 240;
  writeInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY, saved);
  const ui = await renderBlock({ width: 750 });
  await settled(ui, saved);
  const handle = ui.handle()!;
  const x = centreX(handle);
  pointer('pointerdown', handle, x);
  pointer('pointermove', handle, x + 60);
  await settled(ui, 300);
  const switchTo = (chatId: string) => act(async () => {
    screenLayout.restore({ layout: { pane: 'b' }, blocks: { b: { kind: 'chat', chatId } }, focused: 'b', entry: `chat:${chatId}` });
  });
  await switchTo('dm');
  expect(ui.handle()).toBeNull();
  pointer('pointerup', document.body, x + 60);
  await switchTo('group');
  await settled(ui, saved);
  expect(readInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY)).toBe(saved);
  blockBox.style.width = '700px';
  await settled(ui, 0);
  expect(ui.expand()).not.toBeNull();
});
