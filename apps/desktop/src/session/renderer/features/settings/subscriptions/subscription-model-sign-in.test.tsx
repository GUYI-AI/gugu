import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentPayload } from '@shared/core/agents/agent-payload';
import { SubscriptionModelRows } from '@/components/settings/SubscriptionModelRows';

const fixture = vi.hoisted(() => ({
  expired: false,
  credentialKind: 'oauth',
  plan: undefined as string | undefined,
  hasQuota: false,
  buttons: [] as Array<Record<string, unknown>>,
}));
vi.mock('./listed-connections', () => ({ useConnectionDetails: () => ({ state: 'value', value: {
  status: { kind: 'authenticated', account: 'fixture-account', credentialKind: fixture.credentialKind }, plan: { payer: 'subscription', plan: fixture.plan },
} }) }));
vi.mock('@renderer/lib/stores/use-agent-auth-status', () => ({ useAgentAuthStatus: () => ({ auth: fixture.expired
  ? { status: { kind: 'unauthenticated', reason: 'expired' } } : { status: { kind: 'authenticated' } } }) }));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
vi.mock('./subscription-queries', () => ({ errorText: String }));
vi.mock('@/lib/icons', () => ({ Trash2: () => <svg /> }));
vi.mock('@renderer/lib/components/app-icon', () => ({ AppIcon: () => <span /> }));
vi.mock('@/components/settings/InlineConnectionName', () => ({ InlineConnectionName: ({ name }: { name: string }) => <span>{name}</span> }));
vi.mock('@/components/settings/SettingsPrimitives', () => ({ SettingsNote: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
  SettingsRow: ({ title, description, control, ...props }: { title?: ReactNode; description?: ReactNode; control?: ReactNode }) => <div {...props}>{title}{description}{control}</div> }));
vi.mock('@/components/settings/SubscriptionModelQuota', () => ({
  SubscriptionModelQuota: ({ children, enabled }: { children: (quota: ReactNode, brand: string) => ReactNode; enabled: boolean }) =>
    <>{children(fixture.hasQuota && enabled ? <span data-inline-quota /> : null, 'ChatGPT')}</>,
}));
// The ••• menu's actions render as plain buttons marked `menu`, so a test can tell the row's end from the menu.
vi.mock('@/components/settings/RowMoreMenu', () => ({ RowMoreMenu: ({ actions }: { actions: Array<{ label: string; onSelect: () => void; testId?: string }> }) => <>{actions.map(action => {
  fixture.buttons.push({ 'data-testid': action.testId, onClick: action.onSelect, menu: true });
  return <button key={action.label} data-testid={action.testId} data-menu-item>{action.label}</button>;
})}</> }));
vi.mock('@renderer/lib/ui/button', () => ({ Button: (props: Record<string, unknown>) => {
  fixture.buttons.push(props);
  return <button {...Object.fromEntries(Object.entries(props).filter(([key]) => key !== 'size' && key !== 'variant'))} />;
} }));
afterEach(() => {
  fixture.expired = false;
  fixture.credentialKind = 'oauth';
  fixture.plan = undefined;
  fixture.hasQuota = false;
  fixture.buttons.length = 0;
});
const agent = { id: 'codex', name: 'Codex' } as AgentPayload;
function render(kind: 'native' | 'account') {
  const onSignIn = vi.fn();
  const html = renderToStaticMarkup(<SubscriptionModelRows agent={agent} machine={null} busy={false}
    connections={[{ id: kind === 'native' ? 'native' : 'saved', kind, name: '', current: true, terminal: kind === 'native' ? true : undefined }]}
    onSignIn={onSignIn} onRemove={vi.fn()} removable={() => true} onSelect={vi.fn()} onRename={vi.fn()} onRetry={vi.fn()} />);
  return { html, onSignIn };
}

