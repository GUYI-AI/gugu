// @vitest-environment jsdom
// #4140 B3: a conversion that stopped after recording its project on the account (files not written, or the app
// restarted before the hand-off) keeps the sample and its draft; only a hand-off gives it way.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const dismiss = vi.hoisted(() => vi.fn());
vi.mock('@/lib/sampleProject', () => ({
  readSampleProject: async () => ({ version: 2, dismissed: false, projectId: 'project-1' }),
  subscribeSampleProject: () => () => {},
  dismissSampleProject: dismiss,
}));
vi.mock('@renderer/features/assistant/assistant-shell', () => ({ useAssistantShell: () => ({ ownerId: 'u1', ownerName: 'U', ownerAvatar: null }) }));

const { useSampleProject } = await import('./use-sample-project');

it('a project recorded on the account but never handed off still shows the sample, and nothing dismisses it', async () => {
  const seen: Array<{ shown: boolean; settled: boolean }> = [];
  function Probe() {
    const { shown, settled } = useSampleProject();
    seen.push({ shown, settled });
    return null;
  }
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => root.render(<Probe />));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(seen.at(-1)).toEqual({ shown: true, settled: true });
  expect(dismiss).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
