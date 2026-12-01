import { describe, expect, it } from 'vitest';
import {
  EVIDENCE_CITATION_PATTERN,
  citedEvidenceSchema,
  declaredInjectionTiming,
  extensionSkillFolderName,
  harnessPinnedEnv,
  harnessSelfUpdateLaunch,
  hasCitedEvidence,
  matchesRuntimeCompatibility,
  promptBlocksReplayedEverySpawn,
  requiredExactRuntimeCompatibility,
  resolveSessionCredentialLifecycle,
  sessionMcpDeliveryOn,
  unitDeliveryIsNativeAnywhere,
  unitDeliveryIsNativeEverywhere,
  type SessionBundleDescriptor,
  type SessionRuntimeCompatibility,
} from './session-bundle';

/**
 * Pins today's answers of the exported session-bundle helpers that no other test names, before the file is split.
 * Descriptors are hand-written fragments: each helper reads only the fields given here.
 */
const descriptor = (fields: Record<string, unknown>) => fields as unknown as SessionBundleDescriptor;
const none = { kind: 'none', degraded: { code: 'unverified', reason: 'r' } } as const;

describe('unitDeliveryIsNativeEverywhere / unitDeliveryIsNativeAnywhere', () => {
  const cases: [string, Parameters<typeof unitDeliveryIsNativeEverywhere>[0], boolean, boolean][] = [
    ['absent', undefined, false, false],
    ['flat native', { kind: 'native' }, true, true],
    ['flat none', { kind: 'none' }, false, false],
    ['per-surface, no legs', { kind: 'per-surface', surfaces: {} }, false, false],
    ['per-surface, no surfaces field', { kind: 'per-surface' }, false, false],
    ['per-surface, all native', { kind: 'per-surface', surfaces: { acp: { kind: 'native' }, tui: { kind: 'native' } } }, true, true],
    ['per-surface, mixed', { kind: 'per-surface', surfaces: { acp: { kind: 'native' }, tui: { kind: 'none' } } }, false, true],
    ['per-surface, all none', { kind: 'per-surface', surfaces: { acp: { kind: 'none' } } }, false, false],
  ];
  it.each(cases)('%s', (_name, delivery, everywhere, anywhere) => {
    expect(unitDeliveryIsNativeEverywhere(delivery)).toBe(everywhere);
    expect(unitDeliveryIsNativeAnywhere(delivery)).toBe(anywhere);
  });
});

describe('declaredInjectionTiming', () => {
  it('defaults to idle-only and otherwise returns the declared timing', () => {
    expect(declaredInjectionTiming(undefined)).toBe('idle-only');
    expect(declaredInjectionTiming({} as never)).toBe('idle-only');
    expect(declaredInjectionTiming({ injection: {} } as never)).toBe('idle-only');
    expect(declaredInjectionTiming({ injection: { timing: 'next-tool-call' } } as never)).toBe('next-tool-call');
  });
});

describe('sessionMcpDeliveryOn', () => {
  it('has no channel without a descriptor, an undeclared leg, or a non-native mcp unit', () => {
    expect(sessionMcpDeliveryOn(undefined, 'acp')).toEqual({ channel: false });
    const acpOnly = descriptor({ surfaces: ['acp'], sessionpage: {}, units: { mcp: { kind: 'native', channel: 'c' } } });
    expect(sessionMcpDeliveryOn(acpOnly, 'tui')).toEqual({ channel: false });
    const noneMcp = descriptor({ surfaces: ['acp'], sessionpage: {}, units: { mcp: none } });
    expect(sessionMcpDeliveryOn(noneMcp, 'acp')).toEqual({ channel: false });
  });

  it('reports both transports by default and the declared ones otherwise', () => {
    const both = descriptor({ surfaces: ['acp'], sessionpage: {}, units: { mcp: { kind: 'native', channel: 'c' } } });
    expect(sessionMcpDeliveryOn(both, 'acp')).toEqual({ channel: true, transports: ['stdio', 'http'] });
    const httpOnly = descriptor({ surfaces: ['tui'], sessionpage: {}, units: { mcp: { kind: 'native', channel: 'c', transports: ['http'] } } });
    expect(sessionMcpDeliveryOn(httpOnly, 'tui')).toEqual({ channel: true, transports: ['http'] });
  });

  it('reads the tui leg of an app-server harness from its app-server surface', () => {
    const appServer = descriptor({
      surfaces: ['acp', 'app-server'],
      sessionpage: { tui: {} },
      units: { mcp: { kind: 'per-surface', surfaces: { acp: none, 'app-server': { kind: 'native', channel: 'c' } } } },
    });
    expect(sessionMcpDeliveryOn(appServer, 'tui')).toEqual({ channel: true, transports: ['stdio', 'http'] });
    expect(sessionMcpDeliveryOn(appServer, 'acp')).toEqual({ channel: false });
    const noTuiPage = descriptor({ ...appServer, sessionpage: {} });
    expect(sessionMcpDeliveryOn(noTuiPage, 'tui')).toEqual({ channel: false });
  });

  it('fails loud when a per-surface mcp unit leaves out a declared leg', () => {
    const missing = descriptor({ surfaces: ['acp'], sessionpage: {}, units: { mcp: { kind: 'per-surface', surfaces: {} } } });
    expect(() => sessionMcpDeliveryOn(missing, 'acp')).toThrow("per-surface unit delivery is missing surface 'acp'");
  });
});

