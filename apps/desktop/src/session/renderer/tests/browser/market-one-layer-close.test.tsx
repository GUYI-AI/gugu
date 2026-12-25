import { ChatComposer, type ComposerAgentOption } from '@gugu/session-ui/react/components';
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { appState } from '@renderer/lib/stores/app-state';
import { setupNavigationGuards } from '@renderer/app/view-registry';
import { WorkspacePageModal } from '@renderer/app/workspace';
import { openAgentAppDetail } from '@renderer/features/apps/agent-app-detail-navigation';
import { currentAppsLocation, openAppsLocation } from '@renderer/features/apps/apps-location';
import { useNavigate, useParams } from '@renderer/lib/layout/navigation-provider';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { NATIVE_BACK_EVENT } from '@/components/ui/sheetStack';
import '@/i18n/registerMainCatalog';
import '@/styles/tokens.css';
import '@renderer/index.css';

const options: ComposerAgentOption[] = [
  { id: 'codex', name: 'Codex' },
  { id: 'antigravity', name: 'Antigravity', action: { label: 'Install' } },
];

// Only catalog data is a fixture. Navigation, sheets, marketplace/agent detail ownership and editor are actual.
vi.mock('@renderer/features/settings/components/AppsSettingsCard', () => ({
  AppsSettingsCard: function MarketFixture({ onOpenAgentDetail }: { onOpenAgentDetail(id: string): void }) {
    const { params } = useParams('apps');
    if (params.location?.detail) return <h2>App product</h2>;
    return <>
      <button type="button" onClick={() => onOpenAgentDetail('antigravity')}>Agent card</button>
      <button type="button" onClick={() => openAppsLocation({ ...currentAppsLocation(), detail: { extensionId: 'calendar', page: 'market' } })}>App card</button>
    </>;
  },
}));
const { confirmed } = vi.hoisted(() => ({ confirmed: vi.fn() }));
vi.mock('@renderer/features/apps/panel/market-detail-agent', async () => {
  const { useMarketDetailConfirmation } = await import('@renderer/features/apps/panel/market-detail-dialog');
  return { MarketAgentDetail: function AgentFixture({ titleId }: { titleId: string }) {
    const confirm = useMarketDetailConfirmation();
    return <>
      <h2 id={titleId}>Antigravity product</h2>
      <button type="button" onClick={async () => { if (await confirm({ title: 'Remove this install?', description: 'One device', confirmLabel: 'Remove' })) confirmed(); }}>Ask to remove</button>
    </>;
  } };
});
vi.mock('@renderer/features/apps/panel/market-detail-agent-devices', async load => ({
  ...await load<object>(), MarketAgentDevices: () => null,
}));

let root: Root;
let fixture: HTMLDivElement;

beforeEach(async () => {
  await page.viewport(1280, 900);
  setupNavigationGuards();
  appState.navigation.navigate('home');
  fixture = document.createElement('div');
  fixture.className = 'gugu-skin emlight';
  document.body.appendChild(fixture);
  root = createRoot(fixture);
});

afterEach(() => {
  root.unmount();
  fixture.remove();
});

function ComposerFixture() {
  const { navigate } = useNavigate();
  return <>
    <ChatComposer agentOptions={options} selectedAgent="codex" onSubmit={() => {}} onAgentChange={() => {}}
      onAgentAction={id => openAgentAppDetail(navigate, id)} />
    <button type="button" onClick={() => openAppsLocation({ tab: 'agents' })}>Open market</button>
    <WorkspacePageModal />
  </>;
}

async function start() {
  root.render(<QueryClientProvider client={new QueryClient()}><SessionLocalizationProvider>
    <UiPortalContainerProvider value={fixture}><ComposerFixture /></UiPortalContainerProvider>
  </SessionLocalizationProvider></QueryClientProvider>);
}

const market = page.getByTestId('page-modal');
const detail = page.getByTestId('market-detail-dialog');
const editor = page.getByTestId('prompt-editor');
const trigger = page.getByTestId('composer-agent-trigger');

