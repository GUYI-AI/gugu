import { expect, it } from 'vitest';
import { buildSessionRow } from './build-session-row';

const base = {
  id: 'session',
  projectId: 'project',
  workspaceId: 'workspace',
  agentDisplayName: '  Named agent  ',
  provider: 'claude',
  permissionMode: 'edit',
  claimsFirstSpawn: false,
} as const;

it('keeps an explicit first message while filtering empty ACP queue entries', () => {
  const useful = { text: 'payload', origin: 'manual' } as const;
  const libraryMcp = ['tools'];
  const row = buildSessionRow({
    ...base,
    runtime: 'acp',
    origin: { kind: 'create', firstUtterance: '  declared message  ' },
    initialQueue: [{ text: '   ', origin: 'manual' }, useful],
    birthGroup: { chatId: 'chat', asTask: false },
    fastMode: false,
    libraryMcp,
  });
  expect(row).toMatchObject({ providerSessionId: null, agentStatus: 'working', agentStatusDetail: 'running' });
  expect(row.config).toMatchObject({
    type: 'acp',
    initialQueue: [useful],
    firstUtterance: 'declared message',
    agentDisplayName: 'Named agent',
    birthChatId: 'chat',
    birthJoinAnnounced: true,
    fastMode: false,
    libraryMcp,
  });
  expect(row.config?.libraryMcp).not.toBe(libraryMcp);
  expect(row.config).not.toHaveProperty('initialPrompt');
});

it('keeps the provider fork source on both legs: each first start runs later, under session-life', () => {
  const forkedFrom = { sessionId: 'prior' };
  const input = {
    ...base,
    origin: { kind: 'fork', forkedFrom } as const,
    forkFromProviderSessionId: 'provider-prior',
    claimsFirstSpawn: true,
  };
  const acp = buildSessionRow({ ...input, runtime: 'acp' });
  const pty = buildSessionRow({ ...input, runtime: 'pty' });
  expect(acp.config).toMatchObject({ type: 'acp', forkedFrom, forkFromProviderSessionId: 'provider-prior' });
  expect(pty.config).toMatchObject({ type: 'pty', forkedFrom, forkFromProviderSessionId: 'provider-prior' });
  expect(acp.providerSessionId).toBeNull();
  expect(pty.providerSessionId).toBe(base.id);
  expect(acp.agentStatus).toBe('idle');
});

it('trims the PTY startup payload and leaves the ACP queue out of its config', () => {
  const row = buildSessionRow({
    ...base, runtime: 'pty', initialPrompt: '  start work  ', initialQueue: [{ text: 'unused queue', origin: 'typed' }],
  });
  expect(row.config).toMatchObject({ type: 'pty', initialPrompt: 'start work', firstUtterance: 'start work' });
  expect(row.config).not.toHaveProperty('initialQueue');
  expect(row.providerSessionId).toBeNull();
});

it('remembers where an imported session\'s record is, from birth', () => {
  const recordPath = '/home/u/.claude/projects/-work-webapp/native.jsonl';
  const row = buildSessionRow({ ...base, runtime: 'acp', origin: { kind: 'import', providerSessionId: 'native', recordPath } });
  expect(row).toMatchObject({ providerSessionId: 'native' });
  expect(row.config).toMatchObject({ nativeRecord: { providerSessionId: 'native', path: recordPath } });
  expect(buildSessionRow({ ...base, runtime: 'acp', origin: { kind: 'import', providerSessionId: 'native' } }).config).not.toHaveProperty('nativeRecord');
});
