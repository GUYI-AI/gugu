import { BrowserPictureFrame } from './browser-picture-frame';
import { useBrowserAnnotations } from './browser-annotations';
import { observer } from 'mobx-react-lite';
import { useContext, useEffect, useRef, useState } from 'react';
import { getLocaleSnapshot } from '@/i18n';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import type { ResolvedTab, TabContentProps } from '@renderer/features/tabs/core/tab-provider';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { machineUnavailableReason } from '@renderer/features/remote-hosts/connection-status';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { events, rpc } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';
import { browserSessionAppPagePacketChannel, browserSessionAppPageStateChannel } from '@shared/events/browserEvents';
import { browserPageActionCaption } from '@shared/browser-page-feedback';
import type { SessionAppPageControl } from '@shared/browser-session-app-page';
import type { ProjectionHost } from '@/session/app-runtime/projection-source';
import { mountProjection, type ProjectionViewState } from '@/session/app-runtime/projection-view';
import { RETAINED_SURFACE_HIDDEN_STYLE } from '@/lib/retainedSurface';
import { BrowserToolbar } from './browser-toolbar';
import type { SessionAppPageResource } from './session-app-page-tab';

/**
 * The task page's picture fills the tab, as the page itself does on the computer it is on: the shared projection view
 * (picture, pointer, keys, IME text), fed over this computer's connection to that machine (`rpc.browser.watchTaskPage`).
 */
function sessionAppPageHost(deviceId: string, sessionId: string, watching: { asked(watchId: string): void; answered(watchId: string): void }): ProjectionHost {
  return {
    projection: {
      watch: ({ watchId }) => {
        watching.asked(watchId);
        return rpc.browser.watchTaskPage({ watchId, deviceId, sessionId }).then(() => watching.answered(watchId));
      },
      unwatch: ({ watchId }) => rpc.browser.unwatchTaskPage(watchId).then(() => undefined),
      send: ({ watchId, packet }) => rpc.browser.sendTaskPage({ watchId, packet }),
      create: () => Promise.reject(new Error('A task page is only watched here')),
      publish: () => Promise.reject(new Error('A task page is only watched here')),
      close: () => Promise.resolve(),
      closed: () => Promise.resolve(),
      inputResult: () => Promise.resolve(),
    },
    onProjection: (handler) => events.on(browserSessionAppPagePacketChannel, ({ watchId, packet }) => handler(watchId, packet)),
  };
}