type Gesture = 'escape' | 'backdrop' | 'x' | 'bridge';
async function close(gesture: Gesture, parent = false) {
  if (gesture === 'escape') await userEvent.keyboard('{Escape}');
  if (gesture === 'x') await (parent ? market : detail).getByTestId('page-modal-close').click();
  if (gesture === 'backdrop') {
    const front = [...fixture.querySelectorAll<HTMLElement>('.gg-sheet-backdrop')].at(-1)!;
    await userEvent.click(front, { position: { x: 20, y: 30 } });
  }
  if (gesture === 'bridge') {
    window.dispatchEvent(new CustomEvent(NATIVE_BACK_EVENT));
  }
}

function editRange() {
  const { anchorOffset, focusOffset, anchorNode, focusNode } = document.getSelection()!;
  return { anchorOffset, focusOffset, anchorNode, focusNode };
}

it.each<Gesture>(['escape', 'backdrop', 'x', 'bridge'])('keeps the market and original editor when %s closes installer entry', async gesture => {
  await start();
  await editor.click();
  await userEvent.keyboard('An unsent composer draft{Shift>}{ArrowLeft}{ArrowLeft}{/Shift}');
  const before = editRange();
  const original = editor.element();
  expect(before.anchorOffset).not.toBe(before.focusOffset);
  await trigger.click();
  await page.getByRole('option', { name: /Antigravity/ }).click();
  await expect.element(market).toBeVisible();
  await expect.element(detail).toBeVisible();
  await close(gesture);
  await expect.element(detail).not.toBeInTheDocument();
  await expect.element(market).toBeVisible();
  expect(editor.element()).toBe(original);
  expect(market.element().contains(document.activeElement)).toBe(true);
  await close(gesture, true);
  await expect.element(market).not.toBeInTheDocument();
  await expect.element(editor).toHaveFocus();
  expect(editor.element()).toBe(original);
  expect(editRange()).toEqual(before);
  await expect.element(editor).toHaveTextContent('An unsent composer draft');
  await expect.element(trigger).toHaveTextContent('Codex');
});

it.each<Gesture>(['escape', 'backdrop', 'x', 'bridge'])('returns to the same market card when %s closes its details', async gesture => {
  await start();
  await page.getByRole('button', { name: 'Open market' }).click();
  const card = market.getByRole('button', { name: 'Agent card' });
  await card.click();
  await expect.element(detail).toBeVisible();
  await close(gesture);
  await expect.element(detail).not.toBeInTheDocument();
  await expect.element(card).toHaveFocus();
  await close(gesture, true);
  await expect.element(market).not.toBeInTheDocument();
});

it.each<Gesture>(['escape', 'backdrop', 'x', 'bridge'])('treats %s consistently for the App place rather than closing the whole market', async gesture => {
  await start();
  await page.getByRole('button', { name: 'Open market' }).click();
  await market.getByRole('button', { name: 'App card' }).click();
  const product = market.getByRole('heading', { name: 'App product' });
  await expect.element(product).toBeVisible();
  await close(gesture, true);
  await expect.element(product).not.toBeInTheDocument();
  await expect.element(market).toBeVisible();
});

it.each<Gesture>(['escape', 'x', 'bridge'])('does not accept or close the agent detail when %s dismisses its confirmation', async gesture => {
  await start();
  await page.getByRole('button', { name: 'Open market' }).click();
  await market.getByRole('button', { name: 'Agent card' }).click();
  const opener = detail.getByRole('button', { name: 'Ask to remove' });
  await opener.click();
  const prompt = page.getByTestId('market-detail-confirmation');
  await expect.element(prompt).toBeVisible();
  if (gesture === 'x') await prompt.getByRole('button', { name: /close|关闭/i }).click();
  else await close(gesture);
  await expect.element(prompt).not.toBeInTheDocument();
  await expect.element(detail).toBeVisible();
  await expect.element(opener).toHaveFocus();
  expect(confirmed).not.toHaveBeenCalled();
});
