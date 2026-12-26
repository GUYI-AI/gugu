// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAST_AGENT_MOUNT_SETTING } from '@gugu/core/cloud/groupMounts';
import { queryClient } from '@/lib/replica';
import { freshReplicaAccount } from '../../../../../../../tests/support/replicaAccount';
import { noteGroupAgentFolder, retryGroupFolderMemory, useGroupFolderMemory } from './group-agent-folder';

const settings = vi.hoisted(() => ({ reads: [] as ((value: Record<string, unknown>) => void)[] }));

vi.mock('@/lib/ownSettings', () => ({
  ownSettings: { reread: () => new Promise<Record<string, unknown>>((resolve) => { settings.reads.push(resolve); }), refresh: vi.fn() },
  updateOwnSettingsKey: vi.fn(),
  useOwnUserSetting: () => ({ state: 'unknown' }),
}));

const seat = (deviceId: string, path: string) => ({ [LAST_AGENT_MOUNT_SETTING]: { 'chat-1': { deviceId, path } } });

describe('useGroupFolderMemory', () => {
  let root: Root;
  let seen: ReturnType<typeof useGroupFolderMemory>['memory'][];

  function Probe() {
    seen.push(useGroupFolderMemory('chat-1', true).memory);
    return null;
  }

  beforeEach(async () => {
    settings.reads = [];
    seen = [];
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    await freshReplicaAccount('account-1');
    root = createRoot(document.body.appendChild(document.createElement('div')));
  });

  afterEach(() => {
    act(() => root.unmount());
    queryClient.clear();
    vi.unstubAllGlobals();
  });

  it('is unknown only on the first read; a reread keeps the folder already read until the new one arrives', async () => {
    await act(async () => { root.render(<Probe />); });
    expect(seen.at(-1)).toEqual({ state: 'unknown' });

    await act(async () => { settings.reads.shift()!(seat('d1', '/one')); });
    expect(seen.at(-1)).toMatchObject({ state: 'value', value: { deviceId: 'd1', path: '/one' } });

    const before = seen.length;
    await act(async () => { void retryGroupFolderMemory('chat-1'); });
    expect(settings.reads).toHaveLength(1);
    expect(seen.length).toBeGreaterThan(before);
    expect(seen.slice(before).every((memory) => memory.state === 'value' && memory.value?.deviceId === 'd1')).toBe(true);

    await act(async () => { settings.reads.shift()!(seat('d2', '/two')); });
    expect(seen.at(-1)).toMatchObject({ state: 'value', value: { deviceId: 'd2', path: '/two' } });
  });

  it('a page opened again shows the folder read before while it reads again, and the one just used', async () => {
    await act(async () => { root.render(<Probe />); });
    await act(async () => { settings.reads.shift()!(seat('d1', '/one')); });
    await act(async () => { root.render(null); });
    seen = [];
    await act(async () => { root.render(<Probe />); });
    expect(seen[0]).toMatchObject({ state: 'value', value: { deviceId: 'd1', path: '/one' } });
    expect(settings.reads).toHaveLength(1);
    await act(async () => { settings.reads.shift()!(seat('d1', '/one')); });

    await act(async () => { root.render(null); });
    noteGroupAgentFolder('chat-1', { deviceId: 'd2', path: '/two' });
    seen = [];
    await act(async () => { root.render(<Probe />); });
    expect(seen[0]).toMatchObject({ state: 'value', value: { deviceId: 'd2', path: '/two' } });
  });
});
