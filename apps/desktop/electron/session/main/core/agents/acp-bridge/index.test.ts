import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getAppPath: () => '/app' } }));
vi.mock('@main/worker-manifest', () => ({ appRuntimeEntryPath: (file: string) => `/app/runtime/${file}` }));
vi.mock('@main/core/agents/plugin-registry', () => ({ findPlugin: vi.fn(), getPlugin: vi.fn() }));

import { findPlugin } from '@main/core/agents/plugin-registry';
import { ensureHostAdapter, hostAdapterStatus, resolveHostAcpAdapterEntry } from './index';

describe('acp-bridge entry points: only an unknown agent means "no adapter"', () => {
  it('an unknown agent has no adapter and no bridge', async () => {
    vi.mocked(findPlugin).mockReturnValue(undefined);
    expect(() => ensureHostAdapter('nobody', '1.0.0')).not.toThrow();
    expect(hostAdapterStatus('nobody')).toBeUndefined();
    await expect(resolveHostAcpAdapterEntry('nobody', 'acp', { kind: 'not-found' } as never, {})).resolves.toBeUndefined();
  });

  it('a broken plugin registry is thrown, not swallowed as "no adapter"', async () => {
    vi.mocked(findPlugin).mockImplementation(() => { throw new Error('plugin registry broken'); });
    expect(() => ensureHostAdapter('claude', '2.1.330')).toThrow(/plugin registry broken/);
    await expect(resolveHostAcpAdapterEntry('claude', 'acp', { kind: 'not-found' } as never, {})).rejects.toThrow(/plugin registry broken/);
  });
});
