import { StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition';
import { SessionSettingsContent } from '@renderer/features/settings/components/SettingsPage';
import { CustomModelsGroup } from '@/components/settings/CustomModelsGroup';
import { connectionDetails } from '@renderer/features/settings/subscriptions/subscription-queries';

import { GuguSubscriptionRow } from '@renderer/features/settings/subscriptions/GuguSubscriptionRow';
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { QueryClientProvider } from '@tanstack/react-query';
import { followRendererSession, queryClient } from '@/lib/replica';
import { setLocalePreference } from '@/i18n';
import type { AgentHomeScan, AuthStatusModelState, HarnessConnection } from '@gugu/session-core/workspace-server/agent-config';
import { modalStore } from '@renderer/lib/modal/modal-store';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@/components/settings/ModelSettings.css';

const CLAUDE = { id: 'claude', name: 'Claude Code', reading: 'installed', status: 'available', capabilities: { auth: { kind: 'supported', methods: [{ kind: 'cli-login', id: 'claude-login', name: 'Claude', args: ['auth', 'login'] }] } } };
// #2507 其他家:Kimi 能在产品里登录(cli-login),Pi 没有任何登录方法。
const KIMI = { id: 'kimi', name: 'Kimi', reading: 'installed', status: 'available', capabilities: { auth: { kind: 'supported', methods: [{ kind: 'cli-login', id: 'kimi-login', name: 'Kimi', args: ['login'] }] } } };
const PI = { id: 'pi', name: 'Pi', reading: 'installed', status: 'available', capabilities: {} };
const QWEN = { id: 'qwen', name: 'Qwen Code', reading: 'installed', status: 'available', capabilities: {} };
const KIRO = { id: 'kiro', name: 'Kiro', reading: 'installed', status: 'available', capabilities: {
  auth: { kind: 'supported', methods: [{ kind: 'cli-login', id: 'kiro-login', name: 'Kiro', args: ['login'] }] },
} };
// MiMo keeps its CLI account and vendor key in the same connection block.
const MIMO = { id: 'mimocode', name: 'MiMo Code', reading: 'installed', status: 'available', capabilities: {
  auth: { kind: 'supported', methods: [{ kind: 'cli-login', id: 'mimo-login', name: 'MiMo', args: ['auth', 'login'] }], vendorKey: { envVars: ['XIAOMI_API_KEY'], unsetEnv: ['XIAOMI_API_KEY'] } },
} };
// 有图标才会画到真正读主题的那一层(没图标时 AppIcon 只画一块底色)。
const ICONS = {
  claude: { kind: 'svg', variants: [{ minSize: 0, light: '<svg viewBox="0 0 1 1"></svg>' }], plate: { color: '#D97757', mark: 'white' } },
};

// 宿主只答「这台机器装了哪些 agent」;其余调用挂起不回(❌ 抛错 —— 抛错会落成测试之外的未处理错误)。
vi.mock('@renderer/lib/ipc', async (importOriginal) => {
  const pending = () => new Promise(() => {});
  const answers: Record<string, (...args: never[]) => Promise<unknown>> = {
    listManagement: async () => [
      CLAUDE,
      ...(control.codex ? [{ id: 'codex', name: 'Codex', reading: 'installed', status: 'available', capabilities: { auth: { ...CLAUDE.capabilities.auth, methods: [{ kind: 'cli-login', id: 'codex-login', name: 'Codex', args: ['login'], headlessArgs: ['login', '--device-auth'] }] } } }] : []),
      ...(control.others ? [KIMI, PI] : []),
      ...(control.detectedPlan ? [{ id: 'copilot', name: 'Copilot', reading: 'installed', status: 'available', capabilities: { ...CLAUDE.capabilities, subscription: true } }] : []),
      ...(control.keyed ? [QWEN, KIRO, MIMO] : []),
      ...(control.antigravity ? [{ id: 'antigravity', name: 'Antigravity', reading: 'installed', status: 'available', capabilities: {
        subscription: true, auth: { kind: 'supported', connections: { kind: 'managed' }, methods: [{ kind: 'cli-login', id: 'google', name: 'Google', args: ['acp', '--login'], headlessArgs: ['acp', '--login'] }] },
      } }] : []),
    ].map(agent => ({
      installOptions: [],
      ...agent,
      // 资源库详情画安装那一格要的几样(订阅页不读)。
      capabilities: {
        hostDependency: { updates: { kind: 'none' }, uninstall: { kind: 'none' } },
        hooks: { kind: 'none' },
        sessions: { kind: 'stateless' },
        ...agent.capabilities,
      },
    })),
    list: async () => answers.listManagement!(),
    listIcons: async () => ICONS,
    modelCatalog: async () => ({ state: { kind: 'ready', models: [] }, refreshing: false }),
    // 资源库详情(与订阅页同一块「连接」,#2507)。
    getManagement: async (id: string) =>
      (await answers.listManagement!() as Array<{ id: string }>).find(candidate => candidate.id === id) ?? null,
    listAgentInstallationStatus: async () => [],
    getSettings: async () => null,
  };
  const agents = new Proxy({}, { get: (_, key) => answers[String(key)] ?? pending });
  const namespace = new Proxy({}, { get: () => pending });
  const original = await importOriginal<typeof import('@renderer/lib/ipc')>();
  const testRpc = new Proxy({}, { get: (_, key) => (key === 'agents' ? agents : namespace) });
  return {
    ...original,
    rpc: testRpc,
    rpcOn: () => testRpc,
    // 「关闭并切换」的进度由测试按主进程的样子推。
    onMachineEvent: ((machine, event, cb) => {
      if (event.name !== 'subscriptions:switch-progress') return original.onMachineEvent(machine, event, cb);
      const listener = cb as (data: { providerId: string; closed: number; total: number }) => void;
      control.progressListeners.add(listener);
      return () => control.progressListeners.delete(listener);
    }) as typeof original.onMachineEvent,
  };
});

// 套餐读数可以被按住不答(看「刷新」读着的时候画成什么样)。
const control = vi.hoisted(() => ({
  hold: null as Promise<void> | null,
  membershipError: false,
  held: 0,
  created: null as Record<string, unknown> | null,
  removed: [] as string[],
  renamed: [] as { providerId: string; connectionId: string; name: string }[],
  origin: undefined as 'environment' | 'config-file' | undefined,
  forcedUsage: [] as string[],
  selected: '',
  connections: [] as HarnessConnection[],
  codex: false,
  agentHomes: [] as AgentHomeScan[],
  others: false,
  signedOut: false,
  /** Signed out only these connections (empty: every connection follows `signedOut`). */
  signedOutOnly: [] as string[],
  expired: false,
  rejectSelect: false,
  selectMessage: 'Switch failed',
  selectBusy: null as { providerId: string; count: number } | null,
  stopBusySessions: [] as boolean[],
  oldHost: false,
  closeHold: null as Promise<void> | null,
  progressListeners: new Set<(data: { providerId: string; closed: number; total: number }) => void>(),
  usageByConnection: {} as Record<string, { windowMinutes: number; usedPercent: number; group?: string; resetsAt?: number }[]>,
  /** A whole usage answer for one connection: a reading, a failed read, or one that never settles. */
  usageAnswerByConnection: {} as Record<string, 'pending' | 'fail' | 'fail-once' | 'error-once' | Record<string, unknown>>,
  /** How many times each connection's usage was read. */
  usageReads: {} as Record<string, number>,
  connectionsError: false,
  keyed: false,
  /** 这几家各有各的连接(缺席的家共用 `connections`,与之前一样)。 */
  connectionsByProvider: {} as Record<string, HarnessConnection[]>,
  detectedPlan: false,
  antigravity: false,
  nativePayer: undefined as 'api-key' | 'custom-endpoint' | undefined,
  /** The CLI's own login is a subscription sign-in (a ChatGPT / Claude account, as `codex login` writes it). */
  nativeCredentialKind: undefined as 'api-key' | 'subscription' | undefined,
  /** Signed in with no account name and no plan reader (CodeBuddy, Kimi): the plan reading is a bare `unknown`. */
  bareLogin: false,
  signInFixture: false,
  nextAttempt: 0,
  starts: [] as { providerId: string; connectionId: string; methodId: string; headless?: boolean; manualBrowser?: boolean }[],
  endedAttempts: [] as string[],
  drafts: new Map<string, { providerId: string; connection: HarnessConnection; authenticated: boolean }>(),
  authListeners: new Map<string, (state: AuthStatusModelState) => void>(),
  clipboard: [] as string[],
  externalOpens: [] as string[],
  inputs: [] as string[],
  createHold: null as Promise<void> | null,

}));

function signedOut(connectionId: string | undefined): boolean {
  return control.signedOut && (!control.signedOutOnly.length || control.signedOutOnly.includes(connectionId ?? ''));
}
function connectionsOf(providerId: string | undefined): HarnessConnection[] {
  return (providerId && control.connectionsByProvider[providerId]) || control.connections;
}

vi.mock('@renderer/lib/open-web-link', async importOriginal => ({
  ...(await importOriginal<typeof import('@renderer/lib/open-web-link')>()),
  copyExternalLink: async (url: string) => { control.clipboard.push(url); return true; },
  openExternalLinkInBrowser: (url: string) => { control.externalOpens.push(url); },
}));

vi.mock('@renderer/lib/acp/auth-login-binding', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/lib/acp/auth-login-binding')>()),
  AcpAuthLoginBinding: {
    create: async (input: (typeof control.starts)[number]) => {
      control.starts.push(input);
      const device = input.providerId === 'codex' && input.headless === true;
      const code = input.providerId === 'claude';
      const url = device ? 'https://auth.openai.com/codex/device'
        : code ? 'https://claude.ai/oauth/authorize?fixture=review'
          : input.providerId === 'antigravity' ? 'https://accounts.google.com/o/oauth2/v2/auth?fixture=review'
            : 'https://auth.openai.com/oauth/authorize?fixture=review';
      return {
        status: { follow: (listener: (state: AuthStatusModelState) => void) => {
          control.authListeners.set(input.connectionId, listener);
          listener({ status: { kind: 'unauthenticated' }, login: {
            methodId: input.methodId, startedAt: 1, exit: null,
            transport: code || device || input.providerId === 'antigravity' ? 'terminal' : 'acp-authenticate',
            pendingUrl: { id: input.connectionId, url }, userCode: device ? 'TEST-1234' : null, awaitingInput: code,
          } });
          return () => control.authListeners.delete(input.connectionId);
        } },
        markUrlHandled: () => {},
        dispose: () => control.authListeners.delete(input.connectionId),
        sendInput: (text: string) => control.inputs.push(text),
      };
    },
  },
}));

