import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { ListColumnToggle } from '@/components/PanelToggleButtons';
import { publishPanelToggle } from '@/lib/panelToggles';
import { TITLEBAR_ACTION_ICON_SIZE_PX } from '@/lib/window-chrome';
import { InnerHeadRowLayout, InnerSidebarFoldButton } from '@renderer/features/sidebar/inner-sidebar-parts';
import { ShellRestoreLane } from '@renderer/lib/components/titlebar/shell-restore-lane';
import { TabStripShell } from '@renderer/features/tabs/tab-bar';
import { TabChip, TabSlot } from '@renderer/features/tabs/tab-bar/tab-chip';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import '@/styles/tokens.css';
import '@/components/sessionpage/EmdashSessionFrame.css';
import '@renderer/index.css';

/**
 * The block's column toggle has one place (@@@block-head-band, index.css): the inner column's collapse button in its head and,
 * folded, the restore lane's expand button both centre on the block's head band from the card's top, so folding moves the
 * button sideways only, ❌ up or down. Both are the one panel toggle icon on the same 28px target.
 */

let harness: ReturnType<typeof createReactHarness>;
let unpublish: () => void = () => {};
beforeEach(async () => {
  await page.viewport(1000, 400);
  document.documentElement.dataset.platform = 'mac';
  document.documentElement.dataset.theme = 'light';
});
afterEach(() => {
  harness?.cleanup();
  unpublish();
  delete document.documentElement.dataset.platform;
  delete document.documentElement.dataset.theme;
});

it('the collapse and expand buttons sit on one line, the head band\'s middle, and are the same size', async () => {
  unpublish = publishPanelToggle('column:inner', { open: false, label: '展开内层栏', toggle: () => {} });
  harness = createReactHarness();
  await harness.render(
    <div className="gugu-skin emlight" style={{ position: 'fixed', inset: 0, display: 'flex', alignItems: 'flex-start' }}>
      <SessionLocalizationProvider>
        {/* The real head: the group's two-line block with its create action (inner-sidebar.tsx). */}
        <div style={{ width: 220 }} data-region="inner-sidebar">
          <InnerHeadRowLayout headKey="room" name="产品讨论群" avatar={<span className="block size-10" />} active onOpen={() => {}} trailingButtons={1}
            createAction={{ label: '创建智能体', onClick: () => {} }}>
            <InnerSidebarFoldButton onClick={() => {}} />
          </InnerHeadRowLayout>
        </div>
        <div style={{ position: 'relative', flex: 1 }}>
          <TabStripShell reserveShellRestoreLane>
            <TabSlot><TabChip isActive isFocusedPane label="产品讨论群" /></TabSlot>
          </TabStripShell>
          <ShellRestoreLane><ListColumnToggle slot="column:inner" /></ShellRestoreLane>
        </div>
      </SessionLocalizationProvider>
    </div>
  );
  const box = (selector: string) => harness.container.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
  expect(box('.session-tab-bar').width, 'real CSS geometry must be present').toBeGreaterThan(400);
  const row = harness.container.querySelector<HTMLElement>('[data-inner-head]')!.parentElement!.getBoundingClientRect();
  const strip = box('.session-tab-bar');
  // The column's head row and the content start on the same top: the card's.
  expect(row.top).toBeCloseTo(strip.top, 1);
  const band = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--block-head-band'));
  expect(band, 'the head band is the design strip\'s height').toBe(46);

  const fold = box('[data-inner-head-fold]');
  const expand = box('[data-shell-restore-lane] button');
  const foldIcon = box('[data-inner-head-fold] svg[data-panel-toggle-icon]');
  const expandIcon = box('[data-shell-restore-lane] svg[data-panel-toggle-icon]');
  expect([fold.width, fold.height]).toEqual([expand.width, expand.height]);
  expect([foldIcon.width, foldIcon.height]).toEqual([TITLEBAR_ACTION_ICON_SIZE_PX, TITLEBAR_ACTION_ICON_SIZE_PX]);
  expect([expandIcon.width, expandIcon.height]).toEqual([foldIcon.width, foldIcon.height]);
  // Both centred on the band's middle line, from the card's top: folding moves the button sideways only.
  expect(fold.top + fold.height / 2).toBeCloseTo(row.top + band / 2, 1);
  expect(expand.top + expand.height / 2).toBeCloseTo(strip.top + band / 2, 1);
});

