import { createRoot, type Root } from 'react-dom/client';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { ChatComposer, MessageProvider } from '@gugu/session-ui/react/components';
import { ThemeProvider } from '@gugu/session-ui/react/primitives';
import { appSettingsModel, LOCAL_SETTINGS_HOST_KEY } from '@renderer/features/settings/app-settings-client';
import { useContextThresholds } from '@renderer/features/sessions/session-config/use-context-thresholds';
import { enUSMessages } from '@renderer/localization/messages';
import { followRendererSession } from '@/lib/replica';

followRendererSession('SIGNED_IN', 'me');

const agents = [
  { id: 'codex', name: 'Codex', icon: <span data-testid="codex-icon" /> },
  { id: 'claude', name: 'Claude Code', icon: <span data-testid="claude-icon" /> },
];
const translate = (key: string) => (enUSMessages as Record<string, string>)[key] ?? key;

let mount: HTMLDivElement | undefined;
let root: Root | undefined;
function render(children: ReactNode) {
  mount = document.createElement('div');
  document.body.append(mount);
  root = createRoot(mount);
  root.render(<ThemeProvider theme="light">{children}</ThemeProvider>);
}

afterEach(() => {
  root?.unmount();
  mount?.remove();
});

it.each(agents)('shows the locked $name identity beside the context popup close button', async ({ id, name }) => {
  render(<MessageProvider locale="en-US" translate={translate}>
    <ChatComposer onSubmit={() => {}} agentOptions={agents} selectedAgent={id} agentLocked hideLockedAgent
      contextUsage={{ used: 11_031, size: 1_000_000, costSource: 'platform' }} />
  </MessageProvider>);
  await expect.element(page.getByTestId('context-usage-trigger')).toBeVisible();
  expect(document.querySelector('[data-composer-locked-agent]')).toBeNull();
  expect(document.querySelector('[data-slot="context-usage-harness"]')).toBeNull();
  await page.getByTestId('context-usage-trigger').click();
  const panel = page.getByTestId('context-usage-panel');
  await expect.element(panel).toBeVisible();
  const harness = panel.element().querySelector('[data-slot="context-usage-harness"]')!;
  expect(harness.textContent).toBe(name);
  expect(harness.querySelector(`[data-testid="${id}-icon"]`)).not.toBeNull();
  expect(harness.nextElementSibling?.getAttribute('aria-label')).toBe('Close context usage');
});

it('keeps the engine chooser on a new task', async () => {
  const onAgentChange = vi.fn();
  render(<MessageProvider locale="en-US" translate={translate}>
    <ChatComposer onSubmit={() => {}} agentOptions={agents} selectedAgent="codex" onAgentChange={onAgentChange} />
  </MessageProvider>);
  await page.getByTestId('composer-agent-trigger').click();
  await page.getByRole('option', { name: 'Claude Code' }).click();
  expect(onAgentChange).toHaveBeenCalledExactlyOnceWith('claude');
});

it('shows the harness default in K and returns to it by choosing the checked default value', async () => {
  const set = vi.fn().mockResolvedValue(undefined);
  render(<MessageProvider locale="en-US" translate={translate}>
    <ChatComposer onSubmit={() => {}} selectedModel="luna"
      contextThresholds={() => ({ minimum: 8_000, maximum: 1_100_000, value: null, set })}
      contextUsage={{ used: 25_000, size: 1_100_000, autoCompact: { defaultTokens: 990_000, ceiling: 990_000 }, costSource: 'platform' }} />
  </MessageProvider>);
  await page.getByTestId('context-usage-trigger').click();
  await page.getByTestId('context-usage-panel').getByRole('button', { name: /990K/ }).click();
  const current = page.getByRole('button', { name: '990K', exact: true });
  await expect.element(current).toHaveAttribute('aria-pressed', 'true');
  await current.click();
  expect(set).toHaveBeenCalledExactlyOnceWith(null);
});

