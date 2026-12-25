// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ComponentProps, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HarnessConnection } from '@gugu/session-core/workspace-server/agent-config';
import type { AgentPayload } from '@shared/core/agents/agent-payload';
import { SubscriptionConnections } from './SubscriptionConnections';

const host = vi.hoisted(() => ({
  listed: [] as HarnessConnection[],
  quota: [] as { windowMinutes: number; usedPercent: number; resetsAt?: number }[],
  payer: 'subscription',
  credential: 'subscription',
  addAccount: false,
  vendorKey: false,
  signIn: vi.fn(),
  createConnection: vi.fn(),
  selectConnection: vi.fn(),
  refresh: vi.fn(),
  refreshModels: vi.fn(),
}));

vi.mock('./listed-connections', () => ({
  useListedConnections: () => ({
    listed: host.listed,
    connections: { state: 'value', value: host.listed },
    native: { state: 'value', value: {
      plan: { payer: host.payer }, status: { kind: 'authenticated', credentialKind: host.credential },
    } },
    form: { accounts: host.addAccount, vendorKey: host.vendorKey },
    cliSignIn: false,
  }),
  useConnectionDetails: (_machine: string | null, _provider: string, id: string | undefined) => id === 'expired'
    ? { state: 'value', value: { status: { kind: 'unauthenticated', reason: 'expired' } } }
    : { state: 'value', value: { status: { kind: 'authenticated', credentialKind: 'subscription' } } },
  nativeConfigured: () => true,
}));
vi.mock('./subscription-queries', async original => ({
  ...await original<typeof import('./subscription-queries')>(),
  useSubscriptionUsage: () => ({ state: 'value', value: { kind: 'windows', windows: host.quota } }),
}));
vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ translate: (key: string) => key }),
}));
vi.mock('@renderer/lib/modal/modal-surface', () => ({ useSurfaceModal: () => host.signIn }));
vi.mock('@renderer/features/library/library-host', () => ({ useLibraryHost: () => ({}) }));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({
  remoteHostsStore: { device: (id: string) => (id === 'studio-device' ? { label: 'Studio Mac' } : undefined) },
}));
vi.mock('../agents-page/agent-account', () => ({
  resolveSignInMethod: () => host.addAccount ? { kind: 'cli-login', id: 'vendor-login', headlessArgs: [] } : null,
}));
vi.mock('../agents-page/use-agent-sign-in', () => ({ useAgentSignIn: () => ({ openSignIn: vi.fn() }) }));
vi.mock('@renderer/lib/stores/use-harness-model-catalog', () => ({ forceRefreshHarnessModelCatalog: host.refreshModels }));
vi.mock('@renderer/lib/stores/agent-replicas', () => ({ harnessModelCredential: { refresh: host.refresh } }));
vi.mock('@renderer/lib/agent-config/runtime-client', () => ({
  getAgentConfigRuntimeClient: async () => ({
    createConnection: host.createConnection,
    selectConnection: host.selectConnection,
  }),
}));
vi.mock('@/components/settings/SubscriptionModelRows', () => ({
  SubscriptionModelRows: ({ connections }: { connections?: HarnessConnection[] }) => (
    <output data-testid="coding-plan">{connections?.map(row => row.id).join(',')}</output>
  ),
  SubscriptionAccountField: () => null,
}));
vi.mock('@renderer/lib/ui/dialog', () => ({
  Dialog: ({ children, open }: { children?: ReactNode; open: boolean }) => open ? children : null,
  DialogContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogContentArea: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogFooter: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
}));
vi.mock('@renderer/lib/ui/select', () => ({
  SelectItem: ({ value: _value, children, ...props }: ComponentProps<'button'>) => <button type="button" {...props}>{children}</button>,
}));
vi.mock('@renderer/lib/ui/dropdown-menu', () => {
  const Group = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    DropdownMenu: Group, DropdownMenuTrigger: Group, DropdownMenuContent: Group, DropdownMenuRadioGroup: Group,
    DropdownMenuSeparator: Group, DropdownMenuSub: Group,
    DropdownMenuSubTrigger: Group, DropdownMenuSubContent: Group,
    DropdownMenuRadioItem: ({ value: _value, closeOnClick: _closeOnClick, ...props }: ComponentProps<'button'> & { closeOnClick?: boolean }) => (
      <button type="button" {...props} />
    ),
    DropdownMenuItem: ({ children, onClick, disabled }: ComponentProps<'button'>) => (
      <button type="button" onClick={onClick} disabled={disabled}>{children}</button>
    ),
  };
});

