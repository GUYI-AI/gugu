// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatContext, ChatState, ChatView, ChatViewOptions } from '@gugu/session-chat-ui';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { ChatTranscript } from './chat-transcript';

const fixture = vi.hoisted(() => ({
  createChatView: vi.fn<(options: ChatViewOptions) => ChatView>(),
  subscribeClear: vi.fn<(uri: string | undefined, apply: (floor: string | null) => void) => () => void>(),
}));
vi.mock('@gugu/session-chat-ui', () => ({ createChatView: fixture.createChatView }));
vi.mock('@/lib/nativeConversationHistoryClear', () => ({ subscribeNativeConversationHistoryClear: fixture.subscribeClear }));
vi.mock('@/components/ui/Tooltip', () => ({
  Hint: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/components/chat/FailedSendStatus', () => ({
  FailedSendStatus: ({ label, onRetry, onDiscard }: { label: string; onRetry?: () => void; onDiscard?: () => void }) =>
    <div aria-label={label}>{onRetry && <button onClick={onRetry}>Retry</button>}{onDiscard && <button onClick={onDiscard}>Discard</button>}</div>,
}));

const layoutContext: Pick<ChatContext, 'setLayout'> = { setLayout: vi.fn() };
const context = layoutContext as ChatContext;
function state(uri: string): ChatState {
  const transcript: Pick<ChatState['transcript'], 'setHistoryFloor'> = { setHistoryFloor: vi.fn() };
  const model: Pick<ChatState, 'uri' | 'transcript'> = { uri, transcript: transcript as ChatState['transcript'] };
  return model as ChatState;
}
const viewMethods: Pick<ChatView, 'setShown' | 'setModel' | 'setContentPadding' | 'setCommands' | 'dispose'> = {
  setShown: vi.fn(),
  setModel: vi.fn(),
  setContentPadding: vi.fn(),
  setCommands: vi.fn(),
  dispose: vi.fn(),
};
const view = viewMethods as ChatView;
function currentOptions(): ChatViewOptions {
  const call = fixture.createChatView.mock.lastCall;
  if (!call) throw new Error('Expected the transcript view to be created');
  return call[0];
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  fixture.createChatView.mockReturnValue(view);
  fixture.subscribeClear.mockImplementation(() => vi.fn());
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it('uses the latest model, visibility and callbacks when the view first loads', async () => {
  const first = state('first');
  const second = state('second');
  const firstReady = vi.fn();
  const secondReady = vi.fn();
  const reachStart = vi.fn();
  await act(async () => {
    flushSync(() => root.render(<SurfaceShownContext.Provider value={true}>
      <ChatTranscript context={context} state={first} onReady={firstReady} />
    </SurfaceShownContext.Provider>));
    expect(fixture.createChatView).not.toHaveBeenCalled();
    flushSync(() => root.render(<SurfaceShownContext.Provider value={false}>
      <ChatTranscript context={context} state={second} onReady={secondReady} onReachStart={reachStart} />
    </SurfaceShownContext.Provider>));
  });

  expect(fixture.createChatView).toHaveBeenCalledTimes(1);
  expect(currentOptions()).toMatchObject({ state: second, shown: false });
  currentOptions().onReachStart?.();
  currentOptions().onViewMounted?.(view);
  expect(reachStart).toHaveBeenCalledTimes(1);
  expect(secondReady).toHaveBeenCalledExactlyOnceWith(view);
  expect(firstReady).not.toHaveBeenCalled();
});

it('retains the view across a model swap and disposes it before telling the latest caller', async () => {
  const first = state('first');
  const second = state('second');
  const firstDispose = vi.fn();
  const secondDispose = vi.fn();
  const oldReach = vi.fn();
  const latestReach = vi.fn();
  const initialClear = vi.fn();
  fixture.subscribeClear.mockReturnValueOnce(initialClear);
  await act(async () => root.render(<ChatTranscript context={context} state={first} padTop={8}
    onDisposed={firstDispose} onReachStart={oldReach} />));
  const mounted = currentOptions();

  await act(async () => root.render(<ChatTranscript context={context} state={second} padTop={32}
    onDisposed={secondDispose} onReachStart={latestReach} />));
  expect(fixture.createChatView).toHaveBeenCalledTimes(1);
  expect(view.setModel).toHaveBeenLastCalledWith(second);
  expect(view.setContentPadding).toHaveBeenLastCalledWith({ top: 32 });
  expect(initialClear).toHaveBeenCalledTimes(1);
  expect(fixture.subscribeClear).toHaveBeenLastCalledWith('second', expect.any(Function));
  fixture.subscribeClear.mock.lastCall?.[1]('2026-11-14T00:00:00Z');
  expect(second.transcript.setHistoryFloor).toHaveBeenCalledExactlyOnceWith('2026-11-14T00:00:00Z');
  mounted.onReachStart?.();
  expect(latestReach).toHaveBeenCalledTimes(1);
  expect(oldReach).not.toHaveBeenCalled();

  await act(async () => root.render(null));
  expect(view.dispose).toHaveBeenCalledTimes(1);
  expect(secondDispose).toHaveBeenCalledTimes(1);
  expect(view.dispose).toHaveBeenCalledBefore(secondDispose);
  expect(firstDispose).not.toHaveBeenCalled();
});

it('removes the row portals and routes failure actions through the latest commands', async () => {
  const model = state('transcript');
  const firstRetry = vi.fn();
  const retry = vi.fn();
  const discard = vi.fn();
  await act(async () => root.render(<ChatTranscript context={context} state={model} commands={{ onRetrySend: firstRetry }} />));
  const { commands } = currentOptions();
  const tooltipRoot = document.createElement('div');
  const failureRoot = document.createElement('div');
  host.append(tooltipRoot, failureRoot);

  const disposers: Array<void | (() => void)> = [];
  await act(async () => {
    disposers.push(
      commands?.onTooltipMount?.({ root: tooltipRoot, text: 'Destination chat' }),
      commands?.onInputSendFailureMount?.({ root: failureRoot, itemId: 'failed-item', error: 'Network unavailable', retryable: true }),
    );
  });
  expect(tooltipRoot.textContent).toBe('Destination chat');
  expect(failureRoot.querySelector('[aria-label]')?.getAttribute('aria-label')).toContain('Network unavailable');
  await act(async () => root.render(<ChatTranscript context={context} state={model} commands={{ onRetrySend: retry, onDiscardSend: discard }} />));
  await act(async () => {
    for (const button of failureRoot.querySelectorAll('button')) button.click();
  });
  expect(retry).toHaveBeenCalledExactlyOnceWith('failed-item');
  expect(discard).toHaveBeenCalledExactlyOnceWith('failed-item');
  expect(firstRetry).not.toHaveBeenCalled();

  await act(async () => { for (const dispose of disposers) dispose?.(); });
  expect(tooltipRoot.childElementCount).toBe(0);
  expect(failureRoot.childElementCount).toBe(0);
});

it('shows publication refusal as a reason-only failure, leaving accepted input commands untouched', async () => {
  const retry = vi.fn(), discard = vi.fn();
  await act(async () => root.render(<ChatTranscript context={context} state={state('publication')}
    commands={{ onRetrySend: retry, onDiscardSend: discard }} />));
  const failureRoot = host.appendChild(document.createElement('div'));
  await act(async () => { currentOptions().commands?.onInputSendFailureMount?.({ root: failureRoot,
    itemId: 'accepted-input', error: 'native_conversation_publication_denied', retryable: false, discardable: false }); });
  expect(failureRoot.textContent).not.toContain('native_conversation_publication_denied');
  expect(failureRoot.querySelector('button')).toBeNull();
  expect(retry).not.toHaveBeenCalled(); expect(discard).not.toHaveBeenCalled();
});