it('lets a user set a threshold with no engine-reported default', async () => {
  const set = vi.fn().mockResolvedValue(undefined);
  render(<MessageProvider locale="en-US" translate={translate}>
    <ChatComposer onSubmit={() => {}} selectedModel="opencode-model"
      contextThresholds={() => ({ minimum: 8_000, maximum: 1_000_000, value: null, set })}
      contextUsage={{ used: 25_000, size: 1_000_000, costSource: 'subscription' }} />
  </MessageProvider>);
  await page.getByTestId('context-usage-trigger').click();
  const footer = page.getByTestId('context-usage-panel').getByRole('button', { name: /Auto.?compact/i });
  await expect.element(footer).toHaveTextContent('—');
  await footer.click();
  await page.getByRole('button', { name: '300K', exact: true }).click();
  expect(set).toHaveBeenCalledExactlyOnceWith(300_000);
});

it('shows a saved threshold before the engine reports a default', async () => {
    render(<MessageProvider locale="en-US" translate={translate}>
      <ChatComposer onSubmit={() => {}} selectedModel="older-task-model"
        contextThresholds={() => ({ minimum: 8_000, maximum: 200_000, value: 128_000, set: vi.fn().mockResolvedValue(undefined) })}
        contextUsage={{ used: 40_000, size: 200_000, costSource: 'unknown' }} />
    </MessageProvider>);
    await page.getByTestId('context-usage-trigger').click();
    const panel = page.getByTestId('context-usage-panel');
    await expect.element(panel.getByText('20.0%')).toBeVisible();
    const footer = panel.getByRole('button', { name: /Auto.?compact/i });
    await expect.element(footer).toHaveTextContent('128K');
    await footer.click();
    await expect.element(page.getByRole('button', { name: '128K', exact: true })).toHaveAttribute('aria-pressed', 'true');
  }
);

function EngineContextControls({ model, name, harness = model, window = 1_000_000, select }: {
  model: string;
  name: string;
  harness?: string;
  window?: number | null;
  select?: Parameters<typeof useContextThresholds>[3];
}) {
  const contextThresholds = useContextThresholds(harness, undefined, undefined, select);
  return <div style={{ position: 'fixed', left: 430, bottom: 48, width: 600 }}>
    <ChatComposer onSubmit={() => {}} onModelChange={() => {}} selectedModel={model}
      modelOptions={{ [model]: { name, modelFeatures: window == null ? undefined : { contextWindowSize: window } } }}
      contextThresholds={contextThresholds}
      contextUsage={window == null ? null : { used: window / 10, size: window, costSource: 'subscription' }} />
  </div>;
}

it.each([
  { harness: 'zcode', model: 'platform:glm', name: 'ZCode platform model' },
  { harness: 'kiro', model: 'auto', name: 'Kiro Auto' },
  { harness: 'copilot', model: 'subscription', name: 'Copilot subscription' },
])('omits the $name context settings while keeping live usage', async ({ harness, model, name }) => {
  await page.viewport(1200, 720);
  render(<MessageProvider locale="en-US" translate={translate}>
    <EngineContextControls harness={harness} model={model} name={name} select={vi.fn()} />
  </MessageProvider>);
  await page.getByTestId('context-usage-trigger').click();
  const panel = page.getByTestId('context-usage-panel');
  await expect.element(panel.getByText('10.0%')).toBeVisible();
  await expect.element(panel.getByText(enUSMessages['composer.autoCompact'], { exact: true })).not.toBeInTheDocument();
  await panel.getByRole('button', { name: 'Close context usage' }).click();
  await page.getByTestId('composer-model-trigger').click();
  await page.getByRole('option', { name, exact: true }).hover();
  await expect.poll(() => document.querySelector('[data-slot="composer-model-detail"]')?.textContent).toContain(name);
  await expect.element(page.getByText(enUSMessages['composer.contextWindowThreshold'], { exact: true })).not.toBeInTheDocument();
});