const agent = { id: 'codex', name: 'Codex', capabilities: {} } as AgentPayload;
const native = { id: 'native', kind: 'native', name: '', current: true } satisfies HarnessConnection;
const expired = { id: 'expired', kind: 'account', name: 'Saved', current: false } satisfies HarnessConnection;

let node: HTMLDivElement;
let root: Root;
let query: QueryClient;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host.listed = [native, expired];
  host.quota = [];
  host.payer = 'subscription';
  host.credential = 'subscription';
  host.addAccount = false;
  host.vendorKey = false;
  node = document.body.appendChild(document.createElement('div'));
  root = createRoot(node);
  query = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
});
afterEach(() => {
  act(() => root.unmount());
  query.clear();
  node.remove();
  vi.unstubAllGlobals();
});

function render(props: Partial<ComponentProps<typeof SubscriptionConnections>>) {
  return act(async () => root.render(
    <QueryClientProvider client={query}><SubscriptionConnections agent={agent} machine={null} {...props} /></QueryClientProvider>
  ));
}

it('lists the native connection for a coding plan and removes it when the payer is an API key', async () => {
  await render({ modelRows: true });
  const rows = () => node.querySelector('[data-testid="coding-plan"]')?.textContent;
  expect(rows()).toBe('native,expired');
  host.payer = 'api-key';
  host.credential = 'api-key';
  await render({ modelRows: true });
  expect(rows()).toBe('expired');
});

it('opens a requested sign-in with the selected connection exactly once', async () => {
  host.addAccount = true;
  host.listed = [{ ...native, current: false }, { ...expired, current: true }];
  host.createConnection.mockResolvedValue({ success: true, data: { ...expired, id: 'sign-in-attempt' } });
  const signInRequested = {};
  const onOpenChange = vi.fn();
  await render({ signInRequested, onOpenChange });
  await render({ signInRequested, onOpenChange });
  await vi.waitFor(() => expect(host.signIn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    providerId: agent.id, connectionId: 'sign-in-attempt', step: { methodId: 'vendor-login' },
  })));
  expect(host.createConnection).toHaveBeenCalledExactlyOnceWith({ providerId: agent.id, kind: 'account', reauthenticateConnectionId: expired.id });
});

it('names the machine a remote sign-in runs on when the library is looking at this machine', async () => {
  host.addAccount = true;
  host.listed = [{ ...native, current: false }, { ...expired, current: true }];
  host.createConnection.mockResolvedValue({ success: true, data: { ...expired, id: 'sign-in-attempt' } });
  await render({ machine: 'studio-device', signInRequested: {} });
  await vi.waitFor(() => expect(host.signIn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    remote: { deviceId: 'studio-device', deviceLabel: 'Studio Mac', headless: true, command: agent.id },
  })));
});

it('turns a requested sign-in on the CLI login into adding an account: the host signs in only Gugu accounts', async () => {
  host.addAccount = true;
  const signInRequested = {};
  await render({ signInRequested });
  await render({ signInRequested });
  expect(host.signIn).not.toHaveBeenCalled();
  expect(node.querySelector('h2')?.textContent).toBe('subscriptions.connections.addTitle');
});

