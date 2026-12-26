import { beforeEach, expect, it, vi } from 'vitest';
import type { HarnessConnection } from '@gugu/session-core/workspace-server/agent-config';
import type { AgentPayload } from '@shared/core/agents/agent-payload';

const host = vi.hoisted(() => ({
  connections: [] as HarnessConnection[],
  nativeStatus: { kind: 'unauthenticated' } as { kind: string; credentialKind?: string },
}));

vi.mock('./subscription-queries', () => ({ harnessConnections: 'connections', connectionDetails: 'details', connectionAvailability: 'availability' }));
vi.mock('@/lib/replica', () => ({
  useReplicaFetching: () => false,
  useReplica: (replica: string, key: unknown) => {
    if (key === null) return { state: 'unknown' };
    if (replica === 'connections') return { state: 'value', value: host.connections };
    if (replica === 'details') return { state: 'value', value: { status: host.nativeStatus, plan: null } };
    return { state: 'unknown' };
  },
}));
vi.mock('@shared/core/agents/agent-payload', () => ({ agentAccountForm: () => ({ accounts: true, vendorKey: false }) }));
vi.mock('../agents-page/agent-account', () => ({ resolveAccountTarget: () => null }));

const { useListedConnections } = await import('./listed-connections');

// The host labels Antigravity's CLI connection an account so it can be removed; it is still the CLI's own sign-in.
const antigravity = { id: 'antigravity', capabilities: {} } as AgentPayload;
const cli = { id: 'native', kind: 'account', name: '', current: true } satisfies HarnessConnection;
const saved = { id: 'saved', kind: 'account', name: 'Antigravity 1', current: false } satisfies HarnessConnection;

beforeEach(() => {
  host.connections = [cli, saved];
});

it('leaves a signed-out Antigravity CLI out, so nothing reads as current beside the saved account', () => {
  host.nativeStatus = { kind: 'unauthenticated' };
  const { listed } = useListedConnections(null, antigravity);
  expect(listed).toEqual([saved]);
  expect(listed?.some((connection) => connection.current)).toBe(false);
});

it('lists the Antigravity CLI once it is signed in', () => {
  host.nativeStatus = { kind: 'authenticated', credentialKind: 'subscription' };
  expect(useListedConnections(null, antigravity).listed).toEqual([cli, saved]);
});