describe('promptBlocksReplayedEverySpawn', () => {
  it('is true only for a native hook-ephemeral channel on a declared surface', () => {
    const hook = descriptor({ surfaces: ['acp'], units: { promptBlocks: { kind: 'native', channel: 'hook-ephemeral' } } });
    expect(promptBlocksReplayedEverySpawn(hook, 'acp')).toBe(true);
    expect(promptBlocksReplayedEverySpawn(hook, 'tui')).toBe(false);
    const other = descriptor({ surfaces: ['acp'], units: { promptBlocks: { kind: 'native', channel: 'system-prompt' } } });
    expect(promptBlocksReplayedEverySpawn(other, 'acp')).toBe(false);
    const off = descriptor({ surfaces: ['acp'], units: { promptBlocks: none } });
    expect(promptBlocksReplayedEverySpawn(off, 'acp')).toBe(false);
  });
});

describe('resolveSessionCredentialLifecycle', () => {
  it('returns the declared lifecycle of the surface, else null', () => {
    const lifecycle = { kind: 'declared-lifecycle' };
    const declared = descriptor({ credentialLifecycle: { acp: lifecycle } });
    expect(resolveSessionCredentialLifecycle(declared, 'acp')).toBe(lifecycle);
    expect(resolveSessionCredentialLifecycle(declared, 'tui')).toBeNull();
    expect(resolveSessionCredentialLifecycle(descriptor({}), 'acp')).toBeNull();
  });
});

describe('harnessSelfUpdateLaunch / harnessPinnedEnv', () => {
  it('turns each self-update control into launch env and args', () => {
    const env = { NO_UPDATE: '1' };
    const args = ['-c', 'check_for_update=false'];
    expect(harnessSelfUpdateLaunch(descriptor({}))).toEqual({ env: {}, args: [] });
    expect(harnessSelfUpdateLaunch(descriptor({ selfUpdate: { kind: 'session-env', env, evidence: 'e' } })).env).toBe(env);
    expect(harnessSelfUpdateLaunch(descriptor({ selfUpdate: { kind: 'session-env', env, evidence: 'e' } })).args).toEqual([]);
    expect(harnessSelfUpdateLaunch(descriptor({ selfUpdate: { kind: 'session-argv', args, evidence: 'e' } }))).toEqual({ env: {}, args });
    expect(harnessSelfUpdateLaunch(descriptor({ selfUpdate: { kind: 'upstream-blocked', evidence: 'e' } }))).toEqual({ env: {}, args: [] });
  });

  it('pins the self-update env with the vendor data-off env on top', () => {
    expect(harnessPinnedEnv(descriptor({}))).toEqual({});
    expect(harnessPinnedEnv(descriptor({ vendorDataOff: { env: { B: '2' } } }))).toEqual({ B: '2' });
    expect(harnessPinnedEnv(descriptor({
      selfUpdate: { kind: 'session-env', env: { A: '1', C: '3' }, evidence: 'e' },
      vendorDataOff: { env: { A: 'vendor', B: '2' } },
    }))).toEqual({ A: 'vendor', B: '2', C: '3' });
    expect(harnessPinnedEnv(descriptor({ selfUpdate: { kind: 'session-argv', args: ['x'], evidence: 'e' } }))).toEqual({});
  });
});

describe('hasCitedEvidence / citedEvidenceSchema', () => {
  it('accepts a URL with a dotted host or owner/repo@sha, nothing else', () => {
    expect(EVIDENCE_CITATION_PATTERN.global).toBe(false);
    expect(EVIDENCE_CITATION_PATTERN.sticky).toBe(false);
    for (const cited of ['https://example.com/docs#keys', 'see http://a.b/c', 'acme/tool@abcdef1', 'acme/tool.js@0123456789abcdef0123456789abcdef01234567']) {
      expect(hasCitedEvidence(cited)).toBe(true);
      expect(hasCitedEvidence(cited)).toBe(true);
    }
    for (const bare of ['', '实测', 'same as claude', 'https://x', 'acme/tool@abc', 'acme/tool@ABCDEF1']) {
      expect(hasCitedEvidence(bare)).toBe(false);
    }
  });

  it('refuses uncited evidence with the labelled message', () => {
    const schema = citedEvidenceSchema('selfUpdate');
    expect(schema.safeParse('https://example.com/a').success).toBe(true);
    expect(schema.safeParse('').success).toBe(false);
    const refused = schema.safeParse('实测');
    expect(refused.success).toBe(false);
    expect(refused.error?.issues.map((issue) => issue.message)).toContain(
      'selfUpdate evidence must cite a checkable source: a URL, or owner/repo@<sha>.',
    );
  });
});

