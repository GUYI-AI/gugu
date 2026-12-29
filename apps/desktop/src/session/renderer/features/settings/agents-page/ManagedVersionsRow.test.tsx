// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reading } from '@/lib/replica';
import type { ManagedAgentVersions } from '@shared/core/agents/managed-versions';
import { ManagedVersionsRow, displayVersion } from './ManagedVersionsRow';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const state = vi.hoisted(() => ({ reading: { state: 'unknown' } as Reading<ManagedAgentVersions> }));
vi.mock('@/lib/replica', async load => ({ ...await load<typeof import('@/lib/replica')>(), useReplica: () => state.reading }));
vi.mock('./managed-versions-model', () => ({ managedVersions: {} }));
vi.mock('@renderer/features/library/library-host', () => ({ useLibraryHost: () => ({ key: 'local', remote: null }) }));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string, values?: Record<string, string>) => key + (values ? JSON.stringify(values) : '') }) }));
let root: Root;
let host: HTMLDivElement;
const value = (data: ManagedAgentVersions): Reading<ManagedAgentVersions> => ({ state: 'value', value: data, stale: false, error: null });
beforeEach(() => { state.reading = { state: 'unknown' }; });
afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); });
async function mount() {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<ManagedVersionsRow agentId="codex" />));
}

describe('old versions row', () => {
  it('is not shown when every old version was cleaned up', async () => {
    state.reading = value({ currentVersion: '0.177.4', versions: ['0.177.4'], inUse: [] });
    await mount();
    expect(host.innerHTML).toBe('');
  });
  it('is not shown while reading', async () => {
    await mount();
    expect(host.innerHTML).toBe('');
  });
  it('says the cleanup could not check, with the reason, when the reading failed', async () => {
    state.reading = { state: 'error', error: new Error('ps timed out') } as Reading<ManagedAgentVersions>;
    await mount();
    expect(host.querySelector('[data-testid="managed-old-versions"]')).not.toBeNull();
    expect(host.textContent).toContain('agentsPage.oldVersionsUnchecked');
    expect(host.textContent).toContain('ps timed out');
  });
  it('lists only the versions a running session keeps, without the distribution suffix, and offers no action', async () => {
    const kept = '0.175.1-official-' + '0123456789abcdef'.repeat(2);
    state.reading = value({ currentVersion: '0.177.4-official-' + 'f'.repeat(32), versions: [kept, '0.177.4-official-' + 'f'.repeat(32)], inUse: [kept] });
    await mount();
    expect(host.textContent).toContain('agentsPage.oldVersionsInUse{"version":"v0.175.1"}');
    expect(host.textContent).not.toContain('official');
    expect(host.textContent).not.toContain('0.177.4');
    expect(host.querySelector('button')).toBeNull();
  });
  it('shows a version as v-number: strips the suffix of every distribution kind, keeps a plain npm version', () => {
    expect(displayVersion('0.177.4-official-' + 'a'.repeat(32))).toBe('v0.177.4');
    expect(displayVersion('1.2.1-acp-' + 'b'.repeat(32))).toBe('v1.2.1');
    expect(displayVersion('2.0.0-beta.3')).toBe('v2.0.0-beta.3');
    expect(displayVersion('v3.1.0')).toBe('v3.1.0');
  });
});
