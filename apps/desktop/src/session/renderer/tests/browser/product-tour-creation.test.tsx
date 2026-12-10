import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { ChatComposer } from '@gugu/session-ui/react/components';
import { ProductTour } from '@/components/productTour/ProductTour';
import { setComposerVerb, takeComposerCarry } from '@/lib/composerVerbBridge';
import { TOUR_STEPS } from '@/lib/productTour';
import { followRendererSession, queryClient } from '@/lib/replica';
import { i18n } from '@/i18n';
import { agentInstallationStatus } from '@renderer/lib/stores/agent-replicas';
import { composerDrafts } from '@renderer/features/sessions/composer-drafts';
import { GroupAgentChatBody } from '@renderer/features/sessions/group-agent-creation';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import '@/styles/tokens.css';
import '@renderer/index.css';

const fixture = vi.hoisted(() => ({
  openFolder: vi.fn(async (_machine: string | null, path: string) => ({
    projectId: 'tour-fixture-project', folder: { workspaceId: 'tour-fixture-workspace', projectId: 'tour-fixture-project', path },
  })),
  chooseDirectory: vi.fn(async () => null),
  paths: ['/tour-fixture/first-folder', '/tour-fixture/second-folder'],
}));
vi.mock('@renderer/features/sessions/open-folder-project', () => ({ openFolderProject: fixture.openFolder }));
vi.mock('@renderer/features/sessions/group-agent-folder', async original => ({
  ...await original<object>(), useGroupFolderMemory: () => ({ userId: null, memory: { state: 'value', value: null, stale: false, error: null } }),
}));
vi.mock('@renderer/lib/ipc', async original => {
  const actual = await original<typeof import('@renderer/lib/ipc')>();
  return { ...actual, rpc: new Proxy(actual.rpc, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (key !== 'app') return value;
      return new Proxy(value, { get: (app, method, accessor) => method === 'openSelectDirectoryDialog'
        ? fixture.chooseDirectory : Reflect.get(app, method, accessor) });
    },
  }) };
});
// The separately bundled composer does not share the shell's module-local stack.
vi.mock('@/components/ui/sheetStack', async original => ({ ...await original<object>(), isSheetOpen: () => false }));
vi.mock('@/lib/productTour', async original => ({ ...await original<object>(), saveProductTourState: vi.fn(async () => {}) }));
vi.mock('@/lib/guguLinks', async original => ({ ...await original<object>(), followLink: vi.fn() }));
vi.mock('@gugu/core/cloud/config', async original => ({
  ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key',
}));
vi.mock('@/lib/groups/groupMounts', async original => ({
  ...await original<object>(), useAgentCreationMounts: () => ({ state: 'value',
    value: fixture.paths.map(path => ({ chatId: TOUR_GROUP, deviceId: 'tour-local-computer', path, createdAt: '' })),
    stale: false, error: null }),
}));
vi.mock('@renderer/features/sessions/hooks/useSessionSettings', () => ({
  useSessionSettings: () => ({ settings: { state: 'value', value: { autoGenerateName: false, autoApproveByDefault: false, includeIssueContextByDefault: false } }, reload: vi.fn() }),
}));
vi.mock('@/store/thisDevice', async original => ({
  ...await original<object>(), useThisDeviceId: () => 'tour-local-computer',
}));
await import('@renderer/lib/stores/app-state');

const user = { id: 'tour-user', nickname: 'Tour User' };
let harness: ReturnType<typeof createReactHarness>;
beforeEach(async () => {
  vi.clearAllMocks();
  await page.viewport(1200, 900);
  await i18n.changeLanguage('zh-CN');
  harness = createReactHarness();
});
afterEach(() => {
  harness.cleanup();
  setComposerVerb(TOUR_GROUP, null);
  takeComposerCarry(TOUR_GROUP);
  composerDrafts.discard(`task:${TOUR_GROUP}`);
});