it('keeps an expired saved account unselectable and available for re-login', async () => {
  host.addAccount = true;
  const attempt = { id: 'sign-in-attempt', kind: 'account', name: 'Saved', current: false } satisfies HarnessConnection;
  host.createConnection.mockResolvedValue({ success: true, data: attempt });
  await render({ open: true });
  const option = node.querySelector('[data-testid="connection-expired"]')!;
  expect(option.querySelector<HTMLButtonElement>('[data-testid="connection-use-expired"]')?.disabled).toBe(true);
  expect(option.textContent).toContain('subscriptions.connections.expired');
  const signIn = [...option.querySelectorAll('button')].find(button => button.textContent === 'subscriptions.connections.signInAgain')!;
  await act(async () => {
    signIn.click();
    await vi.waitFor(() => expect(host.signIn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ connectionId: attempt.id })));
  });
  expect(host.createConnection).toHaveBeenCalledExactlyOnceWith({
    providerId: agent.id, kind: 'account', reauthenticateConnectionId: expired.id,
  });
});

it('explains a busy re-login in the menu without offering to stop or switch sessions', async () => {
  host.addAccount = true;
  host.createConnection.mockResolvedValue({ success: false, error: {
    type: 'invalid-state', message: 'still using this connection', sessionsBusy: { providerId: 'codex', count: 1 },
  } });
  await render({ open: true });
  const row = node.querySelector('[data-testid="connection-expired"]')!;
  const signIn = [...row.querySelectorAll('button')].find(button => button.textContent === 'subscriptions.connections.signInAgain')!;
  await act(async () => { signIn.click(); });
  await vi.waitFor(() => expect(node.textContent).toContain('subscriptions.connections.reauthenticationBusy'));
  expect(node.textContent).not.toContain('subscriptions.connections.closeAndSwitch');
  expect(host.signIn).not.toHaveBeenCalled();
});

it('opens the form directly from a request for an empty provider with a supported connection method', async () => {
  host.listed = [];
  host.vendorKey = true;
  const onOpenChange = vi.fn();
  await render({ open: true, onOpenChange });
  expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false, undefined);
  expect(node.querySelector('form input[name="apiKey"]')).not.toBeNull();
});

it('creates a vendor-key connection and adopts it when no connection is current', async () => {
  host.listed = [{ ...expired, current: false }];
  host.vendorKey = true;
  const created = { id: 'new-key', name: 'Personal', kind: 'account', current: false } satisfies HarnessConnection;
  host.createConnection.mockResolvedValue({ success: true, data: created });
  host.selectConnection.mockResolvedValue({ success: true, data: created });
  await render({ open: true });
  await act(async () => [...node.querySelectorAll('button')].find(button => button.textContent?.includes('subscriptions.connections.add'))!.click());
  const form = node.querySelector('form')!;
  form.querySelector<HTMLInputElement>('input[name="name"]')!.value = ' Personal ';
  form.querySelector<HTMLInputElement>('input[name="apiKey"]')!.value = ' example-fixture-key ';
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(host.selectConnection).toHaveBeenCalledWith({ providerId: agent.id, connectionId: created.id }));
  });
  expect(host.createConnection).toHaveBeenCalledExactlyOnceWith({
    providerId: agent.id, kind: 'account', name: 'Personal', apiKey: 'example-fixture-key',
  });
  expect(host.refreshModels).toHaveBeenCalledWith(agent.id, 'acp', null);
});

it('drops an expired percentage and clears the warning in the connection menu', async () => {
  vi.useFakeTimers();
  try {
    host.quota = [
      { windowMinutes: 300, usedPercent: 99, resetsAt: Date.now() + 1000 },
      { windowMinutes: 10080, usedPercent: 40 },
    ];
    await render({ open: true });
    const quota = () => node.querySelector('[data-testid="connection-quota-native"]');
    expect(quota()?.textContent).toContain('1%');
    expect(quota()?.getAttribute('data-warning')).toBe('true');
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(quota()?.textContent).not.toContain('1%');
    expect(quota()?.textContent).toContain('60%');
    expect(quota()?.hasAttribute('data-warning')).toBe(false);
  } finally { vi.useRealTimers(); }
});