vi.mock('@/store/auth', () => ({ useAuth: () => ({ user: { id: 'subscription-test' } }) }));
vi.mock('@/lib/billing', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/billing')>()),
  formatCredits: (value: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value),
  quotaWindowViews: () => ({ period: { hours: 744, limit: 4, remaining: 3.2 - control.held, freesAt: new Date('2026-11-01T00:00:00Z') } }),
  useSpendingPower: () => ({ membership: control.membershipError ? null : { tier: 'free', expiresAt: null }, power: { spendable: 8.2 - control.held, periodCredits: 3.2, walletCredits: 5, held: control.held },
    balanceError: control.membershipError ? 'offline' : null, windowsError: null, activityRevision: 0,
    windows: { plan_id: 'free', period_credits: 4, period_used: 0.8, period_started_at: '2026-10-01T00:00:00Z', period_ends_at: '2026-11-01T00:00:00Z', outstanding_credits: control.held, credits_per_usd: 1 } }),
  refreshSpendingPower: () => {},
}));
vi.mock('@renderer/lib/stores/use-agent-auth-status', () => ({
  useAgentAuthStatus: (providerId: string) => ({ auth: { status: signedOut(connectionsOf(providerId).find(connection => connection.current)?.id) ? { kind: 'unauthenticated', ...(control.expired ? { reason: 'expired' } : {}) } : control.bareLogin ? { kind: 'authenticated' } : { kind: 'authenticated', account: 'me@example.test' }, login: null }, refresh: async () => {} }),
  useExpiredAgentIds: () => new Set(),
}));

vi.mock('@renderer/lib/agent-config/runtime-client', () => ({
  getAgentConfigRuntimeClient: async () => ({
    scanAgentHomes: async ({ providerIds }: { providerIds?: string[] }) => ({
      success: true, data: control.agentHomes.filter((home) => !providerIds || providerIds.includes(home.providerId)),
    }),
    setSignInSource: async ({ providerId, source }: { providerId: string; source: 'terminal' | 'gugu' }) => {
      const row = connectionsOf(providerId).find(item => item.id === 'native')!;
      row.signInSource = source;
      row.terminal = source === 'terminal';
      return { success: true, data: undefined };
    },
    listCustomModels: async () => ({ success: true, data: [] }),
    listConnections: async ({ providerId }: { providerId?: string } = {}) => control.connectionsError
      ? { success: false, error: { message: 'Connections offline' } }
      // Copies, as the real host's answer is after IPC: the cache keeps (and in development freezes) what it is handed.
      : { success: true, data: connectionsOf(providerId).map(connection => ({ ...connection })) },
    refreshAuthStatus: async ({ providerId, connectionId }: { providerId: string; connectionId?: string }) => {
      const draft = connectionId && control.drafts.get(connectionId);
      if (draft) {
        if (draft.authenticated && !connectionsOf(providerId).some(connection => connection.id === draft.connection.id)) connectionsOf(providerId).push(draft.connection);
        return { success: true, data: { kind: draft.authenticated ? 'authenticated' : 'unauthenticated' } };
      }
      const credentialKind = connectionId === 'native' && control.nativeCredentialKind
        ? control.nativeCredentialKind : providerId === 'antigravity' || providerId === 'codex' && connectionId === 'native' ? 'subscription' : undefined;
      return { success: true, data: signedOut(connectionId) ? { kind: 'unauthenticated', ...(control.expired ? { reason: 'expired' } : {}) } : { kind: 'authenticated', account: 'me@example.test', ...(credentialKind ? { credentialKind } : {}), ...(control.origin ? { credentialSource: control.origin } : {}) } };
    },
    cancelLogin: async ({ connectionId }: { connectionId: string }) => {
      control.endedAttempts.push(connectionId);
      const draft = control.drafts.get(connectionId);
      if (draft?.providerId === 'codex') control.drafts.delete(connectionId);
      return { success: true };
    },
    createConnection: async (input: Record<string, unknown>) => {
      control.created = input;
      if (control.signInFixture) {
        if (control.createHold) await control.createHold;
        const connection: HarnessConnection = { id: `attempt-${++control.nextAttempt}`, kind: 'account',
          name: input.providerId === 'codex' ? 'Codex 2' : 'Claude 2', current: false };
        control.drafts.set(connection.id, { providerId: input.providerId as string, connection, authenticated: false });
        return { success: true, data: connection };
      }
      if (input.reauthenticateConnectionId) {
        const draft: HarnessConnection = { id: 'codex-reauth-attempt', kind: 'account', name: 'Saved plan', current: false };
        return { success: true, data: draft };
      }
      const connection: HarnessConnection = input.kind === 'account'
        ? { id: 'account-1', kind: 'account', name: 'Claude 1', current: false }
        : { id: 'api-1', kind: 'account', name: 'Saved API',
          ...(Array.isArray(input.models) ? { models: input.models as string[] } : {}), current: false };
      connectionsOf(input.providerId as string).push(connection);
      return { success: true, data: connection };
    },
    renameConnection: async (input: { providerId: string; connectionId: string; name: string }) => {
      control.renamed.push(input);
      const list = connectionsOf(input.providerId);
      const target = list.find(connection => connection.id === input.connectionId)!;
      target.name = input.name;
      return { success: true, data: { ...target } };
    },
    // 宿主读这个地址的模型清单(#2507 第 6 轮)。
    listConnectionModels: async () => ({ success: true, data: { kind: 'listed', models: ['qwen3-coder-plus', 'qwen3-max'] } }),
    removeConnection: async ({ providerId, connectionId }: { providerId?: string; connectionId: string }) => {
      control.removed.push(connectionId);
      control.drafts.delete(connectionId);
      const list = connectionsOf(providerId);
      const index = list.findIndex(c => c.id === connectionId);
      if (index !== -1) list.splice(index, 1);
      return { success: true };
    },
    selectConnection: async ({ providerId, connectionId, stopBusySessions }: { providerId?: string; connectionId: string; stopBusySessions?: boolean }) => {
      control.stopBusySessions.push(stopBusySessions === true);
      if (stopBusySessions && control.closeHold) await control.closeHold;
      // 「关闭并切换」= 正在工作的也关掉:宿主不再拒。
      if (control.rejectSelect && !(stopBusySessions && control.selectBusy && !control.oldHost)) {
        return { success: false, error: { type: 'invalid-state', message: control.selectMessage, ...(control.selectBusy ? { sessionsBusy: control.selectBusy } : {}) } };
      }
      control.selected = connectionId;
      if (providerId && control.connectionsByProvider[providerId]) {
        control.connectionsByProvider[providerId] = control.connectionsByProvider[providerId].map(c => ({ ...c, current: c.id === connectionId }));
      } else {
        control.connections = control.connections.map(c => ({ ...c, current: c.id === connectionId }));
      }
      return { success: true };
    },
    readSubscription: async ({ providerId, connectionId }: { providerId?: string; connectionId?: string }) => {
      if (providerId === 'copilot') return { success: true, data: { payer: 'subscription', plan: 'Copilot Pro' } };
      if (connectionId === 'native' && control.nativePayer) return { success: true, data: { payer: control.nativePayer } };
      if (control.hold) await control.hold;
      if (control.bareLogin) return { success: true, data: { payer: 'unknown' } };
      return { success: true, data: signedOut(connectionId) ? { payer: 'not-signed-in' } : { payer: 'subscription', plan: providerId === 'antigravity' ? 'Google AI Pro' : 'Claude Max 20x' } };
    },
    readSubscriptionUsage: async ({ providerId, connectionId, force }: { providerId?: string; connectionId?: string; force?: boolean }) => {
      if (force && connectionId) control.forcedUsage.push(connectionId);
      const answer = connectionId ? control.usageAnswerByConnection[connectionId] : undefined;
      const reads = connectionId ? control.usageReads[connectionId] = (control.usageReads[connectionId] ?? 0) + 1 : 0;
      if (answer === 'pending') return new Promise(() => {});
      if (answer === 'fail' || answer === 'fail-once' && reads === 1) return { success: false, error: { type: 'invalid-state', message: 'Usage service offline' } };
      if (answer === 'error-once' && reads === 1) return { success: true, data: { kind: 'unavailable', reason: 'error', message: 'No quota windows', readAt: Date.now() } };
      if (answer && typeof answer === 'object') return { success: true, data: answer };
      return {
      success: true,
      data: {
        kind: 'windows',
        onDemand: true,
        readAt: Date.now(),
        // Antigravity figures name the account they belong to; the row shows them only under that account.
        ...(providerId === 'antigravity' ? { account: 'me@example.test' } : {}),
        windows: connectionId && control.usageByConnection[connectionId] ? control.usageByConnection[connectionId] : [
          { windowMinutes: 300, usedPercent: 18, resetsAt: Date.now() + 3_600_000 },
          { windowMinutes: 10_080, group: 'Fable', usedPercent: 92 },
        ],
      },
    }; },
  }),
}));

