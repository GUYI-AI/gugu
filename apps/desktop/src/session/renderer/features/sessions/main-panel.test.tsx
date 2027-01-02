// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ kind: 'project-error', reach: 'Lab Mac is offline' as string | null, link: 'closed', cloud: false, deviceId: 'mac-1' as string | null, presence: 'present', connection: 'offline', bornHere: false }));
const ensureMounted = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const fill = vi.hoisted(() => vi.fn());
const wake = vi.hoisted(() => ({ code: null as string | null, retry: vi.fn(), recharge: vi.fn(), billingAllowed: true }));
vi.mock('@/lib/appLinks', () => ({ canPurchaseHere: () => wake.billingAllowed }));
vi.mock('@/lib/billing/settingsDestination', () => ({ openCreditSettings: wake.recharge }));
vi.mock('react-i18next', async importOriginal => ({ ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string, args?: {device: string}) => key + (args?.device ? ': ' + args.device : '') }) }));
vi.mock('@/components/cloudComputer/WakeSteps', () => ({ CloudWakeSteps: () => null }));
vi.mock('./open-session-in-session', () => ({ openSessionInSessionWhenReady: fill }));
vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({
  // A listed session's store: unprovisioned until ready; a project that never mounted has none.
  getSessionPageStore: () => state.kind === 'creating' ? { state: 'unregistered', phase: 'creating', bornHere: state.bornHere, data: { projectId: 'p' } }
    : ['idle', 'provisioning', 'provision-error'].includes(state.kind)
    ? { state: 'unprovisioned', phase: ({ idle: 'idle', provisioning: 'provision', 'provision-error': 'provision-error' } as Record<string, string>)[state.kind], bornHere: state.bornHere, data: { projectId: 'p' } }
    : state.kind === 'ready' ? { state: 'provisioned', data: { projectId: 'p' } } : undefined,
  sessionViewKind: () => state.kind,
  getSessionManagerStore: () => ({}), sessionErrorMessage: () => 'Connection lost',
}));
vi.mock('@renderer/features/sessions/session-view-context', () => ({
  useSessionViewContext: () => ({ projectId: 'p', sessionId: 's' }), useWorkspaceViewModel: () => ({}),
}));
vi.mock('@renderer/features/projects/stores/project-selectors', () => ({ getProjectManagerStore: () => ({ ensureMounted }) }));
vi.mock('@renderer/features/projects/project-presence', () => ({ projectPresence: () => state.presence }));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({ remoteHostsStore: { device: () => ({ label: 'Lab Mac', lastSeenAt: null }), connectionState: () => state.connection, cloudScope: () => state.cloud ? { state: 'asleep' } : null, wakeCloudComputer: wake.retry, findListedSession: () => { throw new Error('Input eligibility must not read the directory'); } } }));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => state.deviceId } }));
vi.mock('@renderer/lib/machine-clients', () => ({ machineLinkState: () => state.link }));
vi.mock('./workspace-backend/workspace-surface', () => ({ workspaceReachLabel: () => state.reach }));
const bought = vi.hoisted(() => ({ talk: null as null | { text: string; action?: { label: string; run: () => void } } }));
vi.mock('@/components/cloudComputer/talk', () => ({ useCloudComputerTalk: () => bought.talk }));
vi.mock('@renderer/features/apps/apps-location', () => ({ openAppsLocation: vi.fn() }));
vi.mock('./use-cloud-computer-gate', () => ({ useCloudComputerGate: () => state.cloud ? { label: 'Cloud', deviceId: 'mac-1', failure: wake.code ? { reason: 'refused', code: wake.code, message: 'private diagnostic' } : null } : null }));
vi.mock('./session-tab-registry', () => ({ sessionTabView: {} }));
vi.mock('./view/session-main-column', () => ({ SessionMainColumn: () => null }));
vi.mock('@renderer/lib/ui/button', () => ({ Button: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => <button onClick={onClick}>{children}</button> }));
vi.mock('@renderer/features/sessions/leave-session-view', () => ({ leaveSessionView: vi.fn() }));
vi.mock('@/lib/loading/LoadingIndicator', () => ({ LoadingIndicator: ({ label }: { label: string }) => <span>{label}</span> }));
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ info: vi.fn() }) }));
const agent = vi.hoisted(() => ({ mine: false }));
vi.mock('./session-details-tab-view', () => ({ SessionDetails: ({ sessionId }: { sessionId: string }) => <span>details of {sessionId}</span> }));
vi.mock('./stores/session-agent-bindings', () => ({ sessionAgentBindings: { bindingFor: () => ({ agentUserId: 'a1' }) } }));
vi.mock('@/lib/ownedAgentConversation', () => ({ isOwnedAgentPeer: () => agent.mine, useOwnedAgentEntries: () => true }));

