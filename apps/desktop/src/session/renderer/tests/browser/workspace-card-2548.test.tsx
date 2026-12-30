import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { commands, page } from 'vitest/browser';
import { writeInterface } from '@/lib/workspace/workspace';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { act } from 'react';
import { runInAction } from 'mobx';
import { WorkspaceLayout, WorkspaceContentLayout } from '@renderer/lib/layout/workspace-layout';
import { INNER_SIDEBAR_BODY_MIN_PX, INNER_SIDEBAR_WIDTH_STORAGE_KEY, WorkspaceLayoutContextProvider } from '@renderer/lib/layout/layout-provider';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { ScreenHomeColumn } from '@renderer/features/sidebar/home-column';
import { setScreenColumnFolded } from '@renderer/features/sidebar/inner-sidebar-fold';
import { screenLayout } from '@renderer/app/screen-layout';
import { sidebarFolds } from '@renderer/features/sidebar/sidebar-folds';
import { publishChatSummaries } from '@/lib/chatSummariesBridge';
import '@/styles/tokens.css';
import '@/components/sessionpage/EmdashSessionFrame.css';
import '@renderer/index.css';

/**
 * GUYI-AI/gugu#2548 叠一层(owner 11-12): beside the one list, the content is a card stacked on the list — the same
 * layering as the icon rail and the list. Direction A (owner 11-26, GUYI-AI/gugu-dev#1515, desktop-shell.css
 * @@@inner-on-card): a group's / project's inner column is the left part of that card — inside the reading surface, at its
 * left corners, no line between it and the messages (@@@screen-home: the column is drawn outside the split message area); its modules are
 * parted from the messages by one open line on the column's right edge, from under the head to the card's bottom gap
 * (inner-sidebar-head.css @@@inner-modules); folded, the content is the whole card again.
 */

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@renderer/lib/components/titlebar/shell-titlebar', async (original) => ({ ...(await original<object>()), ShellSidebarToggle: () => null }));
// The column as InnerSidebarFrame draws it (its rows have their own tests): a head, then the modules.
const modules = vi.hoisted(() => ({ open: null as string | null }));
vi.mock('@renderer/features/sidebar/inner-sidebar', async () => {
  const { createElement } = await import('react');
  const { InnerModuleStack } = await import('@renderer/features/sidebar/inner-sidebar-parts');
  return {
    HomeColumnBody: () => createElement('div', { 'data-region': 'inner-sidebar', className: 'relative flex h-full w-full flex-col' },
      createElement('div', { 'data-test-head': '', style: { height: 79 } }),
      createElement(InnerModuleStack, { open: modules.open, modules: [
        { id: 'topics', node: createElement('div', { 'data-inner-sidebar-section': 'topics', style: { height: 120 } }) },
        { id: 'agents', node: createElement('div', { 'data-inner-sidebar-section': 'agents', style: { height: 60 } }) },
      ] })),
  };
});

let harness: ReturnType<typeof createReactHarness>;
beforeEach(async () => {
  await page.viewport(1100, 700);
  writeInterface('gugu.taskpage.sidebarWidth', undefined);
  writeInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY, undefined);
  document.documentElement.dataset.platform = 'mac';
  sidebarFolds.clear();
  modules.open = null;
  publishChatSummaries([
    { id: 'group', kind: 'group', name: 'Planning', first_unread: null, calls: 0 },
    { id: 'dm', kind: 'dm', first_unread: null, calls: 0 },
  ]);
});
afterEach(() => {
  harness?.cleanup();
  writeInterface('gugu.taskpage.sidebarWidth', undefined);
  writeInterface(INNER_SIDEBAR_WIDTH_STORAGE_KEY, undefined);
  sidebarFolds.clear();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.windowMaterial;
  delete document.documentElement.dataset.platform;
});