let root: Root;
let host: HTMLDivElement;
let layer: HTMLDivElement;
const thrown: unknown[] = [];
// 只收真抛出来的东西。浏览器的「ResizeObserver loop completed with undelivered notifications」也走 window error,
// 但它不是异常(error 为 null):Base UI 的菜单内容长过它这一侧的 --available-height 时，先被压到那个高度、再 flip 到另一侧，
// 两步落在同一轮 ResizeObserver 回调里(设计如此，见 @base-ui/react useAnchorPositioning 的 flip padding)。
// 菜单正好贴着视口边时(Qwen 那格：下方 220px、内容 221px)这条提示时有时无，算进来就时红时绿。
const onError = (event: ErrorEvent) => { if (event.error !== null) thrown.push(event.error); };

// Account-scoped replicas read only for a live account.
followRendererSession('SIGNED_IN', 'subscription-test');

beforeEach(() => {
  queryClient.clear();
  control.hold = null;
  control.membershipError = false;
  control.held = 0;
  control.created = null;
  control.removed = [];
  control.renamed = [];
  control.forcedUsage = [];
  control.origin = undefined;
  control.nativePayer = undefined;
  control.nativeCredentialKind = undefined;
  control.detectedPlan = false;
  control.antigravity = false;
  control.selected = '';
  control.codex = false;
  control.agentHomes = [];
  control.others = false;
  control.signedOut = false;
  control.signedOutOnly = [];
  control.bareLogin = false;
  control.expired = false;
  control.rejectSelect = false;
  control.selectMessage = 'Switch failed';
  control.selectBusy = null;
  control.stopBusySessions = [];
  control.oldHost = false;
  control.closeHold = null;
  control.progressListeners.clear();
  control.usageByConnection = {};
  control.usageAnswerByConnection = {};
  control.usageReads = {};
  control.connectionsError = false;
  control.signInFixture = false;
  control.nextAttempt = 0;
  control.starts = [];
  control.authListeners.clear();
  control.drafts.clear();
  control.clipboard = [];
  control.externalOpens = [];
  control.inputs = [];
  control.endedAttempts = [];
  control.createHold = null;
  control.keyed = false;
  control.connectionsByProvider = {};
  control.connections = [{ id: 'native', kind: 'native', name: '', current: true }];
  host = document.createElement('div');
  layer = document.createElement('div');
  for (const el of [host, layer]) {
    el.className = 'gugu-skin emlight';
    document.body.append(el);
  }
  root = createRoot(host, { onUncaughtError: (error) => thrown.push(error) });
  thrown.length = 0;
  window.addEventListener('error', onError);
});

afterEach(async () => {
  modalStore.closeModal();
  setLocalePreference('en-US');
  window.removeEventListener('error', onError);
  root.unmount();
  host.remove();
  layer.remove();
});


it('subscriptions contains only Gugu membership and does not turn membership errors into Free', async () => {
  control.membershipError = true;
  root.render(<SessionSettingsContent section="subscriptions" portalContainer={layer} />);
  await until('membership error is visible', () => host.querySelector('[data-testid="subscription-row-gugu"]')?.textContent?.includes('offline') === true);
  const gugu = host.querySelector('[data-testid="subscription-row-gugu"]')!;
  expect(gugu.querySelector('.subscription-plan-badge')).toBeNull();
  expect(host.querySelector('[data-testid="subscription-row-claude"]')).toBeNull();
  expect(host.querySelector('[data-testid="subscription-row-codex"]')).toBeNull();
  expect(host.querySelector('[data-testid="subscription-add-claude"]')).toBeNull();
  expect(thrown).toEqual([]);
});

it.each([390, 720, 1120])('Gugu credits are settings rows in a %s px container: labels left, figures in one right-aligned column', async width => {
  host.style.cssText = `width: ${width}px; container: gg-settings / inline-size`;
  root.render(<GuguSubscriptionRow />);
  await until('the Gugu balances render', () => host.querySelector('[data-testid="subscription-credits-balance"]')?.textContent?.includes('8.2') ?? false);
  const row = host.querySelector<HTMLElement>('[data-testid="subscription-row-gugu"]')!;
  const figures = ['subscription-credits-balance', 'subscription-period-credits', 'subscription-wallet-credits']
    .map(id => row.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.closest<HTMLElement>('.gg-settings-row')!);
  await untilStable('the credit rows are measured', () => figures.map(f => f.getBoundingClientRect().top).join(','));
  // Each figure is its row's trailing value, and the three share one right edge.
  const rights = figures.map(f => f.querySelector<HTMLElement>('.gg-settings-row-control')!.getBoundingClientRect().right);
  expect(Math.max(...rights) - Math.min(...rights)).toBeLessThanOrEqual(1);
  for (const f of figures) {
    expect(f.querySelector('.gg-settings-row-title')!.getBoundingClientRect().left).toBeLessThan(f.querySelector('.gg-settings-row-control')!.getBoundingClientRect().left);
  }
  // Same body size as every other settings value: no oversized total.
  const sizes = figures.map(f => getComputedStyle(f.querySelector('.subscription-figure')!).fontSize);
  expect(new Set(sizes).size).toBe(1);
  const recharge = row.querySelector<HTMLElement>('[data-testid="membership-open-web"]')!;
  expect(recharge.getAttribute('href')).toBe('https://gugu.nextmind.space/dashboard/#topup');
  expect(row.querySelector('a')?.getAttribute('href')).toBe('https://gugu.nextmind.space/dashboard/');
  expect(recharge.getBoundingClientRect().width).toBeLessThan(host.clientWidth * 0.7);
  expect(row.querySelector('[data-testid="subscription-billing-copy"]')).toBeNull();
  expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth);
});

it('explains reserved credits when the available total differs from the two balances', async () => {
  control.held = 1;
  root.render(<SessionSettingsContent section="subscriptions" portalContainer={layer} />);
  await until('the reservation is shown', () => /预留|reserved/.test(host.querySelector('[data-testid="subscription-row-gugu"]')?.textContent ?? ''));
  expect(host.querySelector('[data-testid="subscription-row-gugu"]')?.textContent).toContain('7.2');
});



it.each(['claude', 'codex'].flatMap(provider => [{ provider, expired: true }, { provider, expired: false }]))('the model page shows $provider re-login only when the saved account is expired=$expired', async ({ provider, expired }) => {
  const capture = expired && provider === 'claude' && import.meta.env.VITE_DESIGN5_CAPTURE === '1';
  if (capture) setLocalePreference('zh-CN');
  control.codex = true;
  control.signedOut = expired;
  control.expired = expired;
  control.connectionsByProvider[provider] = [{ id: 'expired-model-account', kind: 'account', name: capture ? 'Claude Max' : 'Saved plan', current: true }];
  if (capture) {
    await page.viewport(1200, 900);
    document.documentElement.dataset.theme = 'light';
    control.connectionsByProvider.codex = [];
    host.style.cssText = 'width: 940px; padding: 24px; background: var(--sidebar);';
  }
  root.render(<>
    {capture && <p style={{ marginBottom: 20, fontSize: 14 }}>组件测试夹具，非真实账号</p>}
    <div className="gg-pane gg-settings-detail"><div className="gg-settings-page gg-model-page">
      <QueryClientProvider client={queryClient}><SessionLocalizationProvider><UiPortalContainerProvider value={layer}><CustomModelsGroup /></UiPortalContainerProvider></SessionLocalizationProvider></QueryClientProvider>
    </div></div>
  </>);
  await until('the expired account is on the model list', () => !!host.querySelector(`[data-subscription-model="${provider}:expired-model-account"]`));
  const row = host.querySelector(`[data-subscription-model="${provider}:expired-model-account"]`)!;
  const reLogin = page.getByTestId('model-sign-in-expired-model-account');
  if (!expired) {
    await expect.element(page.getByTestId('model-more-expired-model-account')).toBeVisible();
    await until('the signed-in quota is read', () => !!row.querySelector('[role="meter"]'));
    await expect.element(reLogin).not.toBeInTheDocument();
    return;
  }
  expect(row.textContent).toContain(capture ? '登录已失效' : 'Sign-in expired');
  const reLoginBox = reLogin.element().getBoundingClientRect();
  // Re-login is the row's one button, right before its •••.
  const moreBox = page.getByTestId('model-more-expired-model-account').element().getBoundingClientRect();
  expect(reLoginBox.right).toBeLessThanOrEqual(moreBox.left);
  expect(Math.abs(reLoginBox.y + reLoginBox.height / 2 - moreBox.y - moreBox.height / 2)).toBeLessThan(1);
  if (capture) await page.screenshot({ element: host, path: '__screenshots__/design5-models/expired-subscription-fixture.png' });
  await userEvent.click(reLogin);
  await until('the sign-in prompt opens', () => modalStore.activeModalId === 'agentSignInModal');
  expect(modalStore.activeModalId).toBe('agentSignInModal');
  if (provider === 'codex') {
    expect(modalStore.activeModalArgs).toMatchObject({ providerId: provider, connectionId: 'codex-reauth-attempt' });
    expect(control.created).toMatchObject({ providerId: provider, reauthenticateConnectionId: 'expired-model-account' });
    expect(control.connectionsByProvider[provider]?.map(connection => connection.id)).toEqual(['expired-model-account']);
  } else {
    expect(modalStore.activeModalArgs).toMatchObject({ providerId: provider, connectionId: 'expired-model-account' });
    expect(control.created).toBeNull();
  }
  expect(thrown).toEqual([]);
});

