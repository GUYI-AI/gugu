import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { InnerModuleStack } from '@renderer/features/sidebar/inner-sidebar-parts';
import { SidebarMenu, SidebarMenuRow } from '@renderer/features/sidebar/sidebar-primitives';
import { SidebarSessionTitle } from '@renderer/features/sidebar/sidebar-session-title';
import '@/styles/tokens.css';
import '@renderer/index.css';

// This file runs with scrollbars drawn (vitest.config.ts @@@scrollbars-shown).
let harness: ReturnType<typeof createReactHarness>;
afterEach(() => harness?.cleanup());

it('keeps the topic names where they are while unfolding sub-sessions below makes the column scroll', async () => {
  // The default 414x896 frame is drawn scaled down to fit the window, which puts text between device pixels.
  await page.viewport(600, 400);
  harness = createReactHarness();
  const render = (agents: number) => harness.render(
    <div data-region="inner-sidebar" style={{ height: 320, width: 220, display: 'flex', flexDirection: 'column' }}>
      <InnerModuleStack modules={[
        { id: 'topics', node: <section data-inner-sidebar-section="topics">
          <SidebarMenu data-inner-rows="">
            <SidebarMenuRow data-topic-line="">
              <SidebarSessionTitle title="A topic name far too long for the column, so its end fades out" />
            </SidebarMenuRow>
          </SidebarMenu>
        </section> },
        { id: 'agents', node: <section data-inner-sidebar-section="agents">
          <SidebarMenu data-inner-rows="">
            {Array.from({ length: agents }, (_, id) => <SidebarMenuRow key={id}>Agent {id}</SidebarMenuRow>)}
          </SidebarMenu>
        </section> },
      ]} />
    </div>
  );
  const find = (selector: string) => harness.container.querySelector<HTMLElement>(selector)!;
  const read = async () => {
    const scroller = find('[data-region="inner-sidebar-scroll"]');
    const title = find('[data-sidebar-session-title]');
    const { left, right, top, bottom } = title.getBoundingClientRect();
    return {
      overflows: scroller.scrollHeight > scroller.clientHeight,
      geometry: { scrollbar: scroller.offsetWidth - scroller.clientWidth, left, right, top, bottom, mask: getComputedStyle(title).maskImage },
      pixels: (await page.elementLocator(find('[data-inner-sidebar-section="topics"]')).screenshot({ save: false, base64: true })),
    };
  };

  await render(2);
  await expect.poll(() => find('[data-sidebar-session-title]').hasAttribute('data-overflow')).toBe(true);
  const folded = await read();
  await render(20);
  const unfolded = await read();
  await render(2);
  const foldedAgain = await read();

  expect([folded.overflows, unfolded.overflows, foldedAgain.overflows]).toEqual([false, true, false]);
  expect(folded.geometry.mask).toContain('linear-gradient');
  for (const state of [unfolded, foldedAgain]) {
    expect(state.geometry).toEqual(folded.geometry);
    expect(state.pixels).toBe(folded.pixels);
  }
  // Zero would mean no scrollbar was drawn, and the comparison above proved nothing.
  expect(folded.geometry.scrollbar).toBeGreaterThan(0);
});