it('the two-line group button covers the avatar and lower row, with independent actions above it', async () => {
  harness = createReactHarness();
  const open = vi.fn();
  const create = vi.fn();
  const row = (active: boolean) => (
    <div className="gugu-skin emlight" style={{ position: 'fixed', inset: 0 }}>
      <SessionLocalizationProvider>
        {/* The column's content box (v16: 220 wide less its 1px border to the zero list). */}
        <div data-region="inner-sidebar" style={{ width: 219 }}>
          <InnerHeadRowLayout headKey="group" name="产品讨论群" active={active} onOpen={open} trailingButtons={1}
            avatar={<span data-proof-avatar="" className="block size-10" />}
            createAction={{ label: '创建智能体', onClick: create }}
          >
            <InnerSidebarFoldButton onClick={() => {}} />
          </InnerHeadRowLayout>
        </div>
      </SessionLocalizationProvider>
    </div>
  );
  await harness.render(row(false));
  const button = () => harness.container.querySelector<HTMLElement>('[data-inner-head-open]')!;
  const group = button().getBoundingClientRect();
  const avatar = harness.container.querySelector('[data-proof-avatar]')!.getBoundingClientRect();
  // v16 design: the block is 173 × 58, radius 12, its 40px avatar 6 in and 9 down; the collapse button sits outside it.
  expect([group.width, group.height, getComputedStyle(button()).borderRadius]).toEqual([173, 58, '12px']);
  expect([avatar.left - group.left, avatar.top - group.top, avatar.width, avatar.height]).toEqual([6, 9, 40, 40]);
  const fold = harness.container.querySelector<HTMLElement>('[data-inner-head-fold]')!;
  const icon = fold.querySelector('svg[data-panel-toggle-icon]')!;
  expect([fold.offsetWidth, fold.offsetHeight, getComputedStyle(fold).borderRadius]).toEqual([28, 28, '8px']);
  expect(icon.getBoundingClientRect().width).toBe(TITLEBAR_ACTION_ICON_SIZE_PX);

  const hoverLayer = () => getComputedStyle(button().parentElement!, '::before');
  const openButton = page.getByRole('button', { name: '产品讨论群', exact: true });
  const bottomOfAvatar = { x: 20, y: 42 };
  await openButton.hover({ position: bottomOfAvatar });
  expect(getComputedStyle(button()).backgroundColor).toBe('rgba(0, 0, 0, 0)');
  expect(hoverLayer().backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
  // The hover covers the block only, not the collapse button 4px to its right.
  expect([hoverLayer().left, hoverLayer().right, hoverLayer().borderRadius]).toEqual(['0px', '32px', '12px']);
  await openButton.click({ position: bottomOfAvatar });
  expect(open).toHaveBeenCalledOnce();

  const createButton = page.getByRole('button', { name: '创建智能体', exact: true });
  const createBox = harness.container.querySelector('[data-inner-head-create]')!.getBoundingClientRect();
  expect([createBox.left - group.left, createBox.top - group.top, createBox.height]).toEqual([52, 30, 22]);
  await createButton.click();
  expect(create).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledOnce();

  await page.elementLocator(harness.container.firstElementChild!).hover({ position: { x: 450, y: 100 } });
  await harness.render(row(true));
  expect(button()).toHaveAttribute('aria-current', 'page');
  // Direction A (GUYI-AI/gugu-dev#1515): the head is the group's title on the group's card, so the open group's block wears
  // no selected fill; it stays marked as the current page.
  expect(getComputedStyle(button()).backgroundColor).toBe('rgba(0, 0, 0, 0)');
  // The focus the create click left behind lights nothing once the pointer has left (#4875).
  expect(hoverLayer().content).toBe('none');
  // Keyboard focus keeps the same hover surface on the selected block.
  await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
  expect(document.activeElement).toBe(button());
  expect(hoverLayer().content).toBe('""');
  expect([hoverLayer().left, hoverLayer().right, hoverLayer().borderRadius]).toEqual(['0px', '32px', '12px']);
});

it('pointing at the collapse button lights the button alone, not the group block beside it', async () => {
  harness = createReactHarness();
  await harness.render(
    <div className="gugu-skin emlight" style={{ position: 'fixed', inset: 0 }}>
      <SessionLocalizationProvider>
        <div data-region="inner-sidebar" style={{ width: 219 }}>
          <InnerHeadRowLayout headKey="group" name="产品讨论群" active onOpen={() => {}} trailingButtons={1}
            avatar={<span className="block size-10" />}
            createAction={{ label: '创建智能体', onClick: () => {} }}
          >
            <InnerSidebarFoldButton onClick={() => {}} />
          </InnerHeadRowLayout>
        </div>
      </SessionLocalizationProvider>
    </div>
  );
  const head = harness.container.querySelector<HTMLElement>('[data-inner-head]')!;
  const blockHover = () => getComputedStyle(head, '::before').content;
  const fold = harness.container.querySelector<HTMLElement>('[data-inner-head-fold]')!;

  await page.elementLocator(fold).hover();
  expect(fold.matches(':hover'), 'the pointer is on the collapse button').toBe(true);
  expect(blockHover(), 'the group block does not light up with it').toBe('none');
  expect(getComputedStyle(fold).backgroundColor, 'the button shows its own hover').not.toBe('rgba(0, 0, 0, 0)');

  // The block's own hover is unchanged.
  await page.getByRole('button', { name: '产品讨论群', exact: true }).hover({ position: { x: 20, y: 42 } });
  expect(blockHover()).toBe('""');
});
