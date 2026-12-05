import { describe, expect, it } from 'vitest';
import { AuthExpiryMarks } from '../runtime/auth-expiry';
import { AgentConfigListOwner } from './agents-list';

const providers = [
  { id: 'claude', name: 'Claude Code', installOptions: [] },
  { id: 'codex', name: 'Codex', installOptions: [] },
];

function list(owner: AgentConfigListOwner) {
  return owner.liveHost().get(undefined)!.states.list.snapshot().data;
}

describe('AgentConfigListOwner', () => {
  it('answers every provider unread at once, and marks the expired ones once the file is read', async () => {
    const expiry = new AuthExpiryMarks({ load: async () => ({ codex: 1 }), save: async () => {} });
    const owner = new AgentConfigListOwner(providers, expiry);
    expect(Object.keys(list(owner))).toEqual(['claude', 'codex']);
    expect(list(owner).claude.auth).toEqual({ status: { kind: 'unknown' }, login: null });
    await expiry.ready;
    expect(list(owner).codex.auth.status).toMatchObject({ kind: 'unauthenticated', reason: 'expired' });
    expect(list(owner).claude.auth.status).toEqual({ kind: 'unknown' });
    owner.dispose();
  });

  it('keeps the worker’s sign-in cells when a new install reading arrives, and ignores companion programs', () => {
    const owner = new AgentConfigListOwner(providers, new AuthExpiryMarks());
    owner.acceptAuthCell({ providerId: 'claude', auth: { status: { kind: 'authenticated' }, login: null } });
    owner.acceptAuthCell({ providerId: 'claude', connectionId: 'work', auth: { status: { kind: 'unauthenticated' }, login: null } });
    const reading = (status: 'error' | 'available', checkedAt: number) =>
      ({ id: 'claude', category: 'agent' as const, status, version: null, path: '/opt/fake-agent', checkedAt });
    owner.acceptHostReadings([reading('error', 1), { ...reading('available', 1), id: 'antigravity-cli' }]);
    owner.acceptHostReadings([reading('available', 2)]);
    expect(list(owner).claude.install).toEqual(reading('available', 2));
    expect(list(owner).claude.auth.status.kind).toBe('authenticated');
    expect(list(owner).claude.connectionAuth?.work.status.kind).toBe('unauthenticated');
    expect(list(owner)['antigravity-cli']).toBeUndefined();
    owner.dispose();
  });

  it('drops the cells a gone worker had read, keeping install and re-reading the expiry file', async () => {
    let marks: Record<string, number> = {};
    const expiry = new AuthExpiryMarks({ load: async () => marks, save: async () => {} });
    const owner = new AgentConfigListOwner(providers, expiry);
    await expiry.ready;
    owner.acceptHostReadings([{ id: 'codex', category: 'agent', status: 'available', version: '1.0.0', path: '/bin/codex', checkedAt: 1 }]);
    owner.acceptAuthCell({ providerId: 'codex', auth: { status: { kind: 'authenticated' }, login: null } });
    owner.acceptAuthCell({ providerId: 'codex', program: 'codex-tui', auth: { status: { kind: 'authenticated' }, login: null } });
    marks = { codex: 2 };
    await owner.forgetAuth();
    expect(list(owner).codex.install.status).toBe('available');
    expect(list(owner).codex.programAuth).toBeUndefined();
    expect(list(owner).codex.auth.status).toMatchObject({ kind: 'unauthenticated', reason: 'expired' });
    owner.dispose();
  });
});
