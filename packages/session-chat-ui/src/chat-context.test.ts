// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createChatContext } from './chat-context';
import { registerFontsReadyClear } from './core/measure/pretext-cache';

vi.mock('./core/measure/pretext-cache', async (importOriginal) => ({
  ...await importOriginal<typeof import('./core/measure/pretext-cache')>(),
  registerFontsReadyClear: vi.fn(),
}));

afterEach(() => vi.useRealTimers());

it('coalesces actor changes and cancels a queued refresh when the context is disposed', () => {
  vi.useFakeTimers();
  let onActors = () => {};
  const unlistenActors = vi.fn();
  const unlistenTranslator = vi.fn();
  const context = createChatContext({
    locale: () => 'en-US',
    subscribeActors: (listener) => { onActors = listener; return unlistenActors; },
    subscribeTranslator: () => unlistenTranslator,
  });
  try {
    onActors();
    onActors();
    expect(vi.getTimerCount()).toBe(1);
  } finally {
    context.dispose();
  }
  expect(vi.getTimerCount()).toBe(0);
  expect(unlistenActors).toHaveBeenCalledOnce();
  expect(unlistenTranslator).toHaveBeenCalledOnce();
});

it('invalidates measurement on font readiness and ignores a later callback after disposal', () => {
  const context = createChatContext({ locale: () => 'en-US' });
  const fontsReady = vi.mocked(registerFontsReadyClear).mock.calls.at(-1)?.[1];
  const initialEpoch = context.measureEpoch();
  try {
    expect(fontsReady).toBeTypeOf('function');
    fontsReady?.();
    expect(context.measureEpoch()).toBe(initialEpoch + 1);
  } finally {
    context.dispose();
  }
  fontsReady?.();
  expect(context.measureEpoch()).toBe(initialEpoch + 1);
});