/** The screen with one block (a group: its column; a DM: none) showing a chat page that sets the surface's chat mark. */
async function renderDesktop(theme: 'light' | 'dark', inner: boolean, folded = false, open: string | null = null) {
  document.documentElement.dataset.theme = theme;
  // 界面减法 #10: the list is the window's leftmost column and lies on the window's ground like the old rail did; both
  // themes run with the desktop window's marker like the real main window.
  document.documentElement.dataset.windowMaterial = 'opaque';
  modules.open = open;
  if (folded) runInAction(() => setScreenColumnFolded(true));
  screenLayout.restore({ layout: { pane: 'b' }, blocks: { b: { kind: 'chat', chatId: inner ? 'group' : 'dm' } }, focused: 'b', entry: `chat:${inner ? 'group' : 'dm'}` });
  harness = createReactHarness();
  await harness.render(<div data-desktop-shell="" style={{ position: 'fixed', inset: 0, display: 'flex' }}>
    <div style={{ flex: 1, minWidth: 0, display: 'flex' }}>
      <div className="gg-session-frame" style={{ flex: 1 }}><div className="gg-session-frame-host">
        <div className={`gugu-skin ${theme === 'light' ? 'emlight' : 'emdark'}`} style={{ height: '100%', width: '100%' }}>
          <SessionLocalizationProvider><WorkspaceLayoutContextProvider>
            <WorkspaceLayout
              leftSidebar={<div>one list</div>}
              mainContent={
                <div data-screen-block="b" className="relative flex h-full w-full min-h-0 min-w-0 flex-1">
                  <ScreenHomeColumn>
                    <WorkspaceContentLayout titlebarSlot={null} mainPanel={<div data-surface-chat="tools" data-testid="session-chat-panel">reading surface</div>} />
                  </ScreenHomeColumn>
                </div>
              }
            />
          </WorkspaceLayoutContextProvider></SessionLocalizationProvider>
        </div>
      </div></div>
    </div>
  </div>);
  const shell = harness.container.querySelector<HTMLElement>('[data-workspace-shell]')!;
  const list = harness.container.querySelector<HTMLElement>('[data-workspace-left-panel]')!;
  const surface = harness.container.querySelector<HTMLElement>('[data-workspace-content-surface]')!;
  const column = harness.container.querySelector<HTMLElement>('[data-region="inner-sidebar"]');
  const content = harness.container.querySelector<HTMLElement>('[data-screen-content]')!;
  return { shell: shell.getBoundingClientRect(), list: list.getBoundingClientRect(), surface, column, content };
}

it('keeps both edges reachable after widening the list and then the topics', async () => {
  const { content, surface } = await renderDesktop('light', true);
  const drag = async (edge: string, x: number) => {
    const handle = harness.container.querySelector<HTMLElement>(edge)!;
    const rect = handle.getBoundingClientRect();
    const start = rect.left + rect.width / 2;
    expect(handle.contains(document.elementFromPoint(start, 200))).toBe(true);
    await commands.pressMouse(start, 200);
    await commands.releaseMouse(x, 200);
  };
  const inner = '[data-panel-slot="inner"] [data-panel-resize-handle]';
  await drag('[data-sidebar-resize-handle]', 346);
  await expect.poll(() => Math.abs(surface.clientWidth - 750)).toBeLessThanOrEqual(2);
  await drag(inner, 712);
  await expect.poll(() => content.clientWidth).toBe(INNER_SIDEBAR_BODY_MIN_PX);
  await drag(inner, 575);
  await expect.poll(() => content.clientWidth).toBeGreaterThan(510);
});

it('fits a wide saved list to a smaller window and restores the choice when space returns', async () => {
  writeInterface('gugu.taskpage.sidebarWidth', 520);
  await page.viewport(800, 700);
  const { surface } = await renderDesktop('light', false);
  await expect.poll(() => surface.getBoundingClientRect().left).toBe(320);
  await page.viewport(1400, 700);
  await expect.poll(() => surface.getBoundingClientRect().left).toBe(520);
});

