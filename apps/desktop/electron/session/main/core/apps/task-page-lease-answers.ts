// The window's half of @@@task-page-lease-window: it leases the page to one of its account process's Apps.
import { windowResources } from '../window-resource';
import type { LeaseEvent, Opened, Send, TaskPage, TaskPageLeaseRequest } from './task-page-lease-window';

const lentPages = windowResources<TaskPage, LeaseEvent>('The task page lease ended', async ({ appId, sessionId, browserId }, { id, signal, say }) => {
  const { appSessionAppPages, desktopTaskPage } = await import('./session-app-page-host');
  const native = await desktopTaskPage(sessionId, browserId);
  // The App's own page asks for it by the id its program was given.
  const unhold = appSessionAppPages.hold({ id, extensionId: appId, sessionId, access: { signal }, native, closed: false });
  let offMessage: (() => void) | undefined;
  const offClose = native.protocol.onClose(reason => say({ type: 'closed', reason }));
  const offPresentation = native.onPresentation?.(value => say({ type: 'presentation', value }));
  return {
    value: { title: native.title, url: native.url, presentation: native.presentation?.() ?? null } satisfies Opened,
    methods: {
      listen() {
        offMessage ??= native.protocol.onMessage((method, params, frame) =>
          say({ type: 'message', method, params, ...(frame === undefined ? {} : { sessionId: frame }) }));
      },
      send: ({ maintain, method, params, frame }: Send, call: AbortSignal) => {
        const { protocol } = native;
        return (maintain ? protocol.maintain!.bind(protocol) : protocol.send.bind(protocol))(method, params, frame, call);
      },
      active: (active: boolean) => native.setActive(active),
      cleanup: () => native.cleanup?.(),
    },
    async close() {
      unhold(); offMessage?.(); offPresentation?.();
      try { await native.cleanup?.(); }
      finally {
        offClose();
        native.protocol.close('The task page lease ended');
        native.release();
      }
    },
  };
});

/** In the window: what its account's process asks of a page leased to one of its Apps. */
export const answerTaskPageLeaseRequest = (request: TaskPageLeaseRequest, account: string) => lentPages(request, account);
