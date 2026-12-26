import { noopLogger } from '@gugu/session-shared/logger';
import type { StageName, StageOut } from '@gugu/core/local/session-life/types';
import type { AppDb } from '@main/db/client';
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SessionLife } from './session-life';

// A terminal session changes between a Gugu model and the person's own, on a harness that takes a new engine session for
// that. The owner and the database are real; what the reload reads of the rest of the host is stubbed.
const h = vi.hoisted(() => ({ db: undefined as AppDb | undefined, life: undefined as unknown, ran: async (): Promise<boolean> => true }));
vi.mock('@main/db/client', () => ({ get db() { if (!h.db) throw new Error('Missing fixture'); return h.db; } }));
vi.mock('./native-publication-host', () => ({ nativePersonalInputContext: async () => null }));
vi.mock('@main/core/session-timeline/recorded-turn', () => ({ sessionHasRecordedTurn: () => h.ran() }));
vi.mock('@main/lib/logger', () => ({ log: noopLogger }));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }));
vi.mock('@main/core/sessions/session-life', async (load) => ({ ...await load<object>(), sessionLife: () => h.life }));
vi.mock('@main/core/sessions/getSessions', () => ({ getSessions: async () => [{ ...session, providerSessionId: recorded() }] }));
vi.mock('@main/core/sessions/set-session-id', () => ({
  setProviderSessionId: async (_id: string, native: string) => { record(native); return { success: true, data: undefined }; },
  clearProviderSessionId: async () => { record(null); },
}));
vi.mock('@main/core/sessions/session-service', () => ({ sessionService: { ensureSessionMounted: async () => ({ workspaceId: 'w' }) } }));
vi.mock('@main/core/projects/utils', () => ({ resolveWorkspace: async () => ({ id: 'w' }) }));
vi.mock('@gugu/session-plugins/agents', () => ({ resolveSessionpageCredentialLifecycle: () => ({ sourceChangeSession: 'replace' }) }));
vi.mock('@main/core/sessions/effort-after-model-choice', () => ({ applyModelChoiceToConfig: async () => {} }));
vi.mock('@main/core/sessions/platform-model-selection', () => ({
  sessionPlatformModel: vi.fn(), forgetSessionPlatformModel: vi.fn(), recordSessionPlatformModel: vi.fn(),
}));
vi.mock('@main/core/usage/model-source-recorder', () => ({ lastModelSource: () => 'gugu' }));
vi.mock('@main/core/sessions/record-unstarted-session-choice', () => ({ recordUnstartedSessionChoice: vi.fn() }));
vi.mock('@main/core/sessions/live-model-switch', () => ({ announceSessionModel: vi.fn(), recordLiveModelSwitch: vi.fn() }));
vi.mock('@main/core/sessions/switched-model-memory', () => ({ armSwitchedModelMemory: vi.fn() }));
vi.mock('@main/core/session-timeline/live-options', () => ({ readSessionOptions: vi.fn() }));
vi.mock('@main/core/acp/controller', () => ({ getAcpRuntimeClient: vi.fn() }));
vi.mock('@main/core/acp/session-summary-reader', () => ({ endRunningReply: vi.fn() }));
vi.mock('@main/core/agents/codex-channel-switch', () => ({ codexChannelSwitchNeedsNewThread: vi.fn() }));
import { lifeStore } from './session-pending';
import { reloadEmdashSession } from './session-reload';

const session = { id: 's', projectId: 'p', workspaceId: 'w', providerId: 'opencode', runtime: 'pty' };
let fixture: Awaited<ReturnType<typeof openFixture>>;
const config = () => JSON.parse((fixture.sqlite.prepare("SELECT config FROM sessions WHERE id = 's'").get() as { config: string }).config) as Record<string, unknown>;
const recorded = () => (fixture.sqlite.prepare("SELECT provider_session_id AS id FROM sessions WHERE id = 's'").get() as { id: string | null }).id;
const record = (native: string | null) => fixture.sqlite.prepare("UPDATE sessions SET provider_session_id = ? WHERE id = 's'").run(native);

