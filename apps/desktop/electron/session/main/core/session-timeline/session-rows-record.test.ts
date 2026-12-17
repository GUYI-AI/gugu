import { describe, expect, it, vi } from 'vitest';
import type { SessionRow } from '@main/db/schema';

// Every session here has journal turns; only its agent and whether its record is located differ.
vi.mock('@main/db/client', () => ({ db: {} }));
vi.mock('@main/db/schema', () => ({ sessions: {}, projects: {} }));
vi.mock('@main/core/projects/operations/getProjects', () => ({ readProjects: () => [] }));
vi.mock('@main/core/agents/plugin-registry', () => ({ getPlugin: () => ({ capabilities: {} }), isValidProviderId: () => true }));
vi.mock('@main/core/agent-hooks/harness-config-roots', () => ({ knownHarnessConfigRoots: () => [] }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn() } }));
vi.mock('../sessions/pty-turn-ends', () => ({ ptyTurnEnds: () => ({ read: () => [] }) }));
vi.mock('../sessions/session-journal', () => ({
  journalHasTurns: () => true,
  journalLocator: (id: string) => ({ harness: 'gugu', providerSessionId: id, roots: [] }),
}));

const { indexSource, opensOnJournal } = await import('./session-rows');

const row = (provider: string, providerSessionId: string | null): SessionRow =>
  ({ id: 'S', provider, providerSessionId, runtime: 'acp', agentStatus: 'running', config: null }) as unknown as SessionRow;
const unlocated = { supported: false as const, reason: 'no agent session id yet' };

describe('a session whose record is not located', () => {
  it('of an agent that keeps a record (its journal refers into it), is neither opened nor indexed on its journal alone', () => {
    // A new Codex session opened before its agent named its thread: folded without the record, every reference in
    // its journal was drawn as not found, and stored so.
    const codex = row('codex', null);
    expect(opensOnJournal(codex)).toBe(false);
    expect(indexSource(codex, unlocated)).toMatchObject({ locator: null, journal: null });
  });

  it('of an agent that keeps none, opens and is indexed on its journal: it is all there is', () => {
    const other = row('kiro', null);
    expect(opensOnJournal(other)).toBe(true);
    expect(indexSource(other, unlocated)).toMatchObject({ locator: null, journal: { harness: 'gugu', providerSessionId: 'S' } });
  });
});
