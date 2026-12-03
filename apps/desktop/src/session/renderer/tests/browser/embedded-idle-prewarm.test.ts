import { expect, it, vi } from 'vitest';
import { sessionPageEntry } from '@renderer/lib/lib/session-page-entry';
import { installSessionTabViews, prewarmSessionTabViews } from '@renderer/features/sessions/session-tab-views';

vi.mock('@/lib/engine-polyfills', () => ({}));
vi.mock('@renderer/features/sessions/session-tab-views', () => ({
  installSessionTabViews: vi.fn(),
  prewarmSessionTabViews: vi.fn(),
}));

it('publishes the embedded session entry and still prewarms tabs without requestIdleCallback', async () => {
  vi.stubGlobal('requestIdleCallback', undefined);
  vi.stubGlobal('__EMDASH_MOUNT__', document.createElement('div'));
  vi.stubGlobal('__EMDASH_SESSION_PAGE__', undefined);
  try {
    await import('@renderer/embedded');
    expect(sessionPageEntry().mountSessionPage).toBeTypeOf('function');
    expect(sessionPageEntry().unmountSessionPage).toBeTypeOf('function');
    expect(installSessionTabViews).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(prewarmSessionTabViews).toHaveBeenCalledOnce());
  } finally {
    vi.unstubAllGlobals();
  }
});
