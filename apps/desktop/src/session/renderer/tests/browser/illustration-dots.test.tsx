import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { Illustration } from '@/components/ui/Illustration';
import { PaneEmptyState } from '@/components/ui/PaneEmptyState';
import '@/styles/tokens.css';
import { until } from '../../../../../../../tests/support/awaitCondition';

const NAMES = ['no-messages', 'new-task', 'no-tasks', 'expert-empty', 'no-agents', 'no-match', 'no-notifications', 'no-requests',
  'add-contact', 'join-group', 'feedback-thanks'] as const;

let host: HTMLElement;
let root: Root | undefined;
let frames = 0;
/** Frames asked for that have not run (nor been cancelled) yet. */
const pending = new Set<number>();

beforeEach(async () => {
  await page.viewport(400, 600);
  document.documentElement.dataset.theme = 'light';
  host = document.createElement('div');
  document.body.append(host);
  frames = 0;
  pending.clear();
  const request = window.requestAnimationFrame.bind(window);
  const cancel = window.cancelAnimationFrame.bind(window);
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((run) => {
    frames += 1;
    const id = request((time) => { pending.delete(id); run(time); });
    pending.add(id);
    return id;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => { pending.delete(id); cancel(id); });
});

afterEach(() => {
  root?.unmount();
  root = undefined;
  host.remove();
  delete document.documentElement.dataset.theme;
  vi.restoreAllMocks();
});

const canvas = () => host.querySelector('canvas')!;
const pixels = () => canvas().toDataURL();
const drawn = () => canvas().getContext('2d')!.getImageData(0, 0, canvas().width, canvas().height).data.some(value => value > 0);
const rest = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** The drawing asks for no next frame: it only stops asking once it has settled, however slow the machine. */
const settled = () => until('the drawing to settle', () => pending.size === 0);

async function open(name: (typeof NAMES)[number], onAction = () => {}) {
  root = createRoot(host);
  root.render(<PaneEmptyState art={<Illustration name={name} />} caption="Nothing here" action={<button type="button" onClick={onAction}>Add</button>} />);
  await until('the drawing', () => !!host.querySelector('canvas') && drawn());
}

it.each(NAMES)('%s is still until tapped, and three taps come back to the first picture', async (name) => {
  await open(name);
  const first = pixels();
  frames = 0;
  await rest(120);
  expect(frames).toBe(0);
  expect(pixels()).toBe(first);

  const seen = [first];
  for (let tap = 0; tap < 3; tap += 1) {
    canvas().click();
    await settled();
    seen.push(pixels());
  }
  expect(new Set(seen).size).toBe(3);
  expect(seen[3]).toBe(first);
});

it('a tap on the words plays too; the button keeps its own', async () => {
  const onAction = vi.fn();
  await open('no-requests', onAction);
  const first = pixels();
  await userEvent.click(page.getByRole('button', { name: 'Add' }));
  expect(onAction).toHaveBeenCalledOnce();
  expect(pixels()).toBe(first);
  await userEvent.click(page.getByText('Nothing here'));
  await settled();
  expect(pixels()).not.toBe(first);
});

it('reduced motion goes to the next picture without a frame', async () => {
  await open('no-tasks');
  const first = pixels();
  const match = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation(query => query.includes('reduced-motion') ? { ...match(query), matches: true } : match(query));
  frames = 0;
  canvas().click();
  expect(frames).toBe(0);
  expect(pixels()).not.toBe(first);
});

it('leaving the page in the middle of a move stops it', async () => {
  await open('join-group');
  const block = canvas().parentElement!.parentElement!;
  canvas().click();
  await rest(100);
  expect(frames).toBeGreaterThan(1);
  root!.unmount();
  root = undefined;
  frames = 0;
  block.click();
  document.documentElement.dataset.theme = 'dark';
  window.dispatchEvent(new Event('resize'));
  await rest(150);
  expect(frames).toBe(0);
});

it('a hidden drawing stops moving, and shows the picture it was going to when it is back', async () => {
  await open('no-agents');
  const first = pixels();
  canvas().click();
  await rest(60);
  host.style.display = 'none';
  await settled();
  frames = 0;
  await rest(100);
  expect(frames).toBe(0);
  host.style.display = '';
  await rest(60);
  expect(drawn()).toBe(true);
  expect(pixels()).not.toBe(first);
});

it('the drawing follows the theme', async () => {
  await open('no-match');
  const light = pixels();
  document.documentElement.dataset.theme = 'dark';
  await until('dark ink', () => pixels() !== light);
  document.documentElement.dataset.theme = 'light';
  await until('light ink again', () => pixels() === light);
});

it('keeps its size when it opens inside a popover that is still growing', async () => {
  host.animate([{ transform: 'scale(0.5)' }, { transform: 'scale(1)' }], 400);
  await open('no-notifications');
  await Promise.all(host.getAnimations().map(animation => animation.finished));
  const box = canvas().getBoundingClientRect();
  expect([box.width, box.height]).toEqual([160, 104]);
});
