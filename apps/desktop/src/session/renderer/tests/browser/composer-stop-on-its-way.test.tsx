import { createRoot, type Root } from 'react-dom/client';
import { observer } from 'mobx-react-lite';
import { runInAction } from 'mobx';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { ChatComposer, MessageProvider } from '@gugu/session-ui/react/components';
import { registerSessionLocaleResources, translateSessionMessage } from '@renderer/localization/locale-store';
import '@renderer/index.css';
import { until } from '../../../../../../../tests/support/awaitCondition';

Object.defineProperty(window, 'electronAPI', {
  configurable: true,
  value: { invoke: async () => [], eventOn: () => () => {}, eventSend: () => {}, getPathForFile: () => '' },
});
const { AcpChatStore } = await import('@renderer/features/sessions/acp/acp-chat-store');
await import('@renderer/lib/stores/app-state');
let root: Root | null = null;
let host: HTMLElement | null = null;
let store: InstanceType<typeof AcpChatStore> | null = null;

afterEach(() => {
  root?.unmount();
  host?.remove();
  store?.dispose();
  root = null;
  host = null;
  store = null;
});

describe('stop button follows the input from on its way to taken', () => {
  it('no stop while the input is on its way, a stop once its host took it; the observed composer follows each change', async () => {
    registerSessionLocaleResources();
    store = new AcpChatStore('stop-on-its-way', 'project');
    const current = store;
    const Composer = observer(() => {
      const a = current.affordances;
      return (
        <MessageProvider locale="zh-CN" translate={translateSessionMessage}>
          <ChatComposer isWorking={a.isWorking} canSubmit={a.canSubmit} onSubmit={() => {}} onSubmitWhileWorking={() => {}}
            onStop={a.canCancel ? () => {} : undefined} />
        </MessageProvider>
      );
    });
    host = document.createElement('div');
    host.className = 'emlight gugu-skin';
    document.body.appendChild(host);
    root = createRoot(host);
    root.render(<Composer />);
    const stop = () => document.querySelector(`button[aria-label="${translateSessionMessage('composer.stopGeneration')}"]`);
    const placeholder = () => document.body.innerText.includes(translateSessionMessage('composer.followUpPlaceholder'));
    await expect.element(page.getByRole('button', { name: translateSessionMessage('composer.sendMessage') })).toBeVisible();
    // pendingPrompt is solid-js state; the composer observes a mobx computed. The store's writers set it and bump
    // `transcriptRevision` (`_syncMessageCount`), as `_projectOrdinaryLifeInput` does: each change must reach the composer.
    const setDelivery = (state: 'sending' | 'waiting' | 'accepted') => runInAction(() => {
      current.chatState.session.setPendingPrompt({ id: 'p', text: 'hi', sentAt: 1, delivery: { state } });
      current._syncMessageCount();
    });
    for (const state of ['sending', 'waiting'] as const) {
      setDelivery(state);
      await until(`${state}: occupied (follow-up placeholder)`, placeholder);
      expect(stop(), `${state}: nothing runs for a stop to reach`).toBeNull();
    }
    setDelivery('accepted');
    await until('accepted: its turn is the agent\'s, a stop reaches it', () => stop() !== null);
  });
});
