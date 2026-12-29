import type { CSSProperties } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { InnerSidebarFoldButton } from '@renderer/features/sidebar/inner-sidebar-parts';
import { ShellRestoreLane } from '@renderer/lib/components/titlebar/shell-restore-lane';
import { WorkspaceLayout } from '@renderer/lib/layout/workspace-layout';
import { WorkspaceLayoutContextProvider } from '@renderer/lib/layout/layout-provider';
import { TabStripShell } from '@renderer/features/tabs/tab-bar';
import { TabChip, TabSlot } from '@renderer/features/tabs/tab-bar/tab-chip';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import '@/styles/tokens.css';
import '@/components/sessionpage/EmdashSessionFrame.css';
import '@renderer/index.css';
import { writeInterface } from '@/lib/workspace/workspace'

/**
 * GUYI-AI/gugu#2548 ⑤ the inner column folded: its expand button floats at its block's content top-left, in the restore
 * lane, and the block's leftmost tab strip leaves it that lane — the button sits left of the chat's own tab, centred on
 * the block's head band (@@@block-head-band: the strip the block's head draws), overlapping nothing (proposal v1 state1).
 */

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@renderer/lib/components/titlebar/shell-titlebar', async (original) => ({ ...(await original<object>()), ShellSidebarToggle: () => null }));

let harness: ReturnType<typeof createReactHarness>;
beforeEach(async () => {
  await page.viewport(1100, 700);
  writeInterface('gugu.taskpage.sidebarWidth', undefined);
  document.documentElement.dataset.platform = 'mac';
  document.documentElement.dataset.theme = 'light';
});
afterEach(() => {
  harness?.cleanup();
  delete document.documentElement.dataset.platform;
  delete document.documentElement.dataset.theme;
});

it('the expand button sits in the restore lane, left of the first tab and centred in the strip', async () => {
  const toggle = vi.fn();
  harness = createReactHarness();
  await harness.render(
    <div className="gugu-skin emlight" style={{ position: 'fixed', inset: 0 }}>
      <SessionLocalizationProvider><WorkspaceLayoutContextProvider>
        <WorkspaceLayout
          leftSidebar={<div>one list</div>}
          mainContent={
            // A block's content cell with its column folded away (home-column): its first strip, then the expand button.
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-block-content="">
              {/* The block's head strip is the head band's height (a chat block's strips: index.css @@@block-head-band). */}
              <div style={{ '--tab-strip-height': 'var(--block-head-band)' } as CSSProperties}>
                <TabStripShell reserveShellRestoreLane>
                  <TabSlot data-first-tab=""><TabChip isActive isFocusedPane label="产品讨论群" /></TabSlot>
                </TabStripShell>
              </div>
              <ShellRestoreLane><InnerSidebarFoldButton open={false} onClick={toggle} /></ShellRestoreLane>
            </div>
          }
        />
      </WorkspaceLayoutContextProvider></SessionLocalizationProvider>
    </div>
  );
  const surface = harness.container.querySelector<HTMLElement>('[data-workspace-content-surface]')!.getBoundingClientRect();
  const strip = harness.container.querySelector<HTMLElement>('.session-tab-bar')!.getBoundingClientRect();
  const button = harness.container.querySelector<HTMLElement>('[data-shell-restore-lane] button')!;
  const box = button.getBoundingClientRect();
  const tab = harness.container.querySelector<HTMLElement>('[data-first-tab]')!.getBoundingClientRect();
  expect(surface.width, 'real CSS geometry must be present').toBeGreaterThan(600);
  expect(button.getAttribute('aria-label')).toMatch(/展开|expand/i);
  expect(button.textContent, 'no number on it').toBe('');
  expect(box.left - surface.left).toBeCloseTo(8);
  expect(box.width).toBeCloseTo(28);
  expect(strip.height, 'the strip is the head band').toBe(46);
  expect(box.top + box.height / 2).toBeCloseTo(strip.top + strip.height / 2);
  expect(tab.left, 'the strip leaves the button its lane').toBeGreaterThanOrEqual(box.right);
  // Real hit testing: the button, not the strip under it, takes the click.
  expect(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest('button')).toBe(button);
  button.click();
  expect(toggle).toHaveBeenCalledTimes(1);
});