function ModelsFixture() {
  return <QueryClientProvider client={queryClient}><SessionLocalizationProvider><UiPortalContainerProvider value={layer}><CustomModelsGroup /></UiPortalContainerProvider></SessionLocalizationProvider></QueryClientProvider>;
}

function enableAuthorizationFixture() {
  control.signInFixture = true;
  control.codex = true;
  control.antigravity = true;
  control.connectionsByProvider.claude = [];
  control.connectionsByProvider.antigravity = [];
  control.connectionsByProvider.codex = [{ id: 'existing-codex', kind: 'account', name: 'Codex 1', current: true }];
}

/** The person picks an account's row: that is the sign-in, and only it asks the host for a link. */
async function signInWith(account: 'codex' | 'claude' | 'antigravity') {
  await userEvent.click(page.getByTestId(`subscription-plan-${account}`));
  await expect.element(page.getByTestId(`subscription-plan-${account}`)).not.toBeInTheDocument();
}

it('sets the sign-in source independently of CLI installation and other accounts', async () => {
  enableAuthorizationFixture();
  for (const id of ['claude', 'antigravity', 'codex']) {
    connectionsOf(id).push({ id: 'native', kind: id === 'antigravity' ? 'account' : 'native', name: '', current: id !== 'codex' });
  }
  root.render(<ModelsFixture />);
  for (const id of ['claude', 'antigravity', 'codex']) {
    const choice = page.getByTestId('sign-in-source-' + id);
    const line = () => host.querySelector('[data-subscription-model="' + id + ':native"]')?.textContent ?? '';
    await expect.element(choice).toBeEnabled();
    await choice.selectOptions('terminal');
    await expect.element(choice).toHaveValue('terminal');
    await until('the built-in row shows the terminal', () => line().includes('from terminal'));
    await choice.selectOptions('gugu');
    await expect.element(choice).toHaveValue('gugu');
    await until('the same row shows Gugu storage', () => line().includes('from Gugu storage'));
    expect(line()).not.toContain('from terminal');
    expect(line().includes('In use')).toBe(id !== 'codex');
  }
  expect(connectionsOf('codex').find(row => row.current)?.id).toBe('existing-codex');
  expect(control.starts).toEqual([]);
});

it('asks for no authorization until a row is picked, and Back returns to the rows', async () => {
  enableAuthorizationFixture();
  root.render(<ModelsFixture />);
  await userEvent.click(page.getByTestId('coding-plan-add'));
  await expect.element(page.getByRole('dialog', { name: 'Sign in', exact: true })).toBeVisible();
  await untilStable('the dialog settles without signing in', () => JSON.stringify([control.created, control.starts.length]));
  expect(control.created).toBeNull();
  expect(control.starts).toEqual([]);
  expect(page.getByTestId('subscription-authorization-url').query()).toBeNull();
  await signInWith('claude');
  await expect.element(page.getByTestId('subscription-authorization-url')).toHaveTextContent('https://claude.ai/oauth/authorize?fixture=review');
  expect(control.created).toMatchObject({ providerId: 'claude', kind: 'account' });
  expect(control.starts).toHaveLength(1);
  // Step two names the account where the rows were; Back ends this attempt and returns to the rows, asking for nothing.
  await expect.element(page.getByTestId('subscription-plan-account')).toHaveTextContent('Claude subscription');
  await userEvent.click(page.getByTestId('subscription-plan-back'));
  await expect.element(page.getByTestId('subscription-plan-claude')).toBeVisible();
  await until('the attempt ended', () => control.endedAttempts.includes('attempt-1'));
  expect(page.getByTestId('subscription-authorization-url').query()).toBeNull();
  expect(control.starts).toHaveLength(1);
});

// Design review (登录三家直选): the sign-in dialog's three rows over the Models page, and the 「+」 dialog offering the
// four Coding Plans beside the API providers. Light and dark captures go to design review.
it.each(['light', 'dark'] as const)('signs in by account rows and adds Coding Plans from 「+」 (%s)', async theme => {
  enableAuthorizationFixture();
  await setLocalePreference('zh-CN');
  await page.viewport(1280, 900);
  document.documentElement.dataset.theme = theme;
  host.style.cssText = 'width:1100px;min-height:100vh;padding:32px 24px;background:var(--sidebar)';
  try {
    root.render(<div className="gg-pane gg-settings-detail"><div className="gg-settings-page gg-model-page"><ModelsFixture /></div></div>);
    const section = () => host.querySelector('[data-testid="settings-coding-plans"]');
    await until('the account section renders', () => !!section());
    expect(section()!.textContent).toContain('登录你的 ChatGPT、Claude 或 Gemini 账号。');
    // A ChatGPT account row leads with OpenAI's mark, the same one as the sign-in row.
    await until('the ChatGPT account row renders', () => !!section()!.querySelector('[data-coding-provider="chatgpt-subscription"]'));
    // The fixture's Codex CLI is signed in with a ChatGPT subscription, so once its connections have loaded the button
    // adds another account (#4973); before that it reads 「登录账号」.
    await expect.element(page.getByTestId('coding-plan-add')).toHaveTextContent('添加其他账号');
    const heading = section()!.querySelector<HTMLElement>('[data-coding-provider="chatgpt-subscription"]')!;
    expect(heading.querySelector('.gg-account-mark [data-provider-id="openai"]')).not.toBeNull();
    await page.screenshot({ element: heading, path: `../../../../../../../test-results/login-three-chatgpt-heading-${theme}.png` });
    await userEvent.click(page.getByTestId('coding-plan-add'));
    await expect.element(page.getByRole('dialog', { name: '登录', exact: true })).toBeVisible();
    await expect.element(page.getByTestId('subscription-plan-antigravity')).toBeVisible();
    await new Promise(resolve => setTimeout(resolve, 400)); // the dialog's entry animation
    await page.screenshot({ path: `../../../../../../../test-results/login-three-rows-${theme}.png` });
    await userEvent.click(page.getByRole('button', { name: '取消', exact: true }));
    await expect.element(page.getByTestId('custom-model-dialog')).not.toBeInTheDocument();

    await userEvent.click(page.getByTestId('custom-model-add'));
    await userEvent.click(page.getByTestId('custom-model-provider'));
    for (const id of ['zhipu-coding', 'kimi-coding', 'ark-coding', 'zai-coding']) {
      await until(`${id} is offered`, () => !!document.querySelector(`[role="option"] [data-provider-id="${id}"]`));
    }
    // Google Gemini carries Gemini's mark like every other provider row.
    const gemini = document.querySelector<HTMLElement>('[role="option"] [data-provider-id="gemini"]')?.closest<HTMLElement>('[role="option"]');
    expect(gemini?.textContent).toContain('Google Gemini');
    document.querySelector('[role="option"] [data-provider-id="zhipu-coding"]')!.scrollIntoView({ block: 'center' });
    await new Promise(resolve => setTimeout(resolve, 400));
    await page.screenshot({ path: `../../../../../../../test-results/login-three-coding-plans-${theme}.png` });
  } finally {
    delete document.documentElement.dataset.theme;
  }
});

function finishFixtureAuthorization() {
  const last = control.starts.at(-1)!;
  control.drafts.get(last.connectionId)!.authenticated = true;
  control.authListeners.get(last.connectionId)!({ status: { kind: 'authenticated' }, login: null });
}

