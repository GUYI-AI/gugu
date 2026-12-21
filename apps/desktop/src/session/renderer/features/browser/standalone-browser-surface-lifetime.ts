import { createSelectStore, type SelectStore } from '@/lib/selectStore';
import { mountProjection, type ProjectionViewState } from '@/session/app-runtime/projection-view';
import type { ProjectionHost } from '@/session/app-runtime/projection-source';
import { events, rpc } from '@renderer/lib/ipc';
import { browserPageCrashedChannel, browserPageEventChannel, browserSessionAppPagePacketChannel } from '@shared/events/browserEvents';
import { BrowserPageHandle } from './browser-page-handle';

const START_TIMEOUT_MS = 30_000;
type Size = { width: number; height: number };
export type StandaloneSurfaceState = {
  viewport: Size; frame: Size | null; state: ProjectionViewState; error: unknown; install?: boolean; timedOut?: boolean;
  /** Chrome went away under this tab: the address it was at, to open again. */
  crashed?: { url: string };
};

/** This is a picture/input stream lifetime, not a second cache of device settings or page metadata. */
export function createStandaloneSurfaceState() {
  return createSelectStore<StandaloneSurfaceState>({ viewport: { width: 0, height: 0 }, frame: null, state: 'connecting', error: null });
}

/** Own the mount, watch and DOM observers together, including replies that arrive after a tab was hidden/unmounted. */
export function mountStandaloneBrowserSurface(options: {
  browserId: string; partition: string; initialUrl: string; visible: boolean;
  viewport: HTMLElement; picture: HTMLElement; changes: SelectStore<StandaloneSurfaceState>;
  onHandle(handle: BrowserPageHandle | null): void;
}) {
  const { browserId, viewport, picture, changes } = options;
  const handle = new BrowserPageHandle(browserId, viewport);
  let closed = false, mounted = false, visible = options.visible;
  let generation = 0;
  let watchId: string | null = null;
  let endWatch: (() => void) | undefined;
  let projection: Awaited<ReturnType<typeof mountProjection>> | undefined;
  let resizeTimer: ReturnType<typeof setTimeout>;
  const publish = (patch: Partial<StandaloneSurfaceState>) => {
    if (closed) return;
    changes.publish({ ...changes.get(), ...patch });
    changes.notify();
  };
  // The Chrome process may exist while its first picture is still waiting for a system dialog.
  // A visible tab has one deadline from mount through the first acknowledged frame.
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const endWait = () => { clearTimeout(deadline); deadline = undefined; };
  const beginWait = () => {
    if (closed || !visible || changes.get().install || deadline) return;
    deadline = setTimeout(() => {
      publish({ frame: null, state: 'closed', timedOut: true });
      close();
    }, START_TIMEOUT_MS);
  };
  publish({ frame: null, state: 'connecting', error: null, timedOut: false, install: false, crashed: undefined });
  const fail = (error: unknown) => {
    endWait();
    publish({ error, state: 'closed' });
  };
  const measureViewport = () => {
    const { width, height } = viewport.getBoundingClientRect();
    publish({ viewport: { width, height } });
    if (width < 100 || height < 100 || width > 8000 || height > 8000) return;
    return { width: Math.round(width), height: Math.round(height), scale: Math.min(2, Math.max(1, viewport.ownerDocument.defaultView?.devicePixelRatio || 1)) };
  };
  const resize = (previous?: ReturnType<typeof measureViewport>) => {
    const size = measureViewport();
    if (watchId && size && (size.width !== previous?.width || size.height !== previous?.height || size.scale !== previous?.scale)) {
      void rpc.browser.controlTaskPage({ watchId, control: { action: 'resize', ...size } }).catch(fail);
    }
  };
  const stopProjection = () => {
    endWait();
    generation += 1;
    endWatch?.();
    endWatch = undefined;
    watchId = null;
    const previous = projection;
    projection = undefined;
    void previous?.close().catch(fail);
  };
  const showProjection = () => {
    beginWait();
    if (!mounted || !visible || closed) return;
    const current = ++generation;
    const active = () => !closed && current === generation;
    // The projection owns DOM nodes before watch resolves. Release them even if Chrome
    // never answers the first resize, and let unwatch retire the outstanding host watch.
    const stopped = Promise.withResolvers<void>();
    endWatch = stopped.resolve;
    const host: ProjectionHost = {
      projection: {
        watch: async ({ watchId: id }) => {
          if (!active()) return;
          const initialViewport = measureViewport();
          await Promise.race([rpc.browser.watchBrowserPage({ browserId, watchId: id, viewport: initialViewport }), stopped.promise]);
          if (active()) { watchId = id; resize(initialViewport); }
        },
        unwatch: ({ watchId: id }) => rpc.browser.unwatchTaskPage(id).then(() => undefined),
        send: ({ watchId: id, packet }) => rpc.browser.sendTaskPage({ watchId: id, packet }),
        create: () => Promise.reject(new Error('This browser page is already open')),
        publish: () => Promise.reject(new Error('This browser page is already open')),
        close: () => Promise.resolve(), closed: () => Promise.resolve(), inputResult: () => Promise.resolve(),
      },
      onProjection: listener => events.on(browserSessionAppPagePacketChannel, ({ watchId: id, packet }) => listener(id, packet)),
    };
    publish({ state: 'connecting', error: null });
    void mountProjection(host, picture, `standalone:${browserId}`, {
      decorations: true,
      // The page shows the pinyin being composed, as the built-in browser did; Chrome commits it on the final text.
      composition: true,
      contextMenu: point => {
        const id = watchId;
        if (active() && id) void rpc.browser.showBrowserContextMenu({ watchId: id, point }).catch(() => {});
      },
      state: state => {
        if (!active()) return;
        if (state === 'connecting') beginWait();
        else endWait();
        // A refused input's message stays until the page shows a picture again, not for the rest of the tab's life.
        publish(state === 'live' ? { state, error: null } : { state });
      },
      painted: frame => { if (active()) publish({ frame }); },
      error: error => { if (active()) fail(error); },
    }).then(view => {
      if (!active()) void view.close().catch(fail);
      else projection = view;
    }, error => { if (active()) fail(error); });
  };
  let lastUrl = options.initialUrl;
  const off = events.on(browserPageEventChannel, event => {
    if (event.browserId !== browserId) return;
    if (event.state.url) lastUrl = event.state.url;
    handle.apply(event);
    if (event.type === 'reconnected') { stopProjection(); showProjection(); }
  });
  const offCrash = events.on(browserPageCrashedChannel, event => {
    if (event.browserId !== browserId || closed) return;
    endWait();
    publish({ frame: null, state: 'closed', crashed: { url: lastUrl } });
    close();
  });
  const observer = new ResizeObserver(() => { clearTimeout(resizeTimer); resizeTimer = setTimeout(resize, 120); });
  observer.observe(viewport);
  resize();
  beginWait();
  void rpc.browser.mountPage({ browserId, partition: options.partition, url: options.initialUrl, windowName: viewport.ownerDocument.defaultView?.name ?? '' }).then(result => {
    if (closed) return;
    if (!result.success) {
      if (result.error === 'install-chrome') { endWait(); publish({ install: true }); return; }
      throw new Error(result.error);
    }
    handle.mounted(result);
    mounted = true;
    options.onHandle(handle);
    showProjection();
  }).catch(fail);
  function close() {
    if (closed) return;
    closed = true;
    stopProjection();
    observer.disconnect();
    clearTimeout(resizeTimer);
    off();
    offCrash();
    options.onHandle(null);
  }
  return {
    setVisible(next: boolean) {
      if (closed || visible === next) return;
      visible = next;
      stopProjection();
      if (visible) showProjection();
    },
    close,
  };
}
