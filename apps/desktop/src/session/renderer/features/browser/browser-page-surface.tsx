import { useReducer, useEffect, useMemo, useRef } from 'react';
import { useSelect } from '@/lib/selectStore';
import { messageForUser } from '@/lib/userFacingError';
import { Button } from '@renderer/lib/ui/button';
import { rpc } from '@renderer/lib/ipc';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { BrowserKernelSettingsConnected } from '../settings/components/BrowserKernelSettingsConnected';
import { BrowserPageHandle } from './browser-page-handle';
import { BrowserPictureFrame } from './browser-picture-frame';
import { createStandaloneSurfaceState, mountStandaloneBrowserSurface } from './standalone-browser-surface-lifetime';

/** The normal tab toolbar stays intact; its page uses the shared picture/input stream. */
export function BrowserPageSurface({ browserId, partition, initialUrl, visible, covered, onHandle, onAttention }: {
  browserId: string; partition: string; initialUrl: string; visible: boolean; covered?: boolean;
  onHandle(handle: BrowserPageHandle | null): void;
  /** True while the surface shows something the person must see or answer (timeout, error, crash); a cover steps aside.
   * Not for the Chrome install prompt: the start page needs no Chrome, so it stays until the person opens a web page. */
  onAttention?(needed: boolean): void;
}) {
  const [generation, retry] = useReducer(value => value + 1, 0);
  const viewport = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const onHandleRef = useRef(onHandle);
  onHandleRef.current = onHandle;
  const initial = useRef(initialUrl);
  const visibleRef = useRef(visible && !covered);
  visibleRef.current = visible && !covered;
  const lifetime = useRef<ReturnType<typeof mountStandaloneBrowserSurface> | null>(null);
  const changes = useMemo(() => createStandaloneSurfaceState(), [browserId, partition, generation]);
  const view = useSelect(changes, value => value);
  const { translate } = useSessionMessages();
  const attention = view.timedOut || view.error != null || !!view.crashed;
  // Open the page again through the same mount as a new tab, at the address it was at.
  const reopen = () => { if (view.crashed) initial.current = view.crashed.url; retry(); };
  const onAttentionRef = useRef(onAttention);
  onAttentionRef.current = onAttention;
  useEffect(() => { onAttentionRef.current?.(attention); }, [attention]);
  useEffect(() => () => onAttentionRef.current?.(false), []);

  useEffect(() => {
    if (!viewport.current || !root.current) return;
    const current = mountStandaloneBrowserSurface({ browserId, partition, initialUrl: initial.current,
      visible: visibleRef.current, viewport: viewport.current, picture: root.current, changes,
      onHandle: handle => onHandleRef.current(handle) });
    lifetime.current = current;
    return () => { current.close(); if (lifetime.current === current) lifetime.current = null; };
  }, [browserId, partition, changes]);
  useEffect(() => { lifetime.current?.setVisible(visible && !covered); }, [visible, covered]);

  return <div ref={viewport} data-browser-page={browserId} className="absolute inset-0 overflow-hidden bg-background"
    onPointerDown={() => { void rpc.browser.setActiveBrowser(browserId); }}>
    <BrowserPictureFrame viewport={view.viewport} frame={view.frame}><div ref={root} className="absolute inset-0" /></BrowserPictureFrame>
    {view.crashed ? <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background p-4 text-center text-sm">
      <p>{translate('browser.pageCrashed')}</p>
      <Button size="sm" variant="outline" onClick={reopen}>{translate('browser.reopenPage')}</Button>
    </div> : view.timedOut ? <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background p-4 text-center text-sm">
      <p>{translate('browser.chromeTimeout')}</p>
      <Button size="sm" variant="outline" onClick={retry}>{translate('browser.retryPage')}</Button>
    </div> : view.install ? <div className="absolute inset-0 flex items-center justify-center bg-background p-4">
      <div className="w-full max-w-md"><BrowserKernelSettingsConnected onInstalled={retry} /></div>
    </div> : (view.error != null || view.state !== 'live' && view.state !== 'input-paused') && <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4 text-sm text-foreground-muted">
      {view.error != null ? messageForUser(view.error) : translate(view.state === 'closed' ? 'browser.sessionUnavailable' : 'browser.preparingSession')}
    </div>}
  </div>;
}
