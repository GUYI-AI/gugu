// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A task's name is drawn locally: no host call stands between the 新建智能体 box and send. The host here is unreachable —
 * every rpc rejects with the message the live Beta showed when the new-agent page's name call failed and left send
 * greyed out with no reason.
 */
const io = vi.hoisted(() => ({
  settings: null as null | { autoGenerateName: boolean },
  hostCalls: [] as string[],
}));
vi.mock('@renderer/features/sessions/hooks/useSessionSettings', () => ({
  useSessionSettings: () => ({ settings: io.settings ? { state: 'value', value: io.settings, stale: false, error: null } : { state: 'unknown' }, reload: () => {} }),
}));
vi.mock('@renderer/lib/ipc', () => {
  const unreachable = (path: string): unknown => new Proxy(() => {}, {
    get: (_target, key) => unreachable(`${path}.${String(key)}`),
    apply: () => {
      io.hostCalls.push(path);
      return Promise.reject(new Error('无法连接会话页宿主。请确认宿主已启动，然后重新加载。'));
    },
  });
  return { rpc: unreachable('rpc') };
});

import { useCreateSessionState, type CreateSessionState } from './use-create-session-state';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let current: CreateSessionState | null = null;
function Probe({ require = false }: { require?: boolean }) {
  current = useCreateSessionState('project-1', 'workspace-1', undefined, { requireGeneratedName: require });
  return null;
}

let root: Root | null = null;
const render = async (node: React.ReactElement) => {
  await act(async () => { root!.render(node); });
};
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); });

beforeEach(() => {
  io.settings = null;
  io.hostCalls = [];
  root = createRoot(document.createElement('div'));
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

describe('useCreateSessionState — the task name', () => {
  it('names nothing while the setting is not read, and the name is pending meanwhile', async () => {
    await render(<Probe />);
    await settle();
    expect(current!.sessionName.isPending).toBe(true);
    expect(current!.isValid).toBe(false);
  });

  it('the 新建智能体 box (no name field) can send while the host cannot be reached: its name needs no host', async () => {
    io.settings = { autoGenerateName: false };
    await render(<Probe require />);
    await settle();
    expect(io.hostCalls).toEqual([]);
    expect(current!.sessionName.effectiveSessionName).toMatch(/^[a-z0-9]+(-[a-z0-9]+)+$/);
    expect(current!.sessionName.isPending).toBe(false);
    expect(current!.isValid).toBe(true);
  });

  it('draws the name once per box and keeps it across re-renders', async () => {
    io.settings = { autoGenerateName: true };
    await render(<Probe />);
    await settle();
    const name = current!.sessionName.effectiveSessionName;
    await render(<Probe />);
    await settle();
    expect(name).not.toBe('');
    expect(current!.sessionName.effectiveSessionName).toBe(name);
  });

  it('with the setting off and a name field, the name is left to fill', async () => {
    io.settings = { autoGenerateName: false };
    await render(<Probe />);
    await settle();
    expect(current!.sessionName.effectiveSessionName).toBe('');
    expect(current!.isValid).toBe(false);
  });
});