for (const theme of ['light', 'dark'] as const) {
  it(`${theme}: without an inner column the content surface alone is the card, inset and rounded at every corner`, async () => {
    const { shell, list, surface } = await renderDesktop(theme, false);
    const box = surface.getBoundingClientRect();
    expect(box.width, 'real CSS geometry must be present').toBeGreaterThan(600);
    expect(box.left).toBeCloseTo(list.right);
    expect(box.top - shell.top, 'a chat page: the conversation\'s 8px gap').toBeCloseTo(8);
    expect(shell.right - box.right).toBeCloseTo(8);
    expect(shell.bottom - box.bottom).toBeCloseTo(8);
    const style = getComputedStyle(surface);
    expect(style.borderRadius).toBe('12px');
    expect(style.boxShadow).not.toBe('none');
    expect(style.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
  });

  it(`${theme}: the inner column is the left part of the card: inside it, at its left corners, no line between it and the content`, async () => {
    const { shell, list, surface, column, content } = await renderDesktop(theme, true);
    expect(column).not.toBeNull();
    const left = column!.getBoundingClientRect();
    const card = surface.getBoundingClientRect();
    const right = content.getBoundingClientRect();
    const style = getComputedStyle(surface);
    expect(card.left).toBeCloseTo(list.right);
    expect(left.left, 'the column starts the card').toBeCloseTo(card.left);
    expect(left.top).toBeCloseTo(card.top);
    expect(left.bottom).toBeCloseTo(card.bottom);
    expect(right.left, 'the content follows it').toBeCloseTo(left.right);
    // Beside the column the card keeps the conversation's 8px gap everywhere (the content is marked data-inner-column).
    expect(content.hasAttribute('data-inner-column')).toBe(true);
    expect(card.top - shell.top).toBeCloseTo(8);
    expect(shell.right - card.right).toBeCloseTo(8);
    expect(shell.bottom - card.bottom).toBeCloseTo(8);
    // One card: its corners round the column's left side; neither the column nor the content draws a line between them.
    expect(style.borderRadius).toBe('12px');
    expect(style.overflow).toBe('hidden');
    expect(getComputedStyle(column!).backgroundColor, 'the card\'s own face shows through').toBe('rgba(0, 0, 0, 0)');
    expect(getComputedStyle(column!).boxShadow).toBe('none');
    expect(getComputedStyle(content).boxShadow).toBe('none');
    expect(getComputedStyle(column!).borderRightWidth).toBe('0px');
  });

  it(`${theme}: the modules are not a card: one open line on the column's right edge, from under the head to the composer's line`, async () => {
    const { column } = await renderDesktop(theme, true);
    const stack = column!.querySelector<HTMLElement>('[data-inner-module-stack]')!;
    const style = getComputedStyle(stack);
    expect(style.boxShadow, 'no lift: not a floating card').toBe('none');
    expect(style.borderRadius).toBe('0px');
    expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0)');
    // The one line: the existing border colour, 1px on the stack's right end, its whole height (its own element, so it can ride
    // the column's drawn edge through a fold and not fade with the modules).
    const probe = document.createElement('div');
    probe.style.color = 'var(--border-color)';
    stack.parentElement!.append(probe);
    const line = getComputedStyle(stack.querySelector('[data-inner-line]')!);
    expect(line.backgroundColor).toBe(getComputedStyle(probe).color);
    probe.remove();
    expect([line.position, line.width, line.right, line.top, line.bottom]).toEqual(['absolute', '1px', '0px', '0px', '0px']);
    expect([style.borderTopWidth, style.borderBottomWidth, style.borderLeftWidth, style.borderRightWidth]).toEqual(['0px', '0px', '0px', '0px']);
    const box = stack.getBoundingClientRect();
    const col = column!.getBoundingClientRect();
    const head = column!.querySelector<HTMLElement>('[data-test-head]')!.getBoundingClientRect();
    expect(col.right - box.right, 'on the column\'s right edge').toBeCloseTo(0);
    expect(box.top - head.bottom, 'from under the head').toBeCloseTo(0);
    // Its lower end stops --spacing-sm above the card's bottom (the composer's line), so it never meets the card's edge.
    expect(col.bottom - box.bottom).toBeCloseTo(8);
    expect([...stack.querySelectorAll('[data-inner-sidebar-section]')].map((e) => e.getAttribute('data-inner-sidebar-section'))).toEqual(['topics', 'agents']);
  });

  it(`${theme}: one module opened in place takes the panel; the others step aside`, async () => {
    const { column } = await renderDesktop(theme, true, false, 'topics');
    const stack = column!.querySelector<HTMLElement>('[data-inner-module-stack]')!;
    expect([...stack.querySelectorAll('[data-inner-sidebar-section]')].map((e) => e.getAttribute('data-inner-sidebar-section'))).toEqual(['topics']);
  });

  it(`${theme}: folding, the column narrows from its right edge: the contents hold still and fade over the first half, the line rides the edge, the card keeps its seam shut`, async () => {
    const { column, content } = await renderDesktop(theme, true);
    const place = harness.container.querySelector<HTMLElement>('[data-panel-slot="inner"]')!;
    const head = column!.querySelector<HTMLElement>('[data-test-head]')!;
    const fades = column!.querySelector<HTMLElement>('[data-region="inner-sidebar-scroll"]')!;
    const line = column!.querySelector<HTMLElement>('[data-inner-line]')!;
    await expect.poll(() => place.getBoundingClientRect().width).toBeGreaterThan(150);
    const panel = content.querySelector<HTMLElement>('[data-testid="session-chat-panel"]')!;
    const inset = () => getComputedStyle(panel).paddingInlineStart;
    const gap = getComputedStyle(panel).getPropertyValue('--spacing-lg').trim();
    await expect.poll(inset).toBe(gap);
    const open = place.getBoundingClientRect().width;
    const headLeft = head.getBoundingClientRect().left;
    type Frame = { drawn: number; headLeft: number; lineRight: number; placeRight: number; marked: boolean; opacity: number };
    const read = (): Frame => ({
      drawn: place.getBoundingClientRect().width,
      headLeft: head.getBoundingClientRect().left,
      lineRight: line.getBoundingClientRect().right,
      placeRight: place.getBoundingClientRect().right,
      marked: content.hasAttribute('data-inner-column'),
      opacity: Number(getComputedStyle(fades).opacity),
    });
    const frames: Frame[] = [];
    const record = async (until: (frame: Frame) => boolean) => {
      for (let n = 0; n < 240; n += 1) {
        await new Promise(requestAnimationFrame);
        const frame = read();
        frames.push(frame);
        if (until(frame)) return;
      }
    };
    await act(async () => runInAction(() => setScreenColumnFolded(true)));
    await record((frame) => frame.drawn < 0.5 && !frame.marked);
    const moving = frames.filter((frame) => frame.drawn > 0.5 && frame.drawn < open - 0.5);
    expect(moving.length, 'drawn on the way, not jumped').toBeGreaterThan(3);
    for (const frame of moving) {
      expect(frame.headLeft, 'the contents do not move').toBeCloseTo(headLeft, 0);
      expect(frame.lineRight, 'the line is on the drawn edge').toBeCloseTo(frame.placeRight, 0);
      expect(frame.marked, 'the card gives up its left corners until the column is gone').toBe(true);
      expect(frame.opacity, 'faded out over the first half').toBeCloseTo(Math.max(0, Math.min(1, (2 * frame.drawn) / open - 1)), 1);
    }
    expect(frames.at(-1)!.marked, 'landed: the card has its corners back').toBe(false);
    expect(inset(), 'no second resize of the messages once the column has landed').toBe('0px');

    frames.length = 0;
    await act(async () => runInAction(() => setScreenColumnFolded(false)));
    await record((frame) => frame.drawn > open - 0.5 && frame.opacity === 1);
    expect(frames.every((frame) => frame.marked), 'unfolding: the card gives up its corners from the first frame').toBe(true);
  });

  it(`${theme}: folded, the content is the whole card again`, async () => {
    const { surface, content } = await renderDesktop(theme, true, true);
    expect(content.hasAttribute('data-inner-column')).toBe(false);
    expect(content.getBoundingClientRect().left).toBeCloseTo(surface.getBoundingClientRect().left);
    const card = getComputedStyle(surface);
    expect(card.borderRadius).toBe('12px');
    expect(card.boxShadow).toMatch(/0px 0px 0px 0\.5px/);
  });

  it(`${theme}: the list lies on the window's material (no outer frame), ❌ a veil of its own; the column is on the card`, async () => {
    const { column, surface } = await renderDesktop(theme, true);
    const frame = harness.container.querySelector<HTMLElement>('[data-desktop-shell] > div')!;
    const list = harness.container.querySelector<HTMLElement>('[data-workspace-left-panel]')!;
    expect(getComputedStyle(frame).marginTop).toBe('0px');
    expect(getComputedStyle(list).backgroundColor).toBe('rgba(0, 0, 0, 0)');
    expect(column!.closest('[data-workspace-content-surface]'), 'the column is on the card').toBe(surface);
    expect(getComputedStyle(surface).backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
  });
}
