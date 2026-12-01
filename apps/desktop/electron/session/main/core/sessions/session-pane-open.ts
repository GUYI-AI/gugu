import { randomUUID } from 'node:crypto';
import type { SessionPaneTabsResult } from '@gugu/session-core/session-record/contract';
import { events } from '@main/lib/events';
import {
  sessionManageTabsResultChannel,
  sessionOpenExtensionInPaneChannel,
  sessionOpenExtensionInPaneResultChannel,
  sessionOpenFileInPaneResultChannel,
} from '@shared/events/appEvents';

/**
 * The open and tab-management acknowledgements share their live pane metadata.
 * (`EventDefinition` itself is not exported from the shared events module.)
 */
type PaneOpenAckChannel = typeof sessionOpenFileInPaneResultChannel | typeof sessionManageTabsResultChannel;

/**
 * Ask the resident task renderer to open something and wait for it to say whether it did.
 *
 * ❌ 不能把「事件已发出」当成功 —— 这条纪律三个目标共用，所以样板也共用一份：第三个目标
 * 进来时才发现它已经被抄了两遍，再抄第三遍就是让同一条纪律有三处可以各自失效。
 */
export async function requestPaneOpen(
  ackChannel: PaneOpenAckChannel,
  what: string,
  emit: (requestId: string) => void,
  signal?: AbortSignal,
  timeoutMs: number | null = 10_000,
): Promise<SessionPaneTabsResult & { openedWith?: string | null; browserId?: string; created?: boolean }> {
  const requestId = randomUUID();
  return await new Promise<SessionPaneTabsResult & { openedWith?: string | null; browserId?: string; created?: boolean }>((resolve, reject) => {
    let dispose = () => {};
    const finish = (complete: () => void) => {
      if (timer) clearTimeout(timer);
      dispose();
      signal?.removeEventListener('abort', abort);
      complete();
    };
    const abort = () => finish(() => reject(signal?.reason));
    dispose = events.on(ackChannel, (result) => {
      if (result.requestId !== requestId) return;
      finish(() =>
        result.success
          ? resolve({ ...result })
          : reject(new Error(result.error || `renderer could not open the ${what}`)),
      );
    });
    const timer = timeoutMs === null ? null : setTimeout(
      () => finish(() => reject(new Error(`timed out waiting for the session pane to open the ${what}`))),
      timeoutMs,
    );
    timer?.unref?.();
    signal?.addEventListener('abort', abort, { once: true });
    emit(requestId);
  });
}

/**
 * #6387 Bring an extension tab on screen because the person asked from outside the task
 * page — they clicked the extension's banner or a `gugu://ext/…` link. Navigates to the
 * task and reuses a tab of that kind already open there; resolves once the renderer
 * says the tab is showing, so a caller can hand the tab what the click was about.
 */
export async function revealExtensionTabInSession(target: {
  projectId: string;
  sessionId: string;
  tabKind: string;
  tabId?: string;
}): Promise<void> {
  await requestPaneOpen(sessionOpenExtensionInPaneResultChannel, 'App tab', (requestId) => {
    events.emit(sessionOpenExtensionInPaneChannel, {
      requestId,
      projectId: target.projectId,
      sessionId: target.sessionId,
      tabKind: target.tabKind,
      intent: 'pinned',
      reveal: true,
      ...(target.tabId ? { tabId: target.tabId } : {}),
    });
  });
}
