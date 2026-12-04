// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OUTLINE_PAGE_TURNS, type SessionOutlinePage } from '@shared/core/sessions/session-outline';

const mocks = vi.hoisted(() => ({ getOutlinePage: vi.fn() }));
vi.mock('@renderer/lib/ipc', () => ({ rpc: { sessions: { getOutlinePage: mocks.getOutlinePage } } }));
const { resetOutlines, useOutline } = await import('./session-timeline-outline');

const turns = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => ({ id: `t${from + index}`, seq: from + index, inputs: [] }));
let seen: ReturnType<typeof useOutline>;
function Probe({ oldest, epoch }: { oldest: string; epoch: number }) {
  seen = useOutline('s1', oldest, true, epoch);
  return null;
}
let root: Root;
const show = (oldest: string, epoch = 0) => act(async () => root.render(<Probe oldest={oldest} epoch={epoch} />));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.getOutlinePage.mockReset();
  resetOutlines();
  root = createRoot(document.createElement('div'));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe('one resident timeline outline page', () => {
  it('asks for one page initially and replaces it on every move in either direction', async () => {
    const pages = [
      { turns: turns(64, 96), older: 't64' },
      { turns: turns(32, 64), older: 't32', newer: 't63' },
      { turns: turns(0, 32), newer: 't31' },
    ] satisfies SessionOutlinePage[];
    mocks.getOutlinePage.mockResolvedValueOnce(pages[0]);
    await show('t96');
    expect(mocks.getOutlinePage.mock.calls).toEqual([[{ sessionId: 's1', beforeTurnId: 't96' }]]);
    expect(seen.page).toEqual(pages[0]);
    for (const [direction, turnId, page] of [
      ['older', 't64', pages[1]], ['older', 't32', pages[2]], ['newer', 't31', pages[1]], ['newer', 't63', pages[0]],
    ] as const) {
      mocks.getOutlinePage.mockResolvedValueOnce(page);
      await act(async () => seen.move(direction));
      expect(mocks.getOutlinePage).toHaveBeenLastCalledWith({ sessionId: 's1', beforeTurnId: 't96', cursor: { direction, turnId } });
      expect(seen.page).toEqual(page);
      expect(seen.page.turns).toHaveLength(OUTLINE_PAGE_TURNS);
    }
    expect(mocks.getOutlinePage).toHaveBeenCalledTimes(5);
  });

  it('replaces a resident page when the transcript start moves and preserves the requested older window', async () => {
    mocks.getOutlinePage.mockResolvedValueOnce({ turns: turns(32, 64), older: 't32' });
    await show('t64');
    mocks.getOutlinePage.mockResolvedValueOnce({ turns: turns(0, 32), newer: 't31' });
    await act(async () => seen.move('older'));
    mocks.getOutlinePage.mockResolvedValueOnce({ turns: turns(0, 32), newer: 't31' });
    await show('t65');
    expect(mocks.getOutlinePage).toHaveBeenLastCalledWith({ sessionId: 's1', beforeTurnId: 't65', cursor: { turnId: 't32', direction: 'older' } });
    expect(seen.page.turns).toEqual(turns(0, 32));
  });

  it('serializes changes to the loaded boundary while an outline request is still pending', async () => {
    let answer!: (outline: SessionOutlinePage) => void;
    mocks.getOutlinePage.mockReturnValueOnce(new Promise<SessionOutlinePage>(resolve => { answer = resolve; }));
    await show('t64');
    await show('t33');
    expect(mocks.getOutlinePage).toHaveBeenCalledOnce();
    mocks.getOutlinePage.mockResolvedValueOnce({ turns: turns(1, 33), older: 't1' });
    await act(async () => answer({ turns: turns(32, 64), older: 't32' }));
    expect(mocks.getOutlinePage).toHaveBeenCalledTimes(2);
    expect(mocks.getOutlinePage).toHaveBeenLastCalledWith({ sessionId: 's1', beforeTurnId: 't33' });
    expect(seen.page.turns).toEqual(turns(1, 33));
  });

  it('evicts the old outline when a replaced record reuses the same boundary ID', async () => {
    mocks.getOutlinePage.mockResolvedValueOnce({ turns: turns(32, 64), older: 't32' });
    await show('t64');
    let answer!: (outline: SessionOutlinePage) => void;
    mocks.getOutlinePage.mockReturnValueOnce(new Promise<SessionOutlinePage>(resolve => { answer = resolve; }));
    await show('t64', 1);
    expect(seen.page.turns).toEqual([]);
    expect(mocks.getOutlinePage).toHaveBeenCalledTimes(2);
    await act(async () => answer({ turns: turns(60, 64) }));
    expect(seen.page.turns).toEqual(turns(60, 64));
  });
});