it('adds Claude in the same dialog, verifies the code and renames the saved account', async () => {
  enableAuthorizationFixture();
  await setLocalePreference('zh-CN');
  root.render(<StrictMode><ModelsFixture /></StrictMode>);
  await userEvent.click(page.getByTestId('coding-plan-add'));
  await signInWith('claude');
  const link = page.getByTestId('subscription-authorization-url');
  await expect.element(link).toHaveTextContent('https://claude.ai/oauth/authorize?fixture=review');
  // Sign-in stays in the same dialog.
  await until('one dialog is open', () => document.querySelectorAll('[role="dialog"]').length === 1);
  expect(control.starts).toHaveLength(1);
  expect(control.externalOpens).toEqual([]);
  expect(host.querySelector('[data-subscription-model^="claude:"]')).toBeNull();
  await userEvent.click(page.getByTestId('agent-sign-in-copy-link'));
  expect(control.clipboard).toEqual(['https://claude.ai/oauth/authorize?fixture=review']);
  await userEvent.click(page.getByTestId('agent-sign-in-open-page'));
  expect(control.externalOpens).toEqual(control.clipboard);
  const input = page.getByTestId('agent-sign-in-code-input');
  await userEvent.fill(input, 'fixture-code');
  // A code entered waits on the person's Continue: a still check, not a spinner.
  await expect.element(page.getByTestId('subscription-code-filled')).toBeVisible();
  await expect.element(page.getByTestId('subscription-plan-continue')).toBeEnabled();
  await userEvent.keyboard('{Enter}');
  expect(control.inputs).toEqual(['fixture-code\r']);
  finishFixtureAuthorization();
  await expect.element(page.getByTestId('custom-model-dialog')).not.toBeInTheDocument();
  await userEvent.click(page.getByTestId('model-more-attempt-1'));
  await userEvent.click(page.getByTestId('model-rename-attempt-1'));
  await userEvent.fill(page.getByRole('textbox', { name: '重命名' }), 'Claude 工作');
  await userEvent.keyboard('{Enter}');
  await expect.element(page.getByText('Claude 工作', { exact: true })).toBeVisible();
  await expect.element(page.getByTestId('model-sign-in-attempt-1')).not.toBeInTheDocument();
  expect(control.renamed).toEqual([{ providerId: 'claude', connectionId: 'attempt-1', name: 'Claude 工作' }]);
});

it('switches Codex from device to local browser and cancels each previous attempt before starting the next', async () => {
  enableAuthorizationFixture();
  root.render(<ModelsFixture />);
  await userEvent.click(page.getByTestId('coding-plan-add'));
  await signInWith('codex');
  await expect.element(page.getByTestId('agent-sign-in-user-code')).toHaveTextContent('TEST-1234');
  await expect.element(page.getByText('Waiting for confirmation')).toBeVisible();
  expect(control.endedAttempts).toEqual([]);
  await userEvent.click(page.getByTestId('subscription-copy-device-code'));
  expect(control.clipboard).toEqual(['TEST-1234']);
  expect(control.starts.at(-1)).toMatchObject({ providerId: 'codex', methodId: 'codex-login', connectionId: 'attempt-1', headless: true, manualBrowser: true });
  await userEvent.click(page.getByRole('radio', { name: 'Browser (local callback)' }));
  await expect.element(page.getByTestId('subscription-authorization-url')).toHaveTextContent('https://auth.openai.com/oauth/authorize?fixture=review');
  expect(control.endedAttempts).toEqual(['attempt-1']);
  expect(control.starts.at(-1)).toMatchObject({ providerId: 'codex', connectionId: 'attempt-2', manualBrowser: true });
  expect(control.starts.at(-1)?.headless).toBeUndefined();
  expect(control.externalOpens).toEqual([]);
  expect(page.getByTestId('agent-sign-in-user-code').query()).toBeNull();
  await expect.element(page.getByText('Waiting for browser callback')).toBeVisible();
  await expect.element(page.getByTestId('agent-sign-in-code-input')).not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: 'Did the page show a code? Enter it here.' })).not.toBeInTheDocument();
  finishFixtureAuthorization();
  await expect.element(page.getByTestId('custom-model-dialog')).not.toBeInTheDocument();
  await expect.element(page.getByText('Codex 2', { exact: true })).toBeVisible();
  expect(control.connectionsByProvider.codex.map(({ id }) => id)).toEqual(['existing-codex', 'attempt-2']);
});

it('cancels a draft after closing while the host is still creating it', async () => {
  enableAuthorizationFixture();
  const creation = Promise.withResolvers<void>();
  control.createHold = creation.promise;
  root.render(<ModelsFixture />);
  await userEvent.click(page.getByTestId('coding-plan-add'));
  await signInWith('claude');
  await until('the create request reaches the host', () => !!control.created);
  await userEvent.keyboard('{Escape}');
  await expect.element(page.getByTestId('custom-model-dialog')).not.toBeInTheDocument();
  creation.resolve();
  await until('the late draft was removed', () => control.removed.includes('attempt-1'));
  expect(control.starts).toEqual([]);
  expect(control.connectionsByProvider.claude).toEqual([]);
});

it('cancels and retries in place without listing an unfinished Antigravity connection', async () => {
  enableAuthorizationFixture();
  root.render(<ModelsFixture />);
  await userEvent.click(page.getByTestId('coding-plan-add'));
  await signInWith('antigravity');
  await expect.element(page.getByTestId('subscription-authorization-url')).toHaveTextContent('https://accounts.google.com/o/oauth2/v2/auth?fixture=review');
  await userEvent.click(page.getByRole('button', { name: 'Did the page show a code? Enter it here.' }));
  await expect.element(page.getByTestId('agent-sign-in-code-input')).toBeVisible();
  // Step two is titled for the account being signed in to.
  const dialog = page.getByRole('dialog', { name: 'Sign in to Antigravity' });
  await userEvent.click(dialog.getByRole('button', { name: 'Cancel', exact: true }));
  await expect.element(dialog.getByRole('alert')).toBeVisible();
  await expect.element(dialog.getByText('Unfinished sign-ins are not saved.')).toBeVisible();
  await until('the unfinished connection was removed', () => control.removed.includes('attempt-1'));
  expect(control.connectionsByProvider.antigravity).toEqual([]);
  await userEvent.click(dialog.getByRole('button', { name: 'Try again' }));
  await expect.element(page.getByTestId('subscription-authorization-url')).toBeVisible();
  expect(control.starts.at(-1)?.connectionId).toBe('attempt-2');
});

it('shows both saved Codex subscriptions while the native CLI plan is still loading', async () => {
  control.codex = true;
  control.connectionsByProvider.codex = [
    { id: 'native', kind: 'native', name: '', current: true },
    { id: 'codex-a', kind: 'account', name: 'Account A', current: false },
    { id: 'codex-b', kind: 'account', name: 'Account B', current: false },
  ];
  let release!: () => void;
  control.hold = new Promise<void>(resolve => { release = resolve; });
  try {
    root.render(<ModelsFixture />);
    await until('both saved Codex accounts appear', () =>
      host.querySelectorAll('[data-subscription-model^="codex:"]').length === 2);
    expect(host.querySelector('[data-subscription-model="codex:native"]')).toBeNull();
    expect(host.querySelector('[data-subscription-model="codex:codex-a"]')?.textContent).toContain('Account A');
    expect(host.querySelector('[data-subscription-model="codex:codex-b"]')?.textContent).toContain('Account B');
  } finally {
    release();
  }
});

it('manages Antigravity accounts with sign-in, switching and removal', async () => {
  control.antigravity = true;
  control.signedOut = true;
  control.expired = true;
  // The current account's sign-in expired; the other one is signed in, so its one next step is to use it.
  control.signedOutOnly = ['google-a'];
  control.connectionsByProvider.antigravity = [
    { id: 'google-a', kind: 'account', name: 'Google A', current: true },
    { id: 'google-b', kind: 'account', name: 'Google B', current: false },
  ];
  root.render(<ModelsFixture />);
  await until('both Google accounts are on the model page', () => host.querySelectorAll('[data-subscription-model^="antigravity:"]').length === 2);
  expect(host.querySelectorAll('[data-coding-provider="antigravity-subscription"]')).toHaveLength(2);
  expect(host.querySelector('[data-coding-provider="antigravity"]')).toBeNull();
  await userEvent.click(page.getByTestId('model-sign-in-google-a'));
  expect(modalStore.activeModalArgs).toMatchObject({ providerId: 'antigravity', connectionId: 'google-a', step: { methodId: 'google' } });
  modalStore.closeModal();
  await userEvent.click(page.getByTestId('model-switch-google-b'));
  await until('Google B becomes current', () => !!host.querySelector('[data-subscription-model="antigravity:google-b"] [data-testid="model-current-google-b"]'));
  await userEvent.click(page.getByTestId('model-more-google-a'));
  await userEvent.click(page.getByTestId('model-remove-google-a'));
  await until('Google A is removed', () => !host.querySelector('[data-subscription-model="antigravity:google-a"]'));
  expect(control.removed).toEqual(['google-a']);
  expect(thrown).toEqual([]);
});

it('shows the Antigravity group while its first plan read is pending', async () => {
  control.antigravity = true;
  let release!: () => void;
  control.hold = new Promise<void>(resolve => { release = resolve });
  root.render(<ModelsFixture />);
  await until('Antigravity is visible before the vendor plan resolves', () => !!host.querySelector('[data-coding-provider="antigravity-subscription"]'));
  await until('the signed-in Google account is visible without waiting for its tier', () => !!host.querySelector('[data-subscription-model="antigravity:native"]'));
  expect(host.querySelector('[data-subscription-model="antigravity:native"] [data-testid="model-current-native"]')?.textContent).toBeTruthy();
  release();
  control.hold = null;
  await until('the account row arrives', () => !!host.querySelector('[data-subscription-model="antigravity:native"]'));
});