/** Each start, with the engine session it opens and the first line it was given. */
let log: string[];
let startFault: Error | undefined;
beforeEach(async () => {
  fixture = await openFixture('empty'); h.db = fixture.db; log = []; startFault = undefined; h.ran = async () => true;
  fixture.sqlite.exec(`INSERT INTO projects(id,name,path) VALUES ('p','P','/repo');
    INSERT INTO sessions(id,project_id,title,runtime,provider_session_id,config) VALUES ('s','p','S','pty','old','{"type":"pty","version":"1","model":"gugu-model","initialPrompt":"first line","initialMessageId":"m1"}')`);
  let made = 0; let open = '';
  h.life = new SessionLife({ logger: noopLogger, sessions: () => ['s'], store: () => lifeStore,
    adapter: () => ({ leg: 'pty', timing: 'idle-only',
      run: async <K extends StageName>(at: K, _have: unknown, ctx: { gen: unknown }) => {
        if (at === 'process') {
          if (startFault) throw startFault;
          // As `spawnPtySession`: a session with no engine session is started with the first line its config holds.
          const first = recorded() === null ? config().initialPrompt : undefined;
          open = recorded() ?? `new-${made += 1}`; record(open); log.push(`start ${open}${first ? ` with "${String(first)}"` : ''}`);
        }
        return (at === 'identity' ? { kind: 'bound', agentUserId: 'agent' } : { at, gen: ctx.gen, timing: 'idle-only' }) as StageOut[K];
      },
      dispatch: async () => ({ result: 'accepted', nativeReceiptId: 'native' }),
      teardown: async () => {}, onExit: () => () => {}, onAgent: () => () => {} }),
    forks: () => [], allForks: () => [], parentOf: () => null, ownedBy: async () => true,
    markRead: async () => {}, letGo: async () => {}, reportFailure: async () => {}, publish: () => {}, removed: () => {}, failed: vi.fn(), refuseOutsideHome: () => {}, now: Date.now });
});
afterEach(() => { fixture.close(); h.db = undefined; });

const life = () => h.life as SessionLife;
const toOwnModel = async () => {
  await life().signIn('A');
  life().start('s', 'user-open'); await life().quiescent('s');
  return reloadEmdashSession({ sessionId: 's', reason: 'model', model: 'own-model', modelSource: 'own' });
};

it('a first line that ran is not sent again to the new engine session', async () => {
  await expect(toOwnModel()).resolves.toEqual({ nativeSession: 'replaced' });
  expect(log).toEqual(['start old', 'start new-1']);
  expect(config()).not.toHaveProperty('initialPrompt');
  expect(config()).not.toHaveProperty('initialMessageId');
});

it('a first line the engine never ran goes to the new engine session', async () => {
  h.ran = async () => false;
  await toOwnModel();
  expect(log).toEqual(['start old', 'start new-1 with "first line"']);
});

it('a session that never got an engine session keeps its first line, with no record to ask', async () => {
  record('s');
  h.ran = async () => { throw new Error('no record under this id'); };
  await toOwnModel();
  expect(log).toEqual(['start s', 'start new-1 with "first line"']);
});

it('a start that fails puts back the first line with the settings and the engine session', async () => {
  await life().signIn('A');
  life().start('s', 'user-open'); await life().quiescent('s');
  startFault = new Error('engine did not start');
  await expect(toOwnModel()).rejects.toThrow('engine did not start');
  expect(recorded()).toBe('old');
  expect(config()).toMatchObject({ model: 'gugu-model', initialPrompt: 'first line', initialMessageId: 'm1' });
});

it('a record that cannot be read fails the change, and the session stays on its engine session and settings', async () => {
  h.ran = async () => { throw new Error('database is locked'); };
  await expect(toOwnModel()).rejects.toThrow('database is locked');
  expect(log).toEqual(['start old']);
  expect(recorded()).toBe('old');
  expect(config()).toMatchObject({ model: 'gugu-model', initialPrompt: 'first line', initialMessageId: 'm1' });
});