import { SessionContentGate } from './main-panel';

let root: Root;
let container: HTMLDivElement;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  state.kind = 'project-error'; state.reach = 'Lab Mac is offline'; state.link = 'closed'; state.cloud = false; state.deviceId = 'mac-1'; state.presence = 'present'; state.connection = 'offline'; state.bornHere = false; fill.mockClear(); ensureMounted.mockClear();
  agent.mine = false; bought.talk = null; wake.code = null; wake.billingAllowed = true; wake.retry.mockClear(); wake.recharge.mockClear();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });
const render = () => act(() => root.render(<SessionContentGate><span>Task workspace</span></SessionContentGate>));
/** What the block says, without its strip (the cold strip carries the machine's connection state, #2301 Q3). */
const body = () => [...container.querySelectorAll('[data-slot="cold-session-strip"]')].reduce((text, strip) => text.replace(strip.textContent ?? '', ''), container.textContent ?? '');
const stripState = () => container.querySelector('[data-slot="cold-session-strip"] [data-testid="session-machine-status"]')?.getAttribute('data-state');

// owner 11-24: one page. A session whose machine does not answer opens as its usual page (the machine's state in its strip),
// ❌ a separate offline page.
describe('a session whose machine does not answer', () => {
  it.each(['idle', 'provisioning', 'provision-error'])('draws its usual page and fills its conversation once: %s', kind => {
    state.kind = kind;
    render();
    expect(container.textContent).toBe('Task workspace');
    expect(container.querySelector('button')).toBeNull();
    expect(fill).toHaveBeenCalledExactlyOnceWith({ projectId: 'p', sessionId: 's', onlyIfNoTabs: true });
    state.kind = 'ready'; state.reach = null; state.link = 'open';
    render();
    expect(container.textContent).toBe('Task workspace');
    expect(fill).toHaveBeenCalledOnce();
  });

  it.each(['project-mounting', 'project-error'])('names the offline computer and says what to check there: %s', kind => {
    state.kind = kind;
    render();
    expect(body()).toContain('connection.checkDevice: Lab Mac');
    expect(stripState()).toBe('device_offline');
    expect(container.querySelector('button')).toBeNull();
  });

  // A bought computer that cannot work is not one to go and open: the block says what stops it, with what can be done.
  it('says what stops a bought cloud computer, ahead of the offline words and of waking it', () => {
    const renew = vi.fn();
    bought.talk = { text: 'expired', action: { label: 'renew', run: renew } };
    state.kind = 'project-mounting'; state.cloud = true;
    render();
    expect(body()).toBe('expiredrenew');
    act(() => container.querySelector('button')!.click());
    expect(renew).toHaveBeenCalledOnce();
    bought.talk = null;
    render();
    expect(container.textContent).toBe('remoteHost.status.waking');
  });

  it("keeps my own agent's details beside what it says of the computer", () => {
    render();
    expect(container.textContent).not.toContain('details of');
    agent.mine = true;
    state.kind = 'project-mounting';
    render();
    expect(body()).toContain('connection.checkDevice: Lab Mac');
    expect(container.querySelector('[data-slot="cold-session-details"]')?.textContent).toBe('details of s');
  });

  it('asks for SSH when the link needs it, and for Gugu only when the account there is gone', () => {
    state.connection = 'sign-in';
    render();
    expect(body()).toContain('connection.signInSsh: Lab Mac');
    expect(body()).not.toContain('connection.signInOnDevice');
    state.connection = 'notSignedIn';
    render();
    expect(body()).toContain('connection.signInOnDevice: Lab Mac');
    state.connection = 'connecting';
    render();
    expect(container.querySelector('[data-testid="device-offline-help"]')).toBeNull();
  });

  it('fills the conversation once the machine is back and the session ready', () => {
    state.reach = null;
    render();
    expect(stripState()).toBe('device_offline');
    expect(fill).not.toHaveBeenCalled();
    state.kind = 'ready'; state.link = 'open';
    render();
    expect(container.textContent).toBe('Task workspace');
    expect(fill).toHaveBeenCalledExactlyOnceWith({ projectId: 'p', sessionId: 's', onlyIfNoTabs: true });
    render();
    expect(fill).toHaveBeenCalledOnce();
  });

  it('retains the ready workspace during a disconnect or reconnect', () => {
    state.kind = 'ready';
    render();
    expect(container.textContent).toBe('Task workspace');
    state.link = 'connecting';
    render();
    expect(container.textContent).toBe('Task workspace');
    expect(fill).not.toHaveBeenCalled();
  });

  it('keeps cloud wake ahead of it', () => {
    state.cloud = true;
    render();
    expect(container.textContent).toBe('remoteHost.status.waking');
  });

  it('uses the conversation credit prompt and top-up action instead of retry for a refused wake', () => {
    state.cloud = true; wake.code = 'credits_exhausted';
    render();
    expect(container.textContent).toBe('transcript.creditsExhaustedtranscript.rechargeCredits');
    expect(container.querySelector('p')?.classList.contains('text-foreground')).toBe(true);
    act(() => container.querySelector('button')?.click());
    expect(wake.recharge).toHaveBeenCalledOnce();
    expect(wake.retry).not.toHaveBeenCalled();
  });

  it('keeps non-credit wake failures retryable and the no-billing surface read-only', () => {
    state.cloud = true; wake.code = 'credits_exhausted'; wake.billingAllowed = false;
    render();
    expect(container.textContent).toBe('transcript.creditsExhaustedReadonly');
    expect(container.querySelector('button')).toBeNull();
    wake.code = 'membership_expired';
    render();
    expect(container.querySelector('p')?.classList.contains('text-foreground-destructive')).toBe(true);
    expect(container.querySelector('button')?.textContent).toBe('common.retry');
    act(() => container.querySelector('button')?.click());
    expect(wake.retry).toHaveBeenCalledExactlyOnceWith('mac-1');
  });

  it('does not fill an ordinary online task or a user-emptied layout', () => {
    state.kind = 'ready'; state.reach = null; state.link = 'open';
    render(); render();
    expect(container.textContent).toBe('Task workspace');
    expect(fill).not.toHaveBeenCalled();
  });

  it('keeps an ordinary failure actionable when the machine is connected', () => {
    state.reach = null; state.link = 'open';
    render();
    expect(container.textContent).toContain('session.setUpWorkspaceFailed');
    expect(container.querySelector('button')?.textContent).toBe('common.retry');
  });

  // An agent this page just created, while its workspace is being prepared: its usual page from the first frame, ❌ a
  // spinner page between.
  it('draws its usual page while the workspace of an agent it created is being prepared and the machine answers', () => {
    state.kind = 'provisioning'; state.reach = null; state.link = 'open'; state.bornHere = true;
    render();
    expect(container.textContent).toBe('Task workspace');
  });

  // From the send: the page this agent will have, its first message on it (@@@creation-before-the-host), ❌ "Creating agent".
  it('draws its usual page while an agent it created is being created', () => {
    state.kind = 'creating'; state.reach = null; state.link = 'open'; state.bornHere = true;
    render();
    expect(container.textContent).toBe('Task workspace');
  });

  // Only the page that created it knows its first message; a session opened again is prepared behind the spinner page.
  it('reopening an old session still spins while its workspace is being prepared', () => {
    state.kind = 'provisioning'; state.reach = null; state.link = 'open';
    render();
    expect(container.textContent).toBe('session.settingUpWorkspace');
  });

  it('still says it is preparing a session that is not being prepared yet (idle)', () => {
    state.kind = 'idle'; state.reach = null; state.link = 'open';
    render();
    expect(container.textContent).toBe('session.settingUpWorkspace');
  });
});