it('shows Antigravity 5-hour and weekly bars from the group with the least left, and all groups on hover', async () => {
  await setLocalePreference('zh-CN');
  control.antigravity = true;
  control.connectionsByProvider.antigravity = [{ id: 'google-a', kind: 'account', name: 'a-very-long-google-account-name@example.test', current: true }];
  control.usageByConnection['google-a'] = [
    { group: 'Gemini Models', windowMinutes: 300, usedPercent: 0.3 },
    { group: 'Gemini Models', windowMinutes: 10_080, usedPercent: 0.1 },
    { group: 'Claude and GPT models', windowMinutes: 300, usedPercent: 40 },
    { group: 'Claude and GPT models', windowMinutes: 10_080, usedPercent: 0 },
  ];
  root.render(<div className="gg-pane gg-settings-detail"><div className="gg-settings-page gg-model-page"><ModelsFixture /></div></div>);
  await until('Antigravity has a 5-hour and a weekly meter', () => host.querySelectorAll('[data-subscription-model="antigravity:google-a"] [role="meter"]').length === 2);
  const row = host.querySelector<HTMLElement>('[data-subscription-model="antigravity:google-a"]')!;
  // Each bar comes from the group with the least left in that window (here two different groups); the row names none.
  expect(row.querySelector('[data-window-minutes="300"]')?.textContent).toContain('60%');
  expect(row.textContent).not.toContain('Models');
  expect(row.querySelector('[data-window-minutes="10080"]')?.textContent).toContain('99.9%');
  expect(row.querySelector('[data-testid="model-current-google-a"]')?.textContent).toBe('使用中');
  const name = row.querySelector<HTMLElement>('.gg-model-name')!;
  expect(name.getAttribute('title')).toBe('a-very-long-google-account-name@example.test');
  expect(getComputedStyle(name).textOverflow).toBe('ellipsis');
  // The details open from the usage, not from the whole row.
  await userEvent.hover(row.querySelector<HTMLElement>('[data-testid="model-quota-google-a"]')!);
  await until('all original Google quota windows appear in the tooltip', () => document.querySelectorAll('.gg-model-quota-popup [role="meter"]').length === 4);
  const popup = document.querySelector('.gg-model-quota-popup')!;
  expect(popup.textContent).toContain('me@example.test');
  expect(popup.textContent).toContain('Gemini Models');
  expect(popup.textContent).toContain('Claude and GPT models');
  expect(thrown).toEqual([]);
});

// Antigravity reports its plan (from the agy ACP handshake) and no usage: agy's only usage read, print mode, refuses
// accounts Google rules ineligible by region. Light and dark captures go to design review.
it.each(['light', 'dark'] as const)('shows the Antigravity plan in the row and no usage line when none is reported (%s)', async (theme) => {
  await setLocalePreference('zh-CN');
  await page.viewport(1280, 600);
  document.documentElement.dataset.theme = theme;
  control.antigravity = true;
  control.connectionsByProvider.antigravity = [{ id: 'google-a', kind: 'account', name: 'Antigravity 1', current: true }];
  control.usageAnswerByConnection = { 'google-a': { kind: 'unavailable', reason: 'not-reported', readAt: Date.now() } };
  host.style.cssText = 'width:1100px;background:var(--sidebar)';
  try {
    root.render(<>
      <p>组件测试夹具，非真实订阅账号</p>
      <div className="gg-pane gg-settings-detail"><div className="gg-settings-page gg-model-page"><ModelsFixture /></div></div>
    </>);
    const row = () => host.querySelector<HTMLElement>('[data-subscription-model="antigravity:google-a"]');
    // The description names the product the sign-in row names (Gemini) and the plan; the account keeps its own name.
    await until('the Antigravity row names its plan', () => row()?.querySelector('.gg-settings-row-description')?.textContent?.includes('Google AI Pro') === true);
    expect(row()!.querySelector('.gg-settings-row-description')!.textContent).toContain('Gemini');
    expect(row()!.textContent!.replace('Antigravity 1', '')).not.toContain('Antigravity');
    // A provider that reports no usage gets no usage line: there is nothing to act on.
    expect(row()!.querySelector('[data-testid="model-quota-unavailable"]')).toBeNull();
    expect(row()!.querySelector('[role="meter"]')).toBeNull();
    await page.screenshot({ element: row()!, path: `../../../../../../../test-results/antigravity-plan-row-${theme}.png` });
  } finally {
    delete document.documentElement.dataset.theme;
  }
});

// Reading and could-not-read each say so; a plan that reports no usage says nothing; one row has bars for comparison.
// Light and dark captures go to design review.
it.each(['light', 'dark'] as const)('says reading or could not read, and nothing for a plan without usage (%s)', async (theme) => {
  await setLocalePreference('zh-CN');
  await page.viewport(1280, 1000);
  document.documentElement.dataset.theme = theme;
  control.codex = true;
  control.connectionsByProvider.codex = [
    { id: 'quota-loading', kind: 'account', name: '读取中的号', current: false },
    { id: 'quota-bars', kind: 'account', name: '有额度的号', current: true },
  ];
  control.connectionsByProvider.claude = [
    { id: 'quota-failed', kind: 'account', name: '读不到的号', current: true },
    { id: 'quota-not-reported', kind: 'account', name: '没有额度接口的号', current: false },
  ];
  control.usageByConnection = { 'quota-bars': [{ windowMinutes: 300, usedPercent: 30 }, { windowMinutes: 10_080, usedPercent: 72 }] };
  control.usageAnswerByConnection = {
    'quota-loading': 'pending',
    'quota-failed': 'fail',
    'quota-not-reported': { kind: 'unavailable', reason: 'not-reported', readAt: Date.now() },
  };
  host.style.cssText = 'width:1100px;background:var(--sidebar)';
  try {
    root.render(<>
      <p>组件测试夹具，非真实订阅账号</p>
      <div className="gg-pane gg-settings-detail"><div className="gg-settings-page gg-model-page"><ModelsFixture /></div></div>
    </>);
    const row = (id: string) => host.querySelector<HTMLElement>(`[data-subscription-model$=":${id}"]`);
    await until('every row shows its quota state', () =>
      !!row('quota-bars')?.querySelector('[role="meter"]')
      && !!row('quota-loading')?.querySelector('[data-testid="model-quota-loading"]')
      && !!row('quota-failed')?.querySelector('[data-testid="model-quota-failed"]')
      && !!row('quota-not-reported'));
    // Reading: the usage page's skeleton, one per window, each as wide as the bar that replaces it.
    const bones = [...row('quota-loading')!.querySelectorAll<HTMLElement>('.gg-usage-skeleton')];
    const bars = [...row('quota-bars')!.querySelectorAll<HTMLElement>('.gg-model-quota-window')];
    expect(bones).toHaveLength(2);
    expect(bones.map(bone => Math.round(bone.getBoundingClientRect().width))).toEqual(bars.map(bar => Math.round(bar.getBoundingClientRect().width)));
    expect(row('quota-loading')!.querySelector('[role="meter"]')).toBeNull();
    // Could not read: said only after one more read, in a muted line, never the host's own words.
    const failed = row('quota-failed')!.querySelector<HTMLElement>('[data-testid="model-quota-failed"]')!;
    expect(control.usageReads['quota-failed']).toBe(2);
    expect(failed.textContent).toBe('读取失败');
    expect(failed.className).toBe('text-xs text-foreground-muted');
    expect(failed.getAttribute('role')).toBeNull();
    expect(row('quota-failed')!.textContent).not.toContain('Usage service offline');
    expect(row('quota-failed')!.textContent).not.toContain('0%');
    expect(row('quota-not-reported')!.querySelector('[data-testid="model-quota-unavailable"]')).toBeNull();
    await new Promise(resolve => setTimeout(resolve, 400)); // the skeleton fades in after 150 ms (@@@placeholder-reveal)
    await page.screenshot({ element: host, path: `../../../../../../../test-results/quota-row-states-${theme}.png` });
  } finally {
    delete document.documentElement.dataset.theme;
  }
});

// A read that fails once and then answers is retried silently: the row goes from the skeleton to bars, never through 「读取失败」.
// The host answering "could not read" (no windows, reason `error`) is that same failed read.
it.each(['fail-once', 'error-once'] as const)('retries a failed usage read once before saying it, and a read that then answers shows its bars (%s)', async (first) => {
  await setLocalePreference('zh-CN');
  control.codex = true;
  control.connectionsByProvider.codex = [{ id: 'quota-blink', kind: 'account', name: '闪断的号', current: true }];
  control.usageByConnection = { 'quota-blink': [{ windowMinutes: 300, usedPercent: 30 }, { windowMinutes: 10_080, usedPercent: 72 }] };
  control.usageAnswerByConnection = { 'quota-blink': first };
  const seen = new Set<string>();
  const observer = new MutationObserver(() => { if (host.querySelector('[data-testid="model-quota-failed"]')) seen.add('failed'); });
  observer.observe(host, { subtree: true, childList: true, characterData: true });
  try {
    root.render(<div className="gg-pane gg-settings-detail"><div className="gg-settings-page gg-model-page"><ModelsFixture /></div></div>);
    const row = () => host.querySelector<HTMLElement>('[data-subscription-model$=":quota-blink"]');
    await until('the bars after the second read', () => row()?.querySelectorAll('[role="meter"]').length === 2);
    expect(control.usageReads['quota-blink']).toBe(2);
    expect(seen.has('failed')).toBe(false);
  } finally {
    observer.disconnect();
  }
});

