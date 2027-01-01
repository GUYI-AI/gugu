import { afterEach, expect, it, vi } from 'vitest';
import type { SessionSummary } from '@gugu/session-core/acp';
import { activityCaptureAllowed, setCaptureDeadline } from './capture';
import { SessionActivityObserver } from './session-observation';
import { activitySignal, onActivitySignal } from './signals';

afterEach(() => { vi.useRealTimers(); setCaptureDeadline(Infinity); });

it('does not observe model changes or send events across a gap in access', () => {
  vi.useFakeTimers();
  const observer = new SessionActivityObserver();
  const listen = vi.fn();
  const off = onActivitySignal(listen);
  const observe = (modelId: string) => observer.observe(undefined, { sessionId: 's', modelId, lifecycle: 'ready' } as SessionSummary);
  try {
    setCaptureDeadline(Date.now() + 10);
    observe('old');
    vi.advanceTimersByTime(10);
    expect(activityCaptureAllowed()).toBe(false);
    observe('private');
    activitySignal({ event_id: 'hidden', kind: 'session.renamed', session_id: 's', occurred_at: null });
    setCaptureDeadline(Infinity);
    observe('new');
    expect(listen).not.toHaveBeenCalled();
    observe('next');
    expect(listen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ previous_model_id: 'new', model_id: 'next' }));
  } finally { off(); observer.dispose(); }
});
