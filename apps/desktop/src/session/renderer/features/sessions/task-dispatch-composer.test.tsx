// @vitest-environment jsdom
// #2548 the new-agent box opened from a chat's composer (mock v33 派智能体): it asks 「新智能体要做什么？」 whoever opened
// it, and in a group the target chip reads 「加入：<群名>」.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The real zh-CN table, so the test reads the words a person sees.
vi.mock('@renderer/localization/use-session-messages', async () => {
  const { zhCNMessages } = await import('@renderer/localization/messages');
  const table = zhCNMessages as Record<string, string>;
  return {
    useSessionMessages: () => ({
      translate: (key: string, values: Record<string, string> = {}) => {
        const text = table[key];
        if (text === undefined) throw new Error(`missing ${key}`);
        return text.replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? '');
      },
    }),
  };
});
vi.mock('./new-session-page', () => ({
  NewSessionComposer: ({ placeholder, verb, projectId }: { placeholder?: string | ((agent: string) => string); verb?: { tag: (agentId?: string) => React.ReactNode }; projectId?: string }) => (
    <div data-composer-placeholder={typeof placeholder === 'function' ? placeholder('Claude') : placeholder} data-send-project={projectId ?? ''}>{verb?.tag(undefined)}</div>
  ),
}));
vi.mock('./composer-tray', () => ({
  ComposerTray: ({ projectPicker, folderPicker, children }: { projectPicker?: React.ReactNode; folderPicker?: React.ReactNode; children: React.ReactNode }) => (
    <div>
      {projectPicker}
      <div data-tray-folder="">{folderPicker}</div>
      {children}
    </div>
  ),
}));
vi.mock('@renderer/features/remote-hosts/use-new-session-machine', () => ({
  useNewSessionMachine: () => ({ remote: null, machineContext: null, devicePicker: null, projectPicker: null }),
}));
// The project a composer sends to (what `machineComposerProps` hands it), so a test can read where a task would go.
vi.mock('./use-machine-create-target', () => ({
  machineComposerProps: (_context: unknown, props: { projectId?: string }) => ({ projectId: props.projectId }),
  useMachineCreateContext: () => null,
}));
// The folder picker (its menu is its own component) shows the place it was handed; my agents' folders in the chat.
const state = vi.hoisted(() => ({ folders: [] as Array<{ deviceId: string; path: string; agentIds: string[] }> }));
vi.mock('./task-place-picker', () => ({ TaskPlacePicker: ({ chosen }: { chosen?: { path: string } }) => <div data-chosen-place={chosen?.path ?? ''} /> }));
vi.mock('@/lib/agentDirectories', () => ({ useChatAgentDirectories: () => state.folders }));
vi.mock('@renderer/features/sidebar/inner-sidebar-scope', () => ({ mySidebarAgents: () => [] }));
vi.mock('@renderer/features/library/library-host', () => ({ machineLibraryHost: () => ({}) }));
vi.mock('./implicit-session-home-project', async () => {
  const { replica } = await import('@/lib/replica');
  return { implicitSessionHome: replica({ name: 'implicitSessionHome', scope: 'account', read: () => new Promise<string>(() => {}), fresh: Infinity }) };
});
vi.mock('@renderer/lib/components/agent-icon', () => ({ AgentIcon: () => null }));
vi.mock('@renderer/lib/machine-routing', async (original) => ({ ...await original<object>(), machineRegistry: { machineOf: () => null } }));

const { TaskDispatchComposer } = await import('./task-dispatch-composer');
const { followRendererSession, queryClient } = await import('@/lib/replica');
const { platform } = await import('@/platform');
const { thisDeviceId } = await import('@/store/thisDevice');
vi.mock('@/store/devicesRead', () => ({ readDevices: async () => { throw new Error('offline') } }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  queryClient.clear();
  followRendererSession('SIGNED_IN', 'tester');
  // This computer, as the local host knows it.
  platform.getLocalDeviceSelfSnapshot = async () => ({ device_id: 'mac' } as never);
  thisDeviceId.set([], 'mac');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  state.folders = [];
  await act(async () => root.unmount());
  host.remove();
});

const placeholder = () => host.querySelector<HTMLElement>('[data-composer-placeholder]')!.dataset.composerPlaceholder;
const chip = () => host.querySelector<HTMLElement>('[data-testid="composer-birth-group"]');
const verbTag = () => host.querySelector<HTMLElement>('[data-composer-placeholder]')!.textContent;

describe('TaskDispatchComposer copy', () => {
  it('in a group: asks 新智能体要做什么？ and the chip reads 加入：<群名>', async () => {
    await act(async () => root.render(<TaskDispatchComposer chatId="group-1" chatName="产品讨论群" joinChat />));
    expect(placeholder()).toBe('新 Agent 要做什么？');
    expect(chip()?.textContent).toBe('加入：产品讨论群');
    expect(verbTag()).toContain('新建 Agent');
  });

  it('in a chat it cannot join (a DM): the same question, no group chip', async () => {
    await act(async () => root.render(<TaskDispatchComposer chatId="dm-1" />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(placeholder()).toBe('新 Agent 要做什么？');
    expect(chip()).toBeNull();
  });

  it('a folder none of my sessions runs in is not shown as where the task starts', async () => {
    state.folders = [{ deviceId: 'mac', path: '/repo', agentIds: ['agent-gone'] }];
    await act(async () => root.render(<TaskDispatchComposer chatId="group-2" chatName="群" joinChat />));
    expect(host.querySelector<HTMLElement>('[data-chosen-place]')!.dataset.chosenPlace).toBe('');
    expect(host.querySelector<HTMLElement>('[data-composer-placeholder]')!.dataset.sendProject).toBe('');
  });
});
