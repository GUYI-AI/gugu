import { afterEach, expect, it, vi } from 'vitest';
import { setEmdashPlatformInjector, type EmdashPlatformInjector } from '../emdash-platform-injector';
import { withEmdashPlatformInjection } from './host';

type HostFacts = Parameters<typeof withEmdashPlatformInjection>[2];

const input = {
  input: {
    sessionId: 'session',
    projectId: 'project',
    workspaceId: 'workspace',
    providerId: 'fixture-provider',
    cwd: process.cwd(),
    providerSessionId: 'stale-session',
    effort: 'stale-effort',
    sessionMeta: { fixture: 'renderer' },
    platform: { fixture: 'renderer' },
    platformAccessSessionId: 'stale-access',
    platformModel: 'stale-platform-model',
    mcpServers: [{ name: 'stale-server' }],
  },
};

const platformDecision: HostFacts['platformModel'] = { modelId: 'recorded-platform-model' };

const ownFacts: HostFacts = {
  platformModel: null,
  agentDisplayName: 'Recorded label',
  mcpDisabledServers: undefined,
  effort: 'recorded-effort',
  fastMode: false,
  model: 'recorded-own-model',
  providerSessionId: 'recorded-session',
  residentNeverRun: false,
};

afterEach(() => setEmdashPlatformInjector(null));

it('uses the stored provider session and omits renderer-supplied authority', async () => {
  const result = await withEmdashPlatformInjection(input, 'resume', ownFacts);
  expect(result.injected).toBe(false);
  expect(result.command.input).toMatchObject({
    providerSessionId: 'recorded-session',
    billingRoute: 'own',
    model: 'recorded-own-model',
    effort: 'recorded-effort',
    fastMode: false,
  });
  for (const key of ['sessionMeta', 'platform', 'platformAccessSessionId', 'platformModel', 'mcpServers']) {
    expect(result.command.input).not.toHaveProperty(key);
  }
});

it('uses capability configuration once when it already carries the platform decision', async () => {
  const injector = vi.fn<EmdashPlatformInjector>();
  setEmdashPlatformInjector(injector);
  const result = await withEmdashPlatformInjection(
    input, 'fresh', { ...ownFacts, providerSessionId: null, platformModel: platformDecision, model: null },
    [], { value: 'host prompt', carrier: 'session-context' }, { fixture: 'host' },
    { FIXTURE: 'capability' }, ['capability-arg'], true, 'host-access', 'recorded-platform-model',
  );
  expect(result.injected).toBe(true);
  expect(injector).not.toHaveBeenCalled();
  expect(result.command.input).toMatchObject({
    providerSessionId: null,
    billingRoute: 'platform',
    platformAccessSessionId: 'host-access',
    platformModel: 'recorded-platform-model',
    model: null,
    mcpServers: [],
    sessionPrompt: 'host prompt',
    sessionPromptCarrier: 'session-context',
    sessionMeta: { fixture: 'host' },
    capabilitySpawnEnv: { FIXTURE: 'capability' },
    capabilitySpawnArgs: ['capability-arg'],
  });
  expect(result.command.input).not.toHaveProperty('platform');
});

it('retains capability environment entries and applies the platform preferences last', async () => {
  const injector = vi.fn<EmdashPlatformInjector>().mockResolvedValue({
    kind: 'adapter-env',
    platformAccessSessionId: 'host-access',
    model: 'recorded-platform-model',
    spawnEnv: { SHARED_PREF: 'platform', PLATFORM_PREF: 'platform' },
    spawnArgs: ['platform-arg'],
  });
  setEmdashPlatformInjector(injector);
  const result = await withEmdashPlatformInjection(
    input, 'resume', { ...ownFacts, platformModel: platformDecision, model: null, mcpDisabledServers: ['local-fixture'] },
    undefined, undefined, undefined, { SHARED_PREF: 'old', CAPABILITY_PREF: 'keep' }, ['capability-arg'],
  );
  expect(injector).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    sessionId: 'session', lifecycle: 'resume', platformModel: platformDecision,
    agentDisplayName: 'Recorded label', mcpDisabledServers: ['local-fixture'],
  }));
  expect(result.injected).toBe(true);
  expect(result.command.input).toMatchObject({
    providerSessionId: 'recorded-session',
    platformAccessSessionId: 'host-access',
    platformModel: 'recorded-platform-model',
    capabilitySpawnEnv: { SHARED_PREF: 'platform', CAPABILITY_PREF: 'keep', PLATFORM_PREF: 'platform' },
    capabilitySpawnArgs: ['capability-arg', 'platform-arg'],
  });
});

it('preserves the trusted own-model command when the optional injector returns no envelope', async () => {
  const injector = vi.fn<EmdashPlatformInjector>().mockResolvedValue(null);
  setEmdashPlatformInjector(injector);
  const result = await withEmdashPlatformInjection(input, 'fresh', ownFacts);
  expect(injector).toHaveBeenCalledOnce();
  expect(result.injected).toBe(false);
  expect(result.command.input).toMatchObject({ billingRoute: 'own', model: 'recorded-own-model' });
});

it.each([false, true])('keeps the resident missing-session fallback tied to the fork kind (%s)', async (forkKeepsAgent) => {
  const fork = { input: { ...input.input, sourceSessionId: 'source', forkFromProviderSessionId: 'fork-origin', forkKeepsAgent } };
  const sourceSession = { id: 'source', title: 'Source', providerId: 'fixture-provider' };
  const result = await withEmdashPlatformInjection(fork, 'fork', { ...ownFacts, residentNeverRun: true, sourceSession });
  expect(result.command.input).toMatchObject({ forkSourceSession: sourceSession });
  expect(result.command.input).toHaveProperty('freshIfProviderSessionMissing', forkKeepsAgent ? true : undefined);
});