/** Back, forward and reload as this computer's browser has them on its keyboard. */
function browserShortcut(event: KeyboardEvent): 'back' | 'forward' | 'reload' | null {
  const mac = navigator.platform.startsWith('Mac');
  const only = (held: boolean) => held && !event.shiftKey;
  if (event.key === 'F5' || (only(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey && event.key.toLowerCase() === 'r')) return 'reload';
  // On a Mac Option with an arrow moves by word in a field, so history is on Command with the brackets.
  const back = mac ? only(event.metaKey) && event.key === '[' : only(event.altKey) && !event.ctrlKey && event.key === 'ArrowLeft';
  const forward = mac ? only(event.metaKey) && event.key === ']' : only(event.altKey) && !event.ctrlKey && event.key === 'ArrowRight';
  return back ? 'back' : forward ? 'forward' : null;
}

/**
 * The same tab as a page on this computer: the browser toolbar on top (back, forward, reload, address), the page filling
 * the rest. The page there lays out to this tab's size, so its picture fills it as the page itself would.
 */
const SessionAppPageScreen = observer(function SessionAppPageScreen({ resource, visible }: { resource: SessionAppPageResource; visible: boolean }) {
  const { translate } = useSessionMessages();
  const root = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [pictureSize, setPictureSize] = useState({ width: 0, height: 0 });
  const [frame, setFrame] = useState<{ width: number; height: number } | null>(null);
  const [state, setState] = useState<ProjectionViewState>('connecting');
  const [watchId, setWatchId] = useState<string | null>(null);
  // A machine that has gone sends nothing more, not even that its page is gone: ask the connection, as the small window does.
  const connection = remoteHostsStore.connectionState(resource.deviceId);
  const connected = connection === 'connected';
  // Watched only while on screen and connected: a hidden tab costs that machine nothing, and a picture from a machine
  // that has gone would pass for the page as it is.
  useEffect(() => {
    if (!visible || !connected || !root.current) return;
    let mounted: Awaited<ReturnType<typeof mountProjection>> | null = null;
    let gone = false;
    setState('connecting');
    // The toolbar follows the watch this tab opened. Its first state can come before the answer: listen from the ask.
    let current: string | null = null;
    const host = sessionAppPageHost(resource.deviceId, resource.sessionId, {
      asked: (id) => { current = id; },
      answered: (id) => { if (!gone && current === id) setWatchId(id); },
    });
    const offState = events.on(browserSessionAppPageStateChannel, ({ watchId: id, state: page }) => {
      if (id === current) resource.setPage(page);
    });
    void mountProjection(host, root.current, `${resource.deviceId}:${resource.sessionId}`, {
      decorations: (page, phase) => browserPageActionCaption(getLocaleSnapshot().resolvedLocale, page, phase),
      touch: 'page',
      // The browser's own keys press this tab's toolbar, as they would a page's on this computer.
      shortcut: (event) => {
        const action = browserShortcut(event);
        const id = current;
        return action && id ? () => { void rpc.browser.controlTaskPage({ watchId: id, control: { action } })
          .catch((error: unknown) => log.warn('[task-page] control failed', { watchId: id, action, error })); } : null;
      },
      state: (next) => { if (!gone) setState(next); },
      painted: (next) => { if (!gone) setFrame(next); },
    }).then((view) => { if (gone) void view.close(); else mounted = view; }, () => { if (!gone) setState('closed'); });
    return () => { gone = true; offState(); setWatchId(null); void mounted?.close(); };
  }, [resource, visible, connected]);

  const control = (next: SessionAppPageControl) => {
    if (watchId) void rpc.browser.controlTaskPage({ watchId, control: next })
      .catch((error: unknown) => log.warn('[task-page] control failed', { watchId, action: next.action, error }));
  };
  // The page there takes this tab's size (CSS pixels, at this screen's density, as a page here would), told again each
  // time the picture is back: a computer that started again holds nothing of what it was told.
  const live = state === 'live' || state === 'input-paused';
  useEffect(() => {
    const element = viewport.current;
    if (!watchId || !element) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const resize = () => {
      const { width, height } = element.getBoundingClientRect();
      setPictureSize({ width, height });
      if (width < 100 || height < 100) return;
      void rpc.browser.controlTaskPage({ watchId, control: { action: 'resize', width: Math.round(width), height: Math.round(height),
        scale: Math.min(2, Math.max(1, window.devicePixelRatio || 1)) } }).catch((error: unknown) => log.warn('[task-page] resize failed', { watchId, error }));
    };
    const observer = new ResizeObserver(() => { if (timer) clearTimeout(timer); timer = setTimeout(resize, 120); });
    observer.observe(element);
    resize();
    return () => { observer.disconnect(); if (timer) clearTimeout(timer); };
  }, [watchId, live]);

  const annotations = useBrowserAnnotations({ conversation: { kind: 'session', sessionId: resource.sessionId }, browserId: `task-page:${resource.deviceId}:${resource.sessionId}`, visible, available: !!watchId && state === 'live',
    inspect: async (query, capture) => {
      if (!watchId) throw new Error('This page is not watched');
      const result = await rpc.browser.controlTaskPage({ watchId, control: { action: 'annotate', query, capture } });
      if (!result.inspection) throw new Error('The page annotation could not be read');
      return result.inspection;
    } });
  const session = resource.session;
  return (
    <div className="flex h-full min-h-0 flex-col bg-tab-face">
      {session && (
        <BrowserToolbar
          session={session}
          adapter={null}
          remote
          annotationAction={annotations.toolbar}
          onNavigate={(url) => { control({ action: 'navigate', url }); return true; }}
          onGoBack={() => control({ action: 'back' })}
          onGoForward={() => control({ action: 'forward' })}
          onReload={() => control({ action: session.isLoading ? 'stop' : 'reload' })}
          onForceReload={() => control({ action: 'reload' })}
        />
      )}
      <div ref={viewport} data-theme="light" className="emlight relative min-h-0 flex-1 bg-background text-foreground">
        <BrowserPictureFrame viewport={pictureSize} frame={frame}>
          <div ref={root} className="absolute inset-0" />
          {annotations.overlay}
        </BrowserPictureFrame>
        {(!connected || (state !== 'live' && state !== 'input-paused')) && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-foreground-muted">
            {!connected
              ? machineUnavailableReason(connection, remoteHostsStore.device(resource.deviceId)?.label ?? null, translate)
              : translate(state === 'closed' ? 'browser.sessionUnavailable' : 'browser.preparingSession')}
          </div>
        )}
      </div>
    </div>
  );
});

export const TabContent = observer(function SessionAppPageTabContent({ host }: TabContentProps) {
  const pageActive = useContext(SurfaceShownContext);
  const tabs = host.resolvedTabs.filter((t): t is ResolvedTab<SessionAppPageResource> => t.kind === 'task-page');
  return (
    <>
      {tabs.map((tab) => (
        <div key={tab.tabId} className="absolute" style={tab.isActive ? { inset: 0 } : RETAINED_SURFACE_HIDDEN_STYLE} data-pane-tab={tab.tabId}>
          <SessionAppPageScreen resource={tab.resource} visible={tab.isActive && pageActive} />
        </div>
      ))}
    </>
  );
});
