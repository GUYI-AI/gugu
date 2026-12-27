import { act, useRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { commandRegistry } from '@renderer/lib/commands/registry';
import { FindBar } from '@renderer/lib/ui/find-bar';
import { useFindBar, type FindBackend } from '@renderer/lib/ui/use-find-bar';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';

function Transcript({ backend }: { backend: FindBackend }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const find = useFindBar({ rootRef, backend, debounceMs: 150 });
  return <div ref={rootRef}><FindBar {...find} /></div>;
}

const backend = (total: number) => ({
  find: vi.fn(() => ({ currentIndex: 1, total })), step: vi.fn(() => ({ currentIndex: 2, total })), clear: vi.fn(),
});
let view: ReturnType<typeof createReactHarness>;
afterEach(() => {
  commandRegistry.clearContext(document);
  view.cleanup();
  vi.useRealTimers();
});

function typeQuery(input: HTMLInputElement, query: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function queueFind(first: FindBackend) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  view = createReactHarness();
  await view.render(<Transcript backend={first} />);
  commandRegistry.setContext(view.container.firstElementChild as HTMLElement);
  act(() => { expect(commandRegistry.dispatch('app.find')).toBe(true); });
  const input = view.container.querySelector('input')!;
  typeQuery(input, 'report');
  return input;
}

it('keeps the new transcript count when a pending find outlives its original conversation', async () => {
  const old = backend(9), current = backend(2);
  await queueFind(old);
  await view.render(<Transcript backend={current} />);
  act(() => { vi.advanceTimersToNextFrame(); });
  expect(current.find).toHaveBeenCalledWith('report');
  expect(view.container.textContent).toContain('1/2');
  act(() => { vi.advanceTimersByTime(150); });
  expect(view.container.textContent).toContain('1/2');
  expect(old.find).not.toHaveBeenCalled();
  expect(current.find).toHaveBeenCalledTimes(1);
});

it('does not reopen a disposed transcript after its final clear', async () => {
  const old = backend(9);
  await queueFind(old);
  await view.render(null);
  expect(old.clear).toHaveBeenCalledOnce();
  act(() => { vi.advanceTimersByTime(150); });
  expect(old.find).not.toHaveBeenCalled();
});

it('keeps a pending find on rerender and lets Enter flush it just once', async () => {
  const current = backend(2);
  const input = await queueFind(current);
  await view.render(<Transcript backend={current} />);
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  act(() => { vi.advanceTimersByTime(150); });
  expect(current.find).toHaveBeenCalledExactlyOnceWith('report');
  expect(current.step).not.toHaveBeenCalled();
});

it.each(['type', 'Escape', 'Enter'])('respects %s before a switched transcript replays the query', async key => {
  const old = backend(9), current = backend(2);
  const input = await queueFind(old);
  await view.render(<Transcript backend={current} />);
  if (key === 'type') typeQuery(input, 'revised');
  else act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
  act(() => { vi.advanceTimersByTime(150); });
  expect(current.find.mock.calls).toEqual(key === 'Escape' ? [] : [[key === 'type' ? 'revised' : 'report']]);
  expect(current.step).not.toHaveBeenCalled();
  expect(old.find).not.toHaveBeenCalled();
});

it('shows only the latest answer of a backend that answers later, and none after closing', async () => {
  const answers: ((status: { currentIndex: number; total: number } | null) => void)[] = [];
  const later = { find: vi.fn(() => new Promise<{ currentIndex: number; total: number } | null>((resolve) => answers.push(resolve))), step: vi.fn(), clear: vi.fn() };
  const input = await queueFind(later);
  act(() => { vi.advanceTimersByTime(150); });
  typeQuery(input, 'revised');
  act(() => { vi.advanceTimersByTime(150); });
  expect(later.find.mock.calls).toEqual([['report'], ['revised']]);
  await act(async () => { answers[1]!({ currentIndex: 1, total: 3 }); answers[0]!({ currentIndex: 1, total: 7 }); });
  expect(view.container.textContent).toContain('1/3');

  typeQuery(input, 'final');
  act(() => { vi.advanceTimersByTime(150); });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await act(async () => { answers[2]!({ currentIndex: 1, total: 5 }); });
  expect(view.container.textContent).not.toContain('1/5');
});
