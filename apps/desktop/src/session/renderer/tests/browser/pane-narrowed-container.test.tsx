/**
 * @@@narrowed-container — a container gone narrow under a cut: until the cut is placed again nothing in it is laid out at
 * what is left of the width, and the tree hears the new width first, so it can fold before anything is placed there.
 */
import { afterEach, expect, it } from 'vitest';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { PaneDimensionProvider, type PaneDimensionSink } from '@renderer/features/tabs/pane-dimension-provider';
import { TrackCut } from '@renderer/features/tabs/pane-track-cut';
import '@renderer/index.css';

let harness: ReturnType<typeof createReactHarness>;
afterEach(() => harness?.cleanup());
const frames = async (count: number) => { for (let at = 0; at < count; at++) await new Promise(requestAnimationFrame); };

it('the last page keeps its width, not a sliver of it, and the sink is told while it still does', async () => {
  harness = createReactHarness();
  let page: HTMLElement | null = null;
  const toldAt: number[] = [];
  const sink: PaneDimensionSink = {
    dimensions: null,
    setDimensions(width, height) {
      if (page) toldAt.push(page.offsetWidth);
      (this as { dimensions: PaneDimensionSink['dimensions'] }).dimensions = { width, height };
    },
  };
  const items = [{ id: 'chat', min: 0, node: <p>chat</p> }, { id: 'side', min: 0, node: <p data-page="">a page</p> }];
  await harness.render(
    <div data-box="" style={{ width: 801, height: 300 }}>
      <PaneDimensionProvider sink={sink}>
        <TrackCut axis="x" shares={[50, 50]} items={items} animate={false} onShares={() => {}} onEqualize={() => {}} />
      </PaneDimensionProvider>
    </div>
  );
  await frames(4);
  const box = harness.container.querySelector<HTMLElement>('[data-box]')!;
  page = box.querySelector<HTMLElement>('[data-page]')!;
  expect(page.offsetWidth).toBe(400);

  box.style.width = '421px';
  expect(page.offsetWidth).toBe(400); // laid out, no observer told yet
  await frames(2);
  expect(toldAt[0]).toBe(400);
  expect(page.offsetWidth).toBe(210);
});
