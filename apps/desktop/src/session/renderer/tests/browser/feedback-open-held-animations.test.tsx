import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { holdAnimations } from '@gugu/session-shared/animation-visibility';
import { FeedbackHost } from '@/components/FeedbackHost';
import { UI_EVENTS } from '@/lib/uiEvents';
import { until } from '../../../../../../../tests/support/awaitCondition';

const fixture = vi.hoisted(() => ({ collectedAt: [] as number[] }));

vi.mock('@/platform', async (original) => {
  const { platform, ...rest } = await original<typeof import('@/platform')>();
  return {
    ...rest,
    platform: {
      ...platform,
      collectFeedback: async () => {
        fixture.collectedAt.push(performance.now());
        return { screenshot: null, bundle: null, items: [] };
      },
    },
  };
});
// The form itself has its own tests; here only whether it opens.
vi.mock('@/components/FeedbackModal', () => ({ FeedbackModal: () => <div data-testid="feedback-form-opened" /> }));

const roots: Root[] = [];
const cleanup: Array<() => void> = [];

afterEach(() => {
  roots.splice(0).forEach((root) => root.unmount());
  cleanup.splice(0).reverse().forEach((stop) => stop());
  fixture.collectedAt.length = 0;
});

/** A box whose opacity transition (`ms` long) is under way when this returns. */
function fading(parent: HTMLElement, ms: number): { box: HTMLElement; transition: Animation } {
  const box = document.createElement('div');
  box.style.cssText = `width: 40px; height: 40px; background: gray; transition: opacity ${ms}ms linear;`;
  parent.append(box);
  void box.getBoundingClientRect();
  box.style.opacity = '0';
  const [transition] = box.getAnimations();
  return { box, transition: transition! };
}

it('opens the form after the visible exit transition, past a parked page whose transitions are held', async () => {
  // A session page parked as SurfaceBox parks it (place-in.tsx): skipped by content-visibility, its running
  // transition held at playback rate 0 by holdAnimations until it shows again, which it does not here.
  const park = document.createElement('div');
  park.style.contentVisibility = 'hidden';
  const page = document.createElement('div');
  park.append(page);
  document.body.append(park);
  cleanup.push(() => park.remove());
  const parked = fading(page, 150).transition;
  holdAnimations(page, true);
  cleanup.push(() => holdAnimations(page, false));
  expect(parked.playState).toBe('running');
  expect(parked.playbackRate).toBe(0);

  const host = document.createElement('div');
  document.body.append(host);
  cleanup.push(() => host.remove());
  const root = createRoot(host);
  roots.push(root);
  flushSync(() => root.render(<FeedbackHost />));

  // The menu the entry was clicked in, closing in the same click.
  const menu = fading(host, 300).transition;
  let menuClosedAt = Infinity;
  void menu.finished.then(() => { menuClosedAt = performance.now(); });
  window.dispatchEvent(new CustomEvent(UI_EVENTS.sessionpageOpenFeedback));

  await until('feedback form opened', () => document.querySelector('[data-testid="feedback-form-opened"]') !== null);
  // Still held: the form opened without it ending.
  expect([parked.playState, parked.playbackRate]).toEqual(['running', 0]);
  expect(fixture.collectedAt).toHaveLength(1);
  expect(fixture.collectedAt[0]).toBeGreaterThanOrEqual(menuClosedAt);
});
