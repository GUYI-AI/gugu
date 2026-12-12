// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Automation } from '@shared/core/automations/automation';

const io = vi.hoisted(() => {
  const composer = {
    provider: 'codex',
    model: 'other-model',
    platformModel: null as string | null,
    prompt: '',
    autoApprove: true,
    setPrompt: vi.fn(),
    setModel: vi.fn(),
    setPlatformModel: vi.fn(),
    setEffort: vi.fn(),
    setSessionView: vi.fn(),
  };
  return { agents: [] as string[], composer, initialSession: vi.fn(() => composer) };
});
vi.mock('@renderer/lib/stores/use-agents', () => ({
  useAgents: () => ({ state: 'value', value: io.agents.map(id => ({ id })) }),
}));
vi.mock('../projects/stores/project-selectors', () => ({
  asMounted: (project: unknown) => project,
  firstMountedProjectId: () => 'local-project',
  getProjectStore: (projectId: string) => {
    if (projectId === 'local-project') return { data: { repositoryWorkspaceId: 'local-root' } };
    if (projectId === 'other-project') return { data: { repositoryWorkspaceId: 'other-root' } };
    return undefined;
  },
}));
vi.mock('../sessions/create-session-modal/use-session-name', () => ({ useSessionName: () => ({ effectiveSessionName: '' }) }));
vi.mock('../sessions/session-config/initial-session-section', () => ({ useInitialSessionState: io.initialSession }));
vi.mock('./automations-host', () => ({ useAutomationsHost: () => ({ remote: null }) }));

import { useAutomationFormState } from './useAutomationFormState';

const seed: Automation = {
  id: 'nightly',
  name: 'Nightly',
  projectId: 'local-project',
  enabled: true,
  createdAt: 0,
  updatedAt: 0,
  agentConfig: { provider: 'claude', prompt: 'Review the build', autoApprove: true, model: 'sonnet', effort: 'high', type: 'pty' },
};

function Form({ automation }: { automation: Automation }) {
  useAutomationFormState(automation);
  return null;
}

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  io.agents = [];
  Object.assign(io.composer, { provider: 'codex', model: 'other-model', platformModel: null });
  root = createRoot(document.createElement('div'));
});
afterEach(() => act(() => root.unmount()));

describe('useAutomationFormState', () => {
  it('uses the target project workspace when available and preserves the form name', () => {
    let form: ReturnType<typeof useAutomationFormState> | undefined;
    function Draft() {
      form = useAutomationFormState(seed);
      return null;
    }
    act(() => root.render(<Draft />));
    expect([form?.buildSessionConfig('other-project'), form?.buildSessionConfig('unknown')]).toMatchObject([
      { sessionConfig: { name: 'Nightly' }, workspaceConfig: { workspace: { kind: 'repository-instance', workspaceId: 'other-root' } } },
      { sessionConfig: { name: 'Nightly' }, workspaceConfig: { workspace: { kind: 'repository-instance', workspaceId: 'local-root' } } },
    ]);
  });

  it('seeds the stored model only on its agent and seeds effort only when that model lands', () => {
    const render = () => act(() => root.render(<Form automation={seed} />));
    render();
    expect(io.initialSession).toHaveBeenLastCalledWith('local-project', undefined, true, expect.anything());
    expect(io.composer.setPrompt).toHaveBeenCalledOnce();
    expect(io.composer.setSessionView).toHaveBeenCalledWith('code');
    expect(io.composer.setModel).not.toHaveBeenCalled();

    io.agents = ['claude'];
    render();
    expect(io.initialSession).toHaveBeenLastCalledWith('local-project', 'claude', true, expect.anything());
    expect(io.composer.setModel).not.toHaveBeenCalled();
    io.composer.provider = 'claude';
    render();
    expect(io.composer.setModel).toHaveBeenCalledExactlyOnceWith('sonnet');
    expect(io.composer.setEffort).not.toHaveBeenCalled();
    io.composer.model = 'sonnet';
    render();
    expect(io.composer.setEffort).toHaveBeenCalledExactlyOnceWith('high');
  });

  it.each([undefined, null, { modelId: 'platform-model' }])('preserves the terminal choice for stored platform model %j', (platformModel) => {
    io.agents = ['claude'];
    io.composer.provider = 'claude';
    const automation = { ...seed, agentConfig: { provider: 'claude', prompt: 'Review', autoApprove: true, platformModel } };
    act(() => root.render(<Form automation={automation} />));
    if (platformModel === undefined) expect(io.composer.setPlatformModel).not.toHaveBeenCalled();
    else expect(io.composer.setPlatformModel).toHaveBeenCalledExactlyOnceWith(platformModel?.modelId ?? null);
    expect(io.composer.setModel).not.toHaveBeenCalled();
  });
});
