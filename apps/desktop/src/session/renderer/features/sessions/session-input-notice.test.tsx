// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import type { Notice } from '@/lib/notices';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { useSessionInputNotice, type SessionInputNotice } from './session-input-notice';

const outlet = vi.hoisted(() => ({ notify: vi.fn<(notice: Notice) => void>(), dismiss: vi.fn() }));
vi.mock('@/lib/notices', () => ({ notify: outlet.notify, dismissNotice: outlet.dismiss }));
vi.mock('@renderer/utils/logger', () => ({ log: { error: vi.fn() } }));

function Reader({ resource, spec }: { resource: string; spec: SessionInputNotice | null | undefined }) {
  useSessionInputNotice(resource, spec);
  return null;
}

it('uses the current inherited action when a higher priority notice keeps the same presentation', async () => {
  const harness = createReactHarness();
  const first = vi.fn(), second = vi.fn();
  const resource = 'shared-resource';
  const high: SessionInputNotice = { title: 'Send failed', priority: 2 };
  const render = (onClick: () => void) => harness.render(<>
    <Reader resource={resource} spec={{ title: 'Waiting', priority: 1, action: { label: 'Retry', onClick } }} />
    <Reader resource={resource} spec={high} />
  </>);
  outlet.notify.mockClear();
  try {
    await render(first);
    const shown = outlet.notify.mock.lastCall?.[0];
    expect(shown).toMatchObject({ title: 'Send failed', action: { label: 'Retry' } });
    const calls = outlet.notify.mock.calls.length;
    await render(second);
    expect(outlet.notify).toHaveBeenCalledTimes(calls);
    shown?.action?.onClick();
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
  } finally { harness.cleanup(); }
});

it('shows one card per attempt: the same attempt again is the same card, a new attempt takes the old one down first', async () => {
  const harness = createReactHarness();
  const resource = 'different-attempt';
  const failed: SessionInputNotice = { title: 'Send failed', attempt: 1 };
  const render = (spec: SessionInputNotice | null | undefined) => harness.render(<Reader resource={resource} spec={spec} />);
  outlet.notify.mockClear();
  outlet.dismiss.mockClear();
  try {
    await render(failed);
    await render(undefined);
    await render(failed);
    expect(outlet.notify).toHaveBeenCalledOnce();
    expect(outlet.dismiss).not.toHaveBeenCalled();

    // Whether a closed card comes back is lib/notices' rule; a new attempt is a new failure, shown as such.
    await render({ ...failed, attempt: 2 });
    expect(outlet.dismiss).toHaveBeenCalledExactlyOnceWith(resource);
    expect(outlet.notify).toHaveBeenCalledTimes(2);
    await render(null);
    expect(outlet.dismiss).toHaveBeenCalledTimes(2);
  } finally { harness.cleanup(); }
});

// What a restart leaves: the card's closed state is kept, and nothing has been raised yet. Producers pass null before
// their read has answered.
it('a null before anything was raised keeps a card closed in an earlier run closed', async () => {
  const harness = createReactHarness();
  const resource = 'closed-in-an-earlier-run';
  outlet.dismiss.mockClear();
  try {
    await harness.render(<Reader resource={resource} spec={null} />);
    harness.cleanup();
    expect(outlet.dismiss).not.toHaveBeenCalled();
  } finally { harness.cleanup(); }
});
