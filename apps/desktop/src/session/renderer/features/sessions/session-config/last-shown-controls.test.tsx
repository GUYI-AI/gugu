// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followRendererSession, queryClient } from '@/lib/replica';
import { freshReplicaAccount } from '../../../../../../../../tests/support/replicaAccount';
import { shownControls, useLastShownControls, type ShownControls } from './last-shown-controls';

// What the other computer's readings carry besides the words: keys among them. None of it may reach the disk.
const read = (model: string): ShownControls => shownControls({
  agent: { id: 'claude', name: 'Claude Code', settings: { env: { ANTHROPIC_API_KEY: 'sk-secret' } } } as never,
  modelOptions: { [model]: { name: model, apiKey: 'sk-secret' } as { name: string } },
  optionId: model, platformModel: null,
  efforts: { default: { name: 'Default' }, low: { name: 'Low' }, high: { name: 'High' } },
  effort: null, defaultEffort: 'low',
})!;

const kept = () => Object.keys(localStorage)
  .filter((key) => key.startsWith('gugu.readModel.v1:'))
  .map((key) => localStorage.getItem(key)).join('');

describe('useLastShownControls', () => {
  let root: Root;
  let drawn: ReturnType<typeof useLastShownControls>;

  function Box({ from, now }: { from: string; now: ShownControls | null }) {
    drawn = useLastShownControls('other-computer', from, now, now === null);
    return null;
  }
  const show = (from: string, now: ShownControls | null) => act(async () => { root.render(<Box from={from} now={now} />); });
  const reopen = async (from: string) => { await act(async () => { root.render(null); }); await show(from, null); };

  beforeEach(async () => {
    localStorage.clear();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    await freshReplicaAccount('account-1');
    root = createRoot(document.body.appendChild(document.createElement('div')));
  });

  afterEach(() => {
    act(() => root.unmount());
    queryClient.clear();
    vi.unstubAllGlobals();
  });

  it('keeps the words on the controls and nothing else of what they were read from', async () => {
    expect(read('opus')).toEqual({
      agent: { id: 'claude', name: 'Claude Code' },
      model: { name: 'opus', label: 'opus', markOf: 'opus', effort: 'Low' },
    });
    await show('defaults', read('opus'));
    expect(kept()).toContain('Claude Code');
    expect(kept()).not.toContain('sk-secret');
  });

  it('draws them while they are read again, and the newer ones once those are read', async () => {
    await show('defaults', null);
    expect(drawn).toBeUndefined();
    await show('defaults', read('opus'));
    expect(drawn).toBeUndefined();
    await reopen('defaults');
    expect(drawn).toMatchObject({ agent: { name: 'Claude Code' }, model: { name: 'opus', effort: 'Low' } });
    await show('defaults', read('sonnet'));
    await reopen('defaults');
    expect(drawn?.model?.name).toBe('sonnet');
  });

  it('writes once for each box when two on one entry read differently', async () => {
    let renders = 0;
    function Counted({ now }: { now: ShownControls }) {
      // Stops feeding after a while, so that a rewrite loop ends and is counted.
      useLastShownControls('other-computer', 'defaults', renders++ < 50 ? now : null, false);
      return null;
    }
    const opus = read('opus');
    const sonnet = read('sonnet');
    await act(async () => { root.render(<><Counted now={opus} /><Counted now={sonnet} /></>); });
    for (let turn = 0; turn < 10; turn++) await act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
    expect(renders).toBeLessThan(10);
    await reopen('defaults');
    expect(drawn?.model?.name).toBe('sonnet');
  });

  it('draws nothing after what picks them changed, or for another account', async () => {
    await show('defaults', read('opus'));
    await reopen('other defaults');
    expect(drawn).toBeUndefined();
    await reopen('defaults');
    expect(drawn?.model?.name).toBe('opus');
    await act(async () => { followRendererSession('SIGNED_IN', 'account-2'); });
    await reopen('defaults');
    expect(drawn).toBeUndefined();
    expect(kept()).not.toContain('opus');
  });
});