// #3425 A project of another machine that the table does not have yet, while only its machine's own list can say whether it exists
// (the machine's hidden task workspace is in no account copy): the guard lets the view through, and the pane must not be blank.
describe('a project of another machine that is not in the table yet', () => {
  it('says the machine is away for an unmounted project', () => {
    state.kind = 'missing'; state.presence = 'unknown';
    render();
    expect(body()).toContain('connection.checkDevice: Lab Mac');
    expect(stripState()).toBe('device_offline');
    expect(container.querySelector('button')).toBeNull();
  });

  it('keeps cloud wake ahead of it, as for an unmounted project', () => {
    state.kind = 'missing'; state.presence = 'unknown'; state.cloud = true;
    render();
    expect(container.textContent).toBe('remoteHost.status.waking');
  });

  it('does not start mounting before the project is registered; mounts when it is', () => {
    state.kind = 'missing'; state.presence = 'unknown';
    render();
    expect(ensureMounted).not.toHaveBeenCalled();
    state.kind = 'project-mounting'; state.presence = 'present';
    render();
    expect(ensureMounted).toHaveBeenCalledExactlyOnceWith('p');
  });

  it('stays empty for a project known to be gone, and for one no machine owns', () => {
    state.kind = 'missing'; state.presence = 'deleted';
    render();
    expect(container.textContent).toBe('');
    state.presence = 'unknown'; state.deviceId = null;
    render();
    expect(container.textContent).toBe('');
  });
});