describe('matchesRuntimeCompatibility', () => {
  const floor = (supportedFloor: string, extra: Partial<SessionRuntimeCompatibility> = {}) =>
    ({ kind: 'semver-supported-floor', supportedFloor, versionArgs: ['--version'], ...extra }) as SessionRuntimeCompatibility;
  const ranges = (supportedRanges: string[]) =>
    ({ kind: 'semver-supported-ranges', supportedRanges, versionArgs: ['--version'] }) as SessionRuntimeCompatibility;
  const required = floor('1.18.0');

  it('accepts a declared floor at or above the required one, nothing lower or unreadable', () => {
    expect(matchesRuntimeCompatibility(floor('1.18.0'), required)).toBe(true);
    expect(matchesRuntimeCompatibility(floor('1.19.2'), required)).toBe(true);
    expect(matchesRuntimeCompatibility(floor('1.17.9'), required)).toBe(false);
    expect(matchesRuntimeCompatibility(floor('latest'), required)).toBe(false);
  });

  it('requires the same kind, runtime and version args', () => {
    expect(matchesRuntimeCompatibility(floor('1.18.0', { versionArgs: ['-v'] }), required)).toBe(false);
    expect(matchesRuntimeCompatibility(floor('1.18.0', { versionArgs: ['--version', '--json'] }), required)).toBe(false);
    expect(matchesRuntimeCompatibility(floor('1.18.0', { runtime: 'node' }), required)).toBe(false);
    expect(matchesRuntimeCompatibility(ranges(['>=1.18.0']), required)).toBe(false);
  });

  it('matches ranges only element by element, and an array when any entry matches', () => {
    expect(matchesRuntimeCompatibility(ranges(['^1', '^2']), ranges(['^1', '^2']))).toBe(true);
    expect(matchesRuntimeCompatibility(ranges(['^2', '^1']), ranges(['^1', '^2']))).toBe(false);
    expect(matchesRuntimeCompatibility(ranges(['^1']), ranges(['^1', '^2']))).toBe(false);
    expect(matchesRuntimeCompatibility([floor('1.17.0'), floor('1.20.0')], required)).toBe(true);
    expect(matchesRuntimeCompatibility([floor('1.17.0')], required)).toBe(false);
    expect(matchesRuntimeCompatibility([], required)).toBe(false);
  });
});

describe('requiredExactRuntimeCompatibility', () => {
  it('requires the opencode event-module floor on the acp surface only, always the same object', () => {
    const opencode = descriptor({ extension: { kind: 'event-module', format: 'opencode' } });
    const first = requiredExactRuntimeCompatibility(opencode, 'acp');
    expect(first).toEqual({ kind: 'semver-supported-floor', supportedFloor: '1.18.0', versionArgs: ['--version'] });
    expect(requiredExactRuntimeCompatibility(opencode, 'acp')).toBe(first);
    expect(requiredExactRuntimeCompatibility(opencode, 'tui')).toBeNull();
    expect(requiredExactRuntimeCompatibility(descriptor({ extension: { kind: 'event-module', format: 'other' } }), 'acp')).toBeNull();
    expect(requiredExactRuntimeCompatibility(descriptor({ extension: { kind: 'declarative-bundle' } }), 'acp')).toBeNull();
  });
});

describe('extensionSkillFolderName', () => {
  it('prefixes the last folder of the skill dir with the extension id, falling back to the skill name', () => {
    const skill = { extensionId: 'ext', name: 'n', description: 'd' };
    expect(extensionSkillFolderName({ ...skill, dir: '/a/b/notes' })).toBe('ext-notes');
    expect(extensionSkillFolderName({ ...skill, dir: '/a/b/notes/' })).toBe('ext-notes');
    expect(extensionSkillFolderName({ ...skill, dir: 'C:\\x\\notes' })).toBe('ext-notes');
    expect(extensionSkillFolderName({ ...skill, dir: '' })).toBe('ext-n');
    expect(extensionSkillFolderName({ ...skill, dir: '/' })).toBe('ext-n');
  });
});
