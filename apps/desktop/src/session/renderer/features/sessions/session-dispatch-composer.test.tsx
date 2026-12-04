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
vi.mock('./new-session-composer', () => ({
  NewSessionComposer: ({ placeholder, verb, projectId }: { placeholder?: string | ((agent: string) => string); verb?: { tag: (agentId?: string) => React.ReactNode }; projectId?: string }) => (
    <div data-composer-placeholder={typeof placeholder === 'function' ? placeholder('Claude') : placeholder} data-send-project={projectId ?? ''}>{verb?.tag(undefined)}</div>
  ),
  ComposerEmptyHero: () => null,
}));
vi.mock('@renderer/features/sidebar/session-keyboard-nav', () => ({ focusSessionComposer: () => {} }));
vi.mock('./composer-tray', () => ({
  ComposerTray: ({ folderPicker, children }: { folderPicker?: React.ReactNode; children: React.ReactNode }) => (
    <div>
      <div data-tray-folder="">{folderPicker}</div>
      {children}
    </div>
  ),
}));
// The computer and folder pickers are the creation block's own (tested with the New Agent page): stand-ins here.
vi.mock('./composer-device-folder-pickers', () => ({
  ComposerDevicePicker: () => null,
  ComposerFolderPicker: () => null,
  composerDeviceIds: (local: string | null) => [local],
  useComposerFolderBrowse: () => ({ browsing: false, failed: false, clearFailed: () => {}, browse: async () => {}, pick: async () => {}, canBrowse: () => false }),
}));
vi.mock('./group-agent-folder', () => ({
  useGroupFolderMemory: () => ({ userId: 'tester', memory: { state: 'value', value: undefined, error: null } }),
  rememberGroupFolder: vi.fn(async () => ({})),
  retryGroupFolderMemory: vi.fn(),
}));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({ remoteHostsStore: { start: () => () => {} } }));
vi.mock('@renderer/features/projects/hooks/use-ensure-mounted', () => ({ useEnsureMounted: () => {} }));
// Where a task would go (what `machineComposerProps` hands the composer).
vi.mock('./use-machine-create-target', () => ({
  useMachineCreateContext: () => null,
  describeImplicitProjectFailure: () => null,
  machineComposerProps: (_context: unknown, props: { projectId?: string }) => ({ projectId: props.projectId }),
}));
vi.mock('@renderer/features/library/library-host', () => ({ machineLibraryHost: () => ({}) }));
vi.mock('./implicit-session-home-project', async () => {
  const { replica } = await import('@/lib/replica');
  return { implicitSessionHome: replica({ name: 'implicitSessionHome', scope: 'account', read: () => new Promise<string>(() => {}), fresh: Infinity }) };
});
vi.mock('@renderer/lib/components/agent-icon', () => ({ AgentIcon: () => null }));

const { SessionDispatchComposer } = await import('./session-dispatch-composer');
const { followRendererSession, queryClient } = await import('@/lib/replica');
const { platform } = await import('@/platform');
const { thisDeviceId } = await import('@/store/thisDevice');
// The account's cloud device list cannot be read (offline): which computer this is comes from the local host.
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
  await act(async () => root.unmount());
  host.remove();
});

const placeholder = () => host.querySelector<HTMLElement>('[data-composer-placeholder]')!.dataset.composerPlaceholder;
const chip = () => host.querySelector<HTMLElement>('[data-testid="composer-birth-group"]');
const verbTag = () => host.querySelector<HTMLElement>('[data-composer-placeholder]')!.textContent;

describe('SessionDispatchComposer copy', () => {
  it('in a group: asks 新智能体要做什么？ and the chip reads 加入：<群名>', async () => {
    await act(async () => root.render(<SessionDispatchComposer chatId="group-1" chatName="产品讨论群" joinChat />));
    expect(placeholder()).toBe('新 Agent 要做什么？');
    expect(chip()?.textContent).toBe('加入：产品讨论群');
    expect(verbTag()).toContain('新建 Agent');
  });

  it('in a chat it cannot join (a DM): the same question, no group chip', async () => {
    await act(async () => root.render(<SessionDispatchComposer chatId="dm-1" />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(placeholder()).toBe('新 Agent 要做什么？');
    expect(chip()).toBeNull();
  });
});