it.each([
  { text: '300k', expected: 300_000 },
  { text: '8.001K', expected: 8_001 },
  { text: '0.008001M', expected: 8_001 },
  { text: '8.12500000000000001K', expected: null },
])('accepts only whole tokens for a custom subscription window: $text', async ({ text, expected }) => {
  await page.viewport(1200, 720);
  appSettingsModel.set(['contextThresholds', LOCAL_SETTINGS_HOST_KEY], { value: {}, defaults: {}, overrides: {} });
  const selectWindow = vi.fn().mockResolvedValue(undefined);
  render(<MessageProvider locale="en-US" translate={translate}>
    <EngineContextControls harness="codex" model="subscription" name="Subscription model" window={null} select={selectWindow} />
  </MessageProvider>);
  await page.getByTestId('composer-model-trigger').click();
  await page.getByRole('option', { name: 'Subscription model', exact: true }).hover();
  await page.getByRole('button', { name: 'Context window', exact: true }).click();
  const input = page.getByRole('textbox', { name: 'Enter a context window' });
  await input.fill(text);
  await userEvent.keyboard('{Enter}');
  if (expected === null) {
    await expect.element(input).toHaveAttribute('aria-invalid', 'true');
    expect(selectWindow).not.toHaveBeenCalled();
  } else {
    expect(selectWindow).toHaveBeenCalledExactlyOnceWith({ model: 'subscription', window: expected }, undefined);
  }
});

it('only offers the compaction threshold on a model with a fixed native window', async () => {
  await page.viewport(1200, 720);
  appSettingsModel.set(['contextThresholds', LOCAL_SETTINGS_HOST_KEY], { value: {}, defaults: {}, overrides: {} });
  const name = 'Kilo native model';
  render(<MessageProvider locale="en-US" translate={translate}>
    <EngineContextControls harness="kilocode" model="kilo/native" name={name} select={vi.fn()} />
  </MessageProvider>);
  await page.getByTestId('context-usage-trigger').click();
  const panel = page.getByTestId('context-usage-panel');
  await expect.element(panel.getByText('10.0%')).toBeVisible();
  await expect.element(panel.getByRole('button', { name: /Auto.?compact/i })).toBeEnabled();
  await panel.getByRole('button', { name: 'Close context usage' }).click();
  await page.getByTestId('composer-model-trigger').click();
  await page.getByRole('option', { name, exact: true }).hover();
  await expect.poll(() => document.querySelector('[data-slot="composer-model-detail"]')?.textContent).toBe(name);
  await expect.element(page.getByText(enUSMessages['composer.contextWindowThreshold'], { exact: true })).not.toBeInTheDocument();
});

it.each([
  { surface: 'a new task (no session yet)', contextUsage: undefined, ring: false },
  { surface: 'a session with no usage yet', contextUsage: null, ring: true },
])('shows the context ring beside the model only on a session: $surface', async ({ contextUsage, ring }) => {
  render(<MessageProvider locale="en-US" translate={translate}>
    <ChatComposer onSubmit={() => {}} selectedModel="luna"
      contextThresholds={() => ({ minimum: 8_000, maximum: 1_100_000, value: null, set: vi.fn().mockResolvedValue(undefined) })}
      {...(contextUsage === undefined ? {} : { contextUsage })} />
  </MessageProvider>);
  await expect.poll(() => !!document.querySelector('[data-slot="composer-toolbar"]')).toBe(true);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(!!document.querySelector('[data-testid="context-usage-trigger"]')).toBe(ring);
});

it.each([
  [0, 'normal'], [50, 'normal'], [51, 'info'], [75, 'info'],
  [76, 'warning'], [90, 'warning'], [91, 'critical'], [100, 'critical'],
] as const)('keeps title and detail context rings in sync at %i percent', async (used, level) => {
  render(<MessageProvider locale="en-US" translate={translate}>
    <ChatComposer onSubmit={() => {}} compactDesktop
      contextUsage={{ used, size: 100, costSource: 'platform' }}
      renderSelectors={(_agent, _model, _permission, usage, ring) => <>{usage}{ring}</>} />
  </MessageProvider>);
  await expect.element(page.getByTestId('context-usage-trigger')).toBeVisible();
  const rings = mount!.querySelectorAll('svg[data-level]');
  expect(rings.length).toBe(2);
  for (const ring of rings) expect(ring.getAttribute('data-level')).toBe(level);
});