it('leaves an authenticated saved account in its normal state', () => {
  const { html } = render('account');
  expect(html).not.toContain('subscriptions.connections.signInAgain');
  expect(html).not.toContain('subscriptions.connections.from');
});

function renderBuiltIn(id: string, terminal?: boolean) {
  return renderToStaticMarkup(<SubscriptionModelRows agent={{ ...agent, id }} machine={null} busy={false}
    connections={[{ id: 'native', kind: id === 'antigravity' ? 'account' : 'native', name: 'My account', current: true, terminal }]}
    onSignIn={vi.fn()} onRemove={vi.fn()} removable={() => false} onSelect={vi.fn()} onRename={vi.fn()} onRetry={vi.fn()} />);
}

it.each(['codex', 'claude', 'antigravity'])('keeps the current %s account visible without guessing an unknown sign-in source', id => {
  const html = renderBuiltIn(id);
  expect(html).toContain('subscriptions.connections.current');
  expect(html).toContain('fixture-account');
  expect(html).not.toContain('subscriptions.connections.fromTerminal');
  expect(html).not.toContain('subscriptions.connections.fromGugu');
});

it.each(['codex', 'claude', 'antigravity'])('shows the current %s account and its actual sign-in source', id => {
  for (const terminal of [false, true]) {
    const html = renderBuiltIn(id, terminal);
    expect(html).toContain('subscriptions.connections.current');
    expect(html).toContain('fixture-account');
    expect(html.includes('subscriptions.connections.fromTerminal')).toBe(terminal);
    expect(html.includes('subscriptions.connections.fromGugu')).toBe(!terminal);
  }
});
it('lets the current saved account re-login when the runtime reports expiry despite the local auth file', () => {
  fixture.expired = true;
  const result = render('account');
  expect(result.html).toContain('subscriptions.connections.expired');
  expect(result.html).toContain('subscriptions.connections.signInAgain');
  (fixture.buttons.find(button => button['data-testid'] === 'model-sign-in-saved')!.onClick as () => void)();
  expect(result.onSignIn).toHaveBeenCalledWith('saved');
});
it('marks the terminal login and offers no re-login on it while it is signed in', () => {
  const result = render('native');
  expect(result.html).toContain('subscriptions.connections.fromTerminal');
  expect(result.html).not.toContain('subscriptions.connections.signInAgain');
  expect(fixture.buttons.filter(button => button['data-testid'] === 'model-sign-in-native')).toEqual([]);
});
it('leads an expired terminal login to adding an account, never to signing that login in again', () => {
  fixture.expired = true;
  const result = render('native');
  expect(result.html).toContain('subscriptions.connections.expired');
  expect(result.html).not.toContain('subscriptions.connections.signInAgain');
  const signIn = fixture.buttons.find(button => button['data-testid'] === 'model-sign-in-native')!;
  expect(signIn.menu).toBeFalsy();
  expect(result.html).toContain('customModels.signInAccount');
  (signIn.onClick as () => void)();
  expect(result.onSignIn).toHaveBeenCalledWith('native');
});
it('does not offer an OAuth re-login action for an API-key connection', () => {
  fixture.credentialKind = 'api-key';
  expect(render('account').html).not.toContain('subscriptions.connections.signInAgain');
});

it.each(['ChatGPT Plus', 'Plus'])('shows the saved plan %s with the brand exactly once', plan => {
  fixture.plan = plan;
  const { html } = render('account');
  expect(html).toContain('<span>ChatGPT Plus</span>');
  expect(html).not.toContain('ChatGPT ChatGPT');
});

it('ends the row with the usage, then •••, while the description still says it is the terminal login', () => {
  fixture.hasQuota = true;
  const { html } = render('native');
  expect(html).toContain('<div class="gg-model-row-actions"><span data-inline-quota="true"></span><button');
  expect(html).toContain('subscriptions.connections.fromTerminal');
  expect(fixture.buttons.filter(button => button['data-testid'] === 'model-sign-in-native')).toEqual([]);
});
