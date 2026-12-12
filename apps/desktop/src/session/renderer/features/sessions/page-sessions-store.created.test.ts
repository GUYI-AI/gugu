import { describe, expect, it, vi } from 'vitest';
import type { Session } from '@shared/core/sessions/sessions';

// The host's events this store listens to, delivered by hand.
const listeners = vi.hoisted(() => new Map<string, (payload: unknown) => void>());
vi.mock('@renderer/lib/ipc', () => ({
  rpc: { sessions: { getUnarchivedSession: vi.fn(async () => []) } },
  onMachineEvent: (_machine: unknown, event: { name: string }, cb: (payload: unknown) => void) => {
    listeners.set(event.name, cb);
    return () => listeners.delete(event.name);
  },
}));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => null } }));
vi.mock('@renderer/lib/pty/pty-session', () => ({ PtySession: class { destroy() {} } }));
vi.mock('@renderer/features/sessions/stores/open-file-in-file-editor', () => ({ makeFileLinkHandlers: () => ({}) }));
vi.mock('@renderer/features/command-palette/recent-sessions', () => ({ rememberSession: () => {} }));

const { PageSessionsStore } = await import('./page-sessions-store');
const { sessionCreatedChannel } = await import('@shared/core/sessions/sessionEvents');

const optimistic = (): Session => ({
  id: 'conv-1', projectId: 'proj-1', providerId: 'claude', title: '', runtime: 'acp',
  lastInteractedAt: '2026-12-05T00:00:00.000Z', agentStatus: 'working', agentStatusSeen: true,
} as Session);

describe("a session this page made optimistically, then the host's row", () => {
  it('takes the name the host chose from session:created, so its title and turn header have it when first drawn', () => {
    // The New Agent page makes the session before the host has named it (`title: ''`), and the host's
    // session:created carries the name (a real build: `"Claude 101"` at +0.026 s).
    const store = new PageSessionsStore('proj-1', 'conv-1', [optimistic()]);
    expect(store.sessions.get('conv-1')?.data.title).toBe('');
    listeners.get(sessionCreatedChannel.name)?.({ session: { ...optimistic(), title: 'Claude 101' } });
    expect(store.sessions.get('conv-1')?.data.title).toBe('Claude 101');
    // The status the create transaction wrote is the one the optimistic object mirrored: nothing jumps.
    expect(store.sessions.get('conv-1')?.status).toBe('working');
    store.dispose();
  });

  it("another session's row is not this page's business", () => {
    const store = new PageSessionsStore('proj-1', 'conv-1', [optimistic()]);
    listeners.get(sessionCreatedChannel.name)?.({ session: { ...optimistic(), id: 'conv-2', title: 'Claude 102' } });
    expect(store.sessions.get('conv-1')?.data.title).toBe('');
    expect(store.sessions.has('conv-2')).toBe(false);
    store.dispose();
  });
});
