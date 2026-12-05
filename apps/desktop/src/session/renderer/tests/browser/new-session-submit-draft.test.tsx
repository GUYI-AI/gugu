import { ChatComposer, type ComposerAttachment, type PromptEditorRef } from '@gugu/session-ui/react/components';
import { act, useEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { useCreateSessionCallback } from '@renderer/features/sessions/create-session-modal/use-create-session-callback';
import { CreateDeliveryError } from '@renderer/features/sessions/create-session-modal/create-delivery-error';
import type { CreateSessionState } from '@renderer/features/sessions/create-session-modal/use-create-session-state';
import type { InitialSessionState } from '@renderer/features/sessions/session-config/initial-session-section';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { NoticeHost } from '@/components/NoticeHost';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@renderer/index.css';

const mocks = vi.hoisted(() => ({ create: vi.fn(), place: vi.fn(), send: vi.fn(), navigate: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('@renderer/features/sessions/stores/session-selectors', async original => ({
  ...(await original<object>()),
  getSessionManagerStore: () => ({ createSession: mocks.create }), getSessionPageStore: () => ({ workspaceId: 'workspace' }), asProvisioned: (value: unknown) => value, sessionViewKind: () => 'ready',
}));
vi.mock('@renderer/lib/ipc', async original => ({ ...(await original<object>()), rpc: { sessions: { sendMessage: mocks.send } }, rpcOn: () => ({}) }));
vi.mock('@renderer/lib/shell-port', async original => ({ ...(await original<object>()), shellPort: () => ({ ensureAgentAddress: async () => ({ chatId: 'agent-dm' }) }) }));
vi.mock('@/lib/sessionPublication', async original => ({ ...(await original<object>()), getRendererSession: () => ({ user: { id: 'owner' } }) }));
vi.mock('@renderer/utils/logger', async original => ({ ...(await original<object>()), log: { warn: mocks.warn, error: mocks.error, info: () => {}, debug: () => {} } }));
vi.mock('@renderer/lib/hooks/use-toast', async original => ({ ...(await original<object>()), toast: vi.fn() }));

const ref = { itemId: '5b0f4a8e-2c1d-4e6f-9a3b-7c8d9e0f1a2b', name: 'brief.txt' };
const creation = { isValid: true, linkedType: null, linkedIssue: null, sessionName: { effectiveSessionName: 'task' }, workspaceConfig: { resolvedConfig: { version: '2' } } } as unknown as CreateSessionState;

function Harness() {
  const [prompt, setPrompt] = useState('');
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([{ id: 'file', name: ref.name, kind: 'file' }]);
  const [attachmentEditSeq, setEditSeq] = useState(0);
  const editor = useRef<PromptEditorRef | null>(null);
  const initial = {
    prompt, setPrompt, attachments, attachmentEditSeq, provider: 'codex', providerError: null, permissionMode: 'full-access',
    sessionView: 'general', sessionpage: { acp: { identity: 'addressable', messageTransport: 'router' } },
    promptCapability: { kind: 'none', startupDelivery: 'startup-prompt' },
    placeAttachments: mocks.place, pendingAttachmentFiles: () => [], dropAttachment: () => {},
    rememberStartedConfiguration: async () => {},
  } as unknown as InitialSessionState;
  const { handleCreateSession, canCreate, deliveryError } = useCreateSessionCallback({
    selectedProjectId: 'project-1', state: creation, initialSession: initial, navigate: mocks.navigate, onClose: () => {},
  });
  useEffect(() => {
    if (editor.current?.getText() !== prompt) editor.current?.setText(prompt);
  }, [prompt]);
  return <>
    <NoticeHost />
    <ChatComposer editorOptions={{ clearOnSubmit: false }} editorApiRef={editor} onInputChange={setPrompt}
      onSubmit={handleCreateSession} canSubmit={canCreate} attachments={attachments}
      onAttachmentsChange={next => { setAttachments(next); setEditSeq(seq => seq + 1); }} />
    <CreateDeliveryError failure={deliveryError} />
  </>;
}

let root: Root;
let container: HTMLDivElement;
beforeEach(async () => {
  vi.clearAllMocks();
  mocks.create.mockImplementation(async (_params: unknown, options?: { onOptimistic?: () => void }) => { options?.onOptimistic?.(); });
  mocks.place.mockResolvedValue([ref]);
  mocks.send.mockResolvedValue({ id: 'sent', status: 'queued' });
  machineRegistry.register('host', ['project-1']);
  await page.viewport(900, 700);
  container = document.createElement('div');
  container.className = 'emlight gugu-skin';
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<SessionLocalizationProvider><Harness /></SessionLocalizationProvider>));
  await page.getByTestId('prompt-editor').click();
  await userEvent.keyboard('keep this draft');
});
afterEach(() => { act(() => root.unmount()); container.remove(); machineRegistry.forgetMachine('host'); });
const text = () => container.querySelector('[data-testid="prompt-editor"]')?.textContent;

it.each(['Enter', 'button'])('a file that does not go in after %s: the words and chip stay, the error is shown, and sending again sends into the same task', async method => {
  mocks.place.mockResolvedValueOnce(null);
  if (method === 'Enter') await userEvent.keyboard('{Enter}');
  else await page.getByRole('button', { name: translateSessionMessage('composer.sendMessage'), exact: true }).click();
  await until('the failure is shown', () => document.querySelector('[data-notice-key]') !== null);
  expect(text()).toBe('keep this draft');
  expect(container.textContent).toContain('brief.txt');
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(mocks.create.mock.calls[0]?.[0].sessionConfig.initialSession).not.toHaveProperty('initialQueue');
  expect(mocks.send).not.toHaveBeenCalled();
  await page.getByTestId('prompt-editor').click();
  await userEvent.keyboard('{Enter}');
  await until('the first turn is sent with its file', () => mocks.send.mock.calls.length === 1);
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(mocks.send.mock.calls[0]?.[0]).toMatchObject({ text: `keep this draft\n\n[brief.txt](gugu-file://${ref.itemId})` });
});

it('navigates immediately and retains the pending draft while a slow creation finishes', async () => {
  let finish!: () => void;
  mocks.create.mockImplementationOnce((_params: unknown, options?: { onOptimistic?: () => void }) => {
    options?.onOptimistic?.();
    return new Promise<void>(resolve => { finish = resolve; });
  });
  await userEvent.keyboard('{Enter}');
  await until('creation has started', () => mocks.create.mock.calls.length === 1);
  expect(mocks.navigate).toHaveBeenCalledOnce();
  expect(text()).toBe('keep this draft');
  await expect.element(page.getByRole('button', { name: translateSessionMessage('composer.sendMessage'), exact: true })).toBeDisabled();
  await act(async () => finish());
  await until('creation finishes', () => text() === '');
  await act(async () => {});
  expect(text()).toBe('');
  expect(mocks.navigate).toHaveBeenCalledOnce();
});