// Check both the narrower and wider Coding Plan cards.
it.each([[1100, 'zh-CN'], [640, 'zh-CN'], [640, 'en-US']] as const)('keeps each account on one uncovered, unscrolled row in a %ipx card (%s)', async (width, locale) => {
  await setLocalePreference(locale);
  await page.viewport(1280, 1000);
  document.documentElement.dataset.theme = 'light';
  control.codex = true;
  control.connectionsByProvider.codex = [
    { id: 'layout-codex-a', kind: 'account', name: 'fjj', current: false },
    { id: 'layout-codex-b', kind: 'account', name: 'Codex 2', current: true },
  ];
  control.connectionsByProvider.claude = [
    { id: 'layout-claude-a', kind: 'account', name: 'yyh', current: true },
    { id: 'native', kind: 'native', name: '现有 CLI 配置', current: false },
  ];
  control.usageByConnection = {
    'layout-codex-a': [{ windowMinutes: 300, usedPercent: 59 }, { windowMinutes: 10_080, usedPercent: 94 }],
    'layout-codex-b': [{ windowMinutes: 300, usedPercent: 8 }, { windowMinutes: 10_080, usedPercent: 12 }],
    'layout-claude-a': [{ windowMinutes: 300, usedPercent: 0 }, { windowMinutes: 10_080, usedPercent: 23 }],
    native: [{ windowMinutes: 10_080, usedPercent: 5 }],
  };
  host.style.cssText = `width:${width}px;background:var(--sidebar)`;
  try {
    root.render(<>
      <p>组件测试夹具，非真实订阅账号</p>
      <div className="gg-pane gg-settings-detail"><div className="gg-settings-page gg-model-page"><ModelsFixture /></div></div>
    </>);
    await until('all four account rows have their available quota readings', () => host.querySelectorAll('[data-subscription-model] [role="meter"]').length === 7);
    const rows = [...host.querySelectorAll<HTMLElement>('[data-subscription-model]')];
    expect(rows).toHaveLength(4);
    const centre = (element: Element) => { const box = element.getBoundingClientRect(); return box.y + box.height / 2; };
    for (const row of rows) {
      expect(row.scrollWidth).toBeLessThanOrEqual(Math.ceil(row.clientWidth));
      // The maker's mark leads the row; the product is in the description, not a heading above it.
      expect(row.querySelector('.gg-settings-row-leading .gg-account-mark')).not.toBeNull();
      // A name too long for the row ends with an ellipsis; the whole name shows on hover.
      const name = row.querySelector<HTMLElement>('.gg-model-name')!;
      expect(name.getAttribute('title')).toBe(name.textContent);
      expect(getComputedStyle(name).textOverflow).toBe('ellipsis');
      // The row's end reads usage, then the one next step, then •••, without overlap. A narrow card may stack the usage
      // windows; a wide one keeps everything on one line.
      const end = row.querySelector<HTMLElement>('.gg-model-row-actions')!;
      const windows = [...end.querySelectorAll<HTMLElement>('.gg-model-quota-window')];
      const actions = [...end.querySelectorAll<HTMLElement>('[data-testid^="model-switch-"], [data-testid^="model-more-"]')];
      const parts = [...windows, ...actions];
      const apart = (a: DOMRect, b: DOMRect) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
      for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
        expect(apart(parts[i].getBoundingClientRect(), parts[j].getBoundingClientRect())).toBe(true);
      }
      for (let i = 1; i < actions.length; i++) expect(actions[i - 1].getBoundingClientRect().right).toBeLessThanOrEqual(actions[i].getBoundingClientRect().left);
      for (const window of windows) expect(window.getBoundingClientRect().right).toBeLessThanOrEqual(actions[0]!.getBoundingClientRect().left);
      if (width === 1100) for (const part of parts) expect(Math.abs(centre(part) - centre(parts.at(-1)!))).toBeLessThan(1);
      // Each window's label, bar and value sit side by side in any language.
      for (const window of row.querySelectorAll('.gg-model-quota-window')) {
        const [label, track, value] = [...window.children].map(part => part.getBoundingClientRect());
        expect(label.right).toBeLessThanOrEqual(track.left);
        expect(track.right).toBeLessThanOrEqual(value.left);
      }
      // A signed-in terminal login keeps its re-login in •••, not at the row's end.
      expect(end.querySelector('[data-testid^="model-sign-in-"]')).toBeNull();
    }
    expect(rows.find(row => row.dataset.subscriptionModel === 'claude:native')!.textContent).toContain(locale === 'zh-CN' ? '来自终端' : 'from terminal');
    expect(host.querySelector('[data-testid="model-current-layout-codex-b"]')?.textContent).toBe(locale === 'zh-CN' ? '使用中' : 'In use');
    expect(host.querySelector('[data-testid="model-switch-layout-codex-a"]')?.textContent).toBe(locale === 'zh-CN' ? '用这个' : 'Use this');
    expect(host.querySelector('[data-testid="model-remove-native"]')).toBeNull();
    await page.screenshot({ element: host, path: `../../../../../../../test-results/coding-plan-rows-${locale}-${width}.png` });
  } finally {
    delete document.documentElement.dataset.theme;
  }
});

it.each(['claude', 'codex'])('Models keeps exactly one current $provider subscription and switches through the existing action', async provider => {
  await setLocalePreference('zh-CN');
  control.codex = true;
  control.connectionsByProvider[provider] = [
    { id: 'first-plan', kind: 'account', name: 'First plan', current: true },
    { id: 'second-plan', kind: 'account', name: 'Second plan', current: false },
  ];
  root.render(<ModelsFixture />);
  await until('the provider has one current account and one switch action', () => !!host.querySelector('[data-testid="model-switch-second-plan"]'));
  expect(host.querySelector('[data-testid="model-current-first-plan"]')?.textContent).toBe('使用中');
  await userEvent.click(page.getByTestId('model-switch-second-plan'));
  await until('the original select operation commits the other account', () => control.selected === 'second-plan');
  await until('the switched account becomes the only current account', () => !!host.querySelector('[data-testid="model-current-second-plan"]'));
  expect(host.querySelector('[data-testid="model-current-first-plan"]')).toBeNull();
});
it('Models offers Close and switch above the provider rows when working sessions refuse a switch', async () => {
  control.codex = true;
  control.connectionsByProvider.codex = [
    { id: 'first-plan', kind: 'account', name: 'First plan', current: true },
    { id: 'second-plan', kind: 'account', name: 'Second plan', current: false },
  ];
  control.rejectSelect = true;
  control.selectBusy = { providerId: 'codex', count: 2 };
  root.render(<ModelsFixture />);
  await until('the second model account can be selected', () => !!host.querySelector('[data-testid="model-switch-second-plan"]'));
  await userEvent.click(page.getByTestId('model-switch-second-plan'));
  await until('the existing close and switch action is shown', () => !!host.querySelector('[data-testid="subscription-close-and-switch"]'));
  expect(host.querySelector('[data-testid="model-current-first-plan"]')).not.toBeNull();
  await userEvent.click(page.getByTestId('subscription-close-and-switch'));
  await until('the original account switch retries with busy sessions explicitly stopped', () => control.stopBusySessions.length === 2);
  expect(control.stopBusySessions).toEqual([false, true]);
});
it('Models shows no switch or current label for a provider with one subscription', async () => {
  control.connectionsByProvider.claude = [{ id: 'only-plan', kind: 'account', name: 'Only plan', current: true }];
  root.render(<ModelsFixture />);
  await until('the single subscription row is read', () => !!host.querySelector('[data-subscription-model="claude:only-plan"]'));
  expect(host.querySelector('[data-testid="model-current-only-plan"]')).toBeNull();
  expect(host.querySelector('[data-testid="model-switch-only-plan"]')).toBeNull();
});


it.each(['claude', 'codex'].flatMap(provider => [{ provider, expired: true }, { provider, expired: false }]))('native $provider keeps a visible state and leads to adding an account with expired=$expired', async ({ provider, expired }) => {
  control.codex = true;
  control.signedOut = expired;
  control.expired = expired;
  control.nativeCredentialKind = 'subscription';
  control.connectionsByProvider[provider] = [{ id: 'native', kind: 'native', name: '', current: true }];
  root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider><UiPortalContainerProvider value={layer}><CustomModelsGroup /></UiPortalContainerProvider></SessionLocalizationProvider></QueryClientProvider>);

  const row = () => host.querySelector(`[data-subscription-model="${provider}:native"]`);
  await until('the native row displays its actual state', () => row()?.textContent?.includes(expired ? 'Sign-in expired' : 'from terminal') === true);
  // Signed in through the CLI, the group's sign-in adds another account; signed out, it is still the first sign-in.
  await until('the add button reads the CLI login', () => host.querySelector('[data-testid="coding-plan-add"]')?.textContent === (expired ? 'Sign in' : 'Add another account'));
  // The CLI's own login is signed in from its terminal (the host refuses it): no re-login, and a terminal login has no Remove.
  await userEvent.click(row()!.querySelector<HTMLElement>('[data-testid="model-more-native"]')!);
  await until('the row menu is open', () => !!document.querySelector('[role="menu"]'));
  expect(document.querySelector('[role="menu"] [data-testid="model-sign-in-native"]')).toBeNull();
  expect(document.querySelector('[data-testid="model-remove-native"]')).toBeNull();
  await userEvent.keyboard('{Escape}');
  const signIn = row()!.querySelector<HTMLElement>('[data-testid="model-sign-in-native"]');
  if (!expired) {
    expect(signIn).toBeNull();
  } else {
    // Expired: the row's one button adds an account (the same sign-in the group's button starts).
    expect(signIn?.textContent).toBe('Sign in');
    await userEvent.click(signIn!);
    await until('the add-account form opens', () => !!document.querySelector('[role="dialog"]'));
    expect(modalStore.activeModalId).not.toBe('agentSignInModal');
  }
  expect(control.removed).toEqual([]);
  expect(control.selected).toBe('');
  expect(thrown).toEqual([]);
});