const TOUR_GROUP = '00000000-0000-4000-8000-000000000733';
async function openGuidedGroupComposer(onDone = vi.fn()) {
  followRendererSession('SIGNED_IN', user.id);
  agentInstallationStatus.set([null], []);
  harness.container.className = 'gugu-skin';
  harness.container.style.cssText = 'display:flex;width:1000px;height:760px;';
  await renderWithAppProviders(harness, <SessionLocalizationProvider><QueryClientProvider client={queryClient}>
    <div data-inner-sidebar-chat={TOUR_GROUP} style={{ width: 180, paddingTop: 24 }}>
      <button data-inner-head-create="" data-testid="tour-group-create"
        onClick={() => setComposerVerb(TOUR_GROUP, 'task', undefined, { name: 'Tour group', joinable: true })}>创建智能体</button>
    </div>
    <GroupAgentChatBody chatId={TOUR_GROUP}><div>Tour group</div></GroupAgentChatBody>
    <ProductTour userId={user.id} steps={TOUR_STEPS} start="agent" chatId={TOUR_GROUP} onDone={onDone} />
  </QueryClientProvider></SessionLocalizationProvider>, { auth: user, contacts: {} });
  await expect.element(page.getByTestId('product-tour-step-agent')).toBeVisible();
  await userEvent.click(page.getByTestId('tour-group-create'));
  await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();
}

describe('creation steps give the active surface precedence', () => {
  it('Escape closes the step 5 folder menu before it can end the guide', async () => {
    const onDone = vi.fn();
    await openGuidedGroupComposer(onDone);
    const trigger = page.getByTestId('group-agent-folder-trigger');
    await userEvent.click(trigger);
    await expect.element(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect.element(page.getByTestId('group-agent-other-folder')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    expect(onDone).not.toHaveBeenCalled();
    await expect.element(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    expect(onDone).toHaveBeenCalledExactlyOnceWith('skipped');
  });

  it('clicks a listed folder, its computer submenu, and the expert menu while step 5 is active', async () => {
    await openGuidedGroupComposer();
    const trigger = page.getByTestId('group-agent-folder-trigger');
    await userEvent.click(trigger);
    await userEvent.click(page.getByText('second-folder', { exact: true }));
    await expect.element(trigger).toHaveAttribute('title', fixture.paths[1]!);
    expect(fixture.openFolder).toHaveBeenCalledWith(null, fixture.paths[1]);
    await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();

    await userEvent.click(trigger);
    await userEvent.hover(page.getByTestId('group-agent-other-folder'));
    await userEvent.click(page.getByRole('menuitem', { name: translateSessionMessage('session.deviceLocal'), exact: true }));
    expect(fixture.chooseDirectory).toHaveBeenCalledOnce();
    await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();

    const expert = page.getByTestId('composer-expert-trigger');
    await userEvent.click(expert);
    await userEvent.click(page.getByTestId('composer-expert-none'));
    await expect.element(expert).toHaveAttribute('aria-expanded', 'false');
    await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();
  });

  it('operates the shared agent and model pickers through the guide overlay', async () => {
    const pickAgent = vi.fn();
    const pickModel = vi.fn();
    await renderWithAppProviders(harness, <SessionLocalizationProvider>
      <div data-agent-creation-layer={TOUR_GROUP} style={{ position: 'fixed', bottom: 24, left: 280, width: 720 }}>
        <div data-testid="group-agent-creation-composer">
          <ChatComposer onSubmit={vi.fn()} onAgentChange={pickAgent} onModelChange={pickModel}
            agentOptions={[{ id: 'codex', name: 'Codex' }, { id: 'claude', name: 'Claude Code' }]} selectedAgent="codex"
            modelOptions={{ first: { name: 'First Model' }, second: { name: 'Second Model' } }} selectedModel="first" />
        </div>
      </div>
      <ProductTour userId={user.id} steps={TOUR_STEPS} start="task" chatId={TOUR_GROUP} onDone={vi.fn()} />
    </SessionLocalizationProvider>, { auth: user, contacts: {} });
    await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();
    await userEvent.click(page.getByTestId('composer-agent-trigger'));
    await userEvent.click(page.getByText('Claude Code', { exact: true }));
    expect(pickAgent).toHaveBeenCalledWith('claude');
    await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();

    await userEvent.click(page.getByTestId('composer-model-trigger'));
    await userEvent.click(page.getByText('Second Model', { exact: true }));
    expect(pickModel.mock.calls[0]?.[0]).toBe('second');
    await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();
  });

  it('the real creation composer × returns to step 4 and lets the same entry reopen step 5', async () => {
    await openGuidedGroupComposer();
    await userEvent.click(page.getByTestId('task-dispatch-cancel'));
    await expect.element(page.getByTestId('group-agent-creation-composer')).not.toBeInTheDocument();
    await expect.element(page.getByTestId('product-tour-step-agent')).toBeVisible();
    await userEvent.click(page.getByTestId('tour-group-create'));
    await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();
  });
});