it('shows a localized connection-read failure and retries the same real reading', async () => {
  setLocalePreference('zh-CN');
  control.connectionsError = true;
  root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider><UiPortalContainerProvider value={layer}><CustomModelsGroup /></UiPortalContainerProvider></SessionLocalizationProvider></QueryClientProvider>);
  const card = () => host.querySelector('[data-testid="settings-coding-plans"]');
  await until('the model list reports the failed read', () => card()?.textContent?.includes('暂时无法读取 Claude Code 的连接。') === true);
  expect(card()?.textContent).not.toContain('Connections offline');
  control.connectionsError = false;
  const retry = [...card()!.querySelectorAll('button')].find(button => button.textContent === '重试')!;
  await userEvent.click(retry);
  await until('retry reads the existing connection', () => !!card()?.querySelector('[data-subscription-model="claude:native"]'));
  expect(thrown).toEqual([]);
});

it('gives each subscription one row that leads with its maker and names its product and source', async () => {
  control.codex = true;
  root.render(<ModelsFixture />);
  await until('both providers are read', () => host.querySelectorAll('[data-coding-provider]').length === 2);
  expect([...host.querySelectorAll('[data-coding-provider]')].map(row => row.getAttribute('data-coding-provider')))
    .toEqual(['chatgpt-subscription', 'claude-subscription']);
  expect(host.querySelectorAll('[data-subscription-model] .gg-settings-row-leading .gg-account-mark')).toHaveLength(2);
  // The line under a name starts with the product.
  expect([...host.querySelectorAll('[data-subscription-model] .gg-settings-row-description')].map(line => line.textContent))
    .toEqual([expect.stringMatching(/^ChatGPT/), expect.stringMatching(/^Claude/)]);
  expect(host.querySelectorAll('[data-testid="coding-plan-add"]')).toHaveLength(1);
});
it('renames a saved subscription with Enter and cancels a later edit with Escape', async () => {
  await setLocalePreference('zh-CN');
  control.connectionsByProvider.claude = [{ id: 'saved-name', kind: 'account', name: 'Before', current: true }];
  root.render(<ModelsFixture />);
  await until('the saved subscription has its editable name', () => !!host.querySelector('[data-subscription-model="claude:saved-name"] .gg-model-name'));
  await userEvent.click(page.getByTestId('model-more-saved-name'));
  await userEvent.click(page.getByTestId('model-rename-saved-name'));
  await userEvent.fill(page.getByRole('textbox', { name: '重命名', exact: true }), 'After');
  await userEvent.keyboard('{Enter}');
  await until('the existing device mutation is reflected by the list', () => host.querySelector('[data-subscription-model="claude:saved-name"] .gg-model-name')?.textContent === 'After');
  expect(control.renamed).toEqual([{ providerId: 'claude', connectionId: 'saved-name', name: 'After' }]);
  expect(control.selected).toBe('');
  await userEvent.click(page.getByTestId('model-more-saved-name'));
  await userEvent.click(page.getByTestId('model-rename-saved-name'));
  await userEvent.fill(page.getByRole('textbox', { name: '重命名', exact: true }), 'Discarded');
  await userEvent.keyboard('{Escape}');
  expect(host.querySelector('[data-subscription-model="claude:saved-name"] .gg-model-name')?.textContent).toBe('After');
  expect(control.renamed).toHaveLength(1);
});
it('refreshes usage for every saved subscription without selecting an account', async () => {
  control.connectionsByProvider.claude = [
    { id: 'first-refresh', kind: 'account', name: 'First', current: true },
    { id: 'second-refresh', kind: 'account', name: 'Second', current: false },
  ];
  root.render(<ModelsFixture />);
  await until('the group is ready', () => !!host.querySelector('[data-subscription-model="claude:second-refresh"]'));
  await userEvent.click(page.getByTestId('coding-plan-refresh'));
  await until('both explicitly bound quota readings finish', () => control.forcedUsage.length === 2);
  expect(control.forcedUsage.sort()).toEqual(['first-refresh', 'second-refresh']);
  expect(control.selected).toBe('');
});
it.each([
  ['environment'], ['config-file'], [undefined],
] as const)('keeps the active native connection without a redundant origin label: %s', async (origin) => {
  await setLocalePreference('zh-CN');
  control.origin = origin;
  root.render(<ModelsFixture />);
  await until('the native configuration is listed', () => !!host.querySelector('[data-subscription-model="claude:native"]'));
  const row = host.querySelector('[data-subscription-model="claude:native"]')!;
  // The terminal login says where it comes from once, in its line; the credential's origin is not repeated.
  expect(row.textContent).toContain('来自终端');
  expect(row.textContent).toContain('使用中');
  expect(row.textContent).not.toContain('环境变量');
  expect(row.textContent).not.toContain('配置文件');
});


it.each(['api-key', 'custom-endpoint'] as const)('omits native %s connections from Coding Plan', async payer => {
  control.nativePayer = payer;
  control.connectionsByProvider.claude = [
    { id: 'native', kind: 'native', name: 'CLI relay', current: true },
    { id: 'actual-plan', kind: 'account', name: 'Actual plan', current: false },
  ];
  root.render(<ModelsFixture />);
  await until('the saved plan is shown', () => !!host.querySelector('[data-subscription-model="claude:actual-plan"]'));
  expect(host.querySelector('[data-subscription-model="claude:native"]')).toBeNull();
});


it.each([
  { credentialKind: 'subscription', payer: 'custom-endpoint', current: false },
  { credentialKind: 'subscription', payer: 'api-key', current: false },
  { credentialKind: 'subscription', payer: undefined, current: true },
  { credentialKind: 'api-key', payer: 'api-key', current: false },
] as const)('Coding Plan separates the native Codex $credentialKind login from $payer billing', async ({ credentialKind, payer, current }) => {
  await setLocalePreference('zh-CN');
  control.codex = true;
  control.nativeCredentialKind = credentialKind;
  control.nativePayer = payer;
  control.connectionsByProvider.codex = [{ id: 'native', kind: 'native', name: '', current: true }];
  control.connectionsByProvider.claude = [{ id: 'claude-control', kind: 'account', name: 'Control plan', current: true }];
  root.render(<ModelsFixture />);
  const card = () => host.querySelector('[data-testid="settings-coding-plans"]');
  await until('the Coding Plan group is ready', () => !!card()?.querySelector('[data-subscription-model="claude:claude-control"]'));
  await connectionDetails.refresh(null, 'codex', 'native');
  expect(connectionDetails.peekValue(null, 'codex', 'native')).toMatchObject({
    status: { kind: 'authenticated', credentialKind }, plan: { payer: payer ?? 'subscription' },
  });
  const row = () => card()?.querySelector('[data-subscription-model="codex:native"]');
  await untilStable('the account rows settle', () => row()?.textContent ?? null);
  if (credentialKind === 'api-key') {
    expect(row()).toBeNull();
    return;
  }
  expect(row()).not.toBeNull();
  expect(row()?.textContent).toContain('ChatGPT · 来自终端');
  if (payer) expect(row()?.textContent).toContain('me@example.test');
  expect(row()?.querySelector('[data-testid="model-current-native"]')?.textContent ?? null).toBe(current ? '使用中' : null);
  expect(row()?.querySelector('[data-testid="model-switch-native"]')).toBeNull();
});

it('shows the detected subscription of another installed harness in Coding Plan', async () => {
  control.detectedPlan = true;
  root.render(<ModelsFixture />);
  await until('Copilot plan is shown', () => host.querySelector('[data-coding-provider="copilot"]')?.textContent?.includes('Copilot Pro') === true);
});

it('reads the detected plans of other harnesses only after the account rows have their reading', async () => {
  control.detectedPlan = true;
  let release!: () => void;
  control.hold = new Promise<void>(resolve => { release = resolve });
  root.render(<ModelsFixture />);
  await until('the Coding Plan group is drawn', () => !!host.querySelector('[data-testid="settings-coding-plans"]'));
  await new Promise(resolve => setTimeout(resolve, 300));
  // Sign-in probes run one at a time: a hidden row asking first would hold the account rows' placeholders.
  expect(host.querySelector('[data-coding-provider="copilot"]')).toBeNull();
  release();
  control.hold = null;
  await until('Copilot plan is shown', () => host.querySelector('[data-coding-provider="copilot"]')?.textContent?.includes('Copilot Pro') === true);
});
