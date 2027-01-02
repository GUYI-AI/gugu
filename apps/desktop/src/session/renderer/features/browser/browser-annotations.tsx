import { MousePointer } from '@/lib/icons';
import { createPortal } from 'react-dom';
import { PageCommentMenu } from './page-comment-menu';
import { observer } from 'mobx-react-lite';
import { useCallback, useEffect, useEffectEvent, useRef, useState, type PointerEvent } from 'react';
import { annotationConversationKey, type AnnotationConversation, type BrowserAnnotationInspection, type BrowserAnnotationQuery, type BrowserAnnotationTarget } from '@shared/browser-annotation';
import { browserAnnotationSpaceChannel } from '@shared/events/browserEvents';
import { events, rpc } from '@renderer/lib/ipc';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { rendererLogger } from '@/lib/log';
import { cn } from '@renderer/utils/utils';
import { annotationAboveClass, AnnotationEditor } from '../sessions/annotations/annotation-editor';
import { sessionAnnotations, type PageComment } from '../sessions/annotations/session-annotations';
import { PageHighlight, PageMarkers, pageBox, pageProbe, samePageTarget, samePageView } from './page-annotation-marks';
import { markedAnnotationScreenshot } from './annotation-screenshot';
import { isImeComposing } from '@/lib/ime';
import { isDom } from '@shared/dom-realm';

const log = rendererLogger('browser/annotations');
export type InspectAnnotation = (query: BrowserAnnotationQuery, capture: boolean) => Promise<BrowserAnnotationInspection>;
type PageJump = { id: string; target: BrowserAnnotationTarget; done: () => void };
type Point = { x: number; y: number };
type SubscribeSpaceRelease = (released: () => void) => () => void;

export function useBrowserAnnotations({ conversation, browserId, visible, available, inspect, filePath, subscribeSpaceRelease }: {
  conversation: AnnotationConversation | undefined; browserId: string; visible: boolean; available: boolean; inspect: InspectAnnotation;
  filePath?: string; subscribeSpaceRelease?: SubscribeSpaceRelease;
}) {
  const [tools, setTools] = useState<HTMLSpanElement | null>(null);
  const [active, setActive] = useState(false);
  const [jump, setJump] = useState<PageJump | null>(null);
  const exit = useCallback(() => { setJump(null); setActive(false); }, []);
  const draft = conversation && sessionAnnotations.forConversation(conversation);
  // Only the chip click probes the page. Unmounting the pane revokes an in-flight jump.
  const locate = useEffectEvent(async (item: PageComment, button: HTMLButtonElement, signal: AbortSignal) => {
    const result = await inspect(pageProbe(item), false).catch(error => {
      log.error({ error, browserId }, 'Could not locate the commented page');
    });
    if (signal.aborted || !result || !samePageTarget(item, result.target)) return false;
    if (button.ownerDocument.activeElement !== button || !draft?.items.some(row => row.id === item.id)) return false;
    setJump({ id: item.id, target: result.target, done: () => setJump(null) });
    setActive(true);
    return true;
  });
  useEffect(() => {
    if (!visible || !available || !draft) return;
    const lifetime = new AbortController();
    const unbind = draft.bindPage(browserId, (item, button) => locate(item, button, lifetime.signal));
    return () => { lifetime.abort(); unbind(); };
  }, [browserId, visible, available, draft]);
  const { translate } = useSessionMessages();
  return {
    toolbar: <><span className="contents" ref={setTools} /><Button type="button" variant="ghost" size="sm" disabled={!conversation || !available} className="h-[26px] shrink-0 gap-1 rounded-sm px-[6px] text-foreground-passive aria-pressed:bg-[color-mix(in_oklab,var(--live-light)_16%,transparent)] aria-pressed:text-[var(--live-light)]"
      aria-pressed={active} title={active ? translate('annotations.exit') : translate('annotations.annotate')}
      onClick={() => active ? exit() : setActive(true)}>
      {active ? translate('annotations.done') : <><MousePointer className="size-[15px]" />{translate('annotations.mode')}</>}
    </Button></>,
    overlay: active && visible && available && conversation ? <BrowserAnnotationOverlay key={`${browserId}:${annotationConversationKey(conversation)}`} conversation={conversation} browserId={browserId}
      inspect={inspect} tools={tools} jump={jump} onExit={exit} filePath={filePath} subscribeSpaceRelease={subscribeSpaceRelease} /> : null,
  };
}

const BrowserAnnotationOverlay = observer(function BrowserAnnotationOverlay({ conversation, browserId, inspect, onExit, filePath, subscribeSpaceRelease, tools, jump }: {
  tools: HTMLSpanElement | null;
  jump: PageJump | null;
  conversation: AnnotationConversation; browserId: string; inspect: InspectAnnotation; onExit: () => void;
  filePath?: string; subscribeSpaceRelease?: SubscribeSpaceRelease;
}) {
  const { translate } = useSessionMessages();
  const draft = sessionAnnotations.forConversation(conversation);
  const root = useRef<HTMLDivElement>(null);
  const editor = useRef<{ cancel: () => void }>(null);
  const [browsing, setBrowsing] = useState(false);
  const [hover, setHover] = useState<BrowserAnnotationTarget | null>(null);
  const [selection, setSelection] = useState<(BrowserAnnotationInspection & { pick: BrowserAnnotationQuery }) | null>(null);
  const [drag, setDrag] = useState<BrowserAnnotationQuery | null>(null);
  const start = useRef<Point | null>(null);
  const request = useRef(0);
  const lastHover = useRef(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [markersHidden, setMarkersHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState(false);
  const [page, setPage] = useState<BrowserAnnotationTarget | null>(null);
  const [verified, setVerified] = useState<ReadonlySet<string>>(new Set());
  const browserItems = draft.items.filter(item => item.kind === 'browser').filter(item => item.browserId === browserId);
  const editing = editingId ? browserItems.find(item => item.id === editingId) : undefined;
  const editorTarget = editing ?? selection?.target;
  const editorOpen = Boolean(editorTarget);
  const closeEditor = () => {
    setSelection(null);
    setEditingId(null);
    root.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!jump) return;
    setMarkersHidden(false);
    setPage(jump.target);
    setVerified(ids => new Set(ids).add(jump.id));
    const layer = root.current;
    const win = layer?.ownerDocument.defaultView;
    if (!win) return;
    const frame = win.requestAnimationFrame(() => {
      layer.querySelector<HTMLButtonElement>('#quote-mark-' + jump.id)?.focus({ preventScroll: true });
      jump.done();
    });
    return () => win.cancelAnimationFrame(frame);
  }, [jump]);
  // Keep the editor's keyboard focus, but reveal its chip even if the composer strip has scrolled.
  useEffect(() => {
    const chip = editingId && root.current?.ownerDocument.getElementById('quote-chip-' + editingId);
    if (!chip) return;
    chip.setAttribute('aria-current', 'true');
    chip.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return () => chip.removeAttribute('aria-current');
  }, [editingId]);
  const enteredAtSubmission = useRef(draft.submissionVersion);
  useEffect(() => { if (draft.submissionVersion !== enteredAtSubmission.current) onExit(); }, [draft.submissionVersion, onExit]);
  useEffect(() => { if (!browsing) root.current?.focus({ preventScroll: true }); }, [browsing]);

  useEffect(() => {
    const win = root.current?.ownerDocument.defaultView;
    if (!win) return;
    let held = false;
    let browseRequest = 0;
    // HTML previews are iframes in this WebContents, so only native browser
    // views need to retain the host's keyboard focus during a page click.
    const setBrowseFocus = (browsing: boolean) => subscribeSpaceRelease ? Promise.resolve({ success: true }) :
      rpc.browser.setAnnotationBrowsing({ browserId, browsing });
    const stopBrowsing = () => {
      held = false; browseRequest++;
      setBrowsing(false);
      void setBrowseFocus(false).catch(error => {
        log.error({ error, browserId }, 'Could not release annotation browsing focus');
      });
    };
    const down = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposing(event)) return;
      if (isDom(event.target, 'Element') && event.target.closest('textarea,input,[contenteditable="true"]')) return;
      if (event.code === 'Space' && !editorOpen && !busyRef.current && !(isDom(event.target, 'Element') && event.target.closest('button'))) {
        event.preventDefault();
        if (held) return;
        held = true;
        const own = ++browseRequest;
        // Arm native click handling before exposing the page. A quick release or
        // unmount must not let a late RPC response re-enter temporary browsing.
        void setBrowseFocus(true).then(({ success }) => {
          if (!held || own !== browseRequest) return;
          if (!success) { stopBrowsing(); setError(true); return; }
          setBrowsing(true); setHover(null); setPage(null); setVerified(new Set());
        }, error => {
          if (!held || own !== browseRequest) return;
          stopBrowsing(); setError(true);
          log.error({ error, browserId }, 'Could not retain annotation browsing focus');
        });
      }
      if (event.key === 'Escape') { if (editorOpen) editor.current?.cancel(); else onExit(); }
    };
    const up = (event: KeyboardEvent) => { if (event.code === 'Space') stopBrowsing(); };
    const blur = () => stopBrowsing();
    const stopPreview = subscribeSpaceRelease?.(() => {
      // A host element can look focused while Chromium still routes keys to the iframe.
      // Return to the host frame before focusing the rebuilt annotation canvas.
      win.focus();
      stopBrowsing();
      win.requestAnimationFrame(() => root.current?.focus({ preventScroll: true }));
    });
    const stop = events.on(browserAnnotationSpaceChannel, event => {
      if (event.browserId !== browserId || event.pressed) return;
      stopBrowsing();
      void rpc.browser.focusHost(win.name).then(() => {
        win.requestAnimationFrame(() => root.current?.focus({ preventScroll: true }));
      });
    });
    win.addEventListener('keydown', down); win.addEventListener('keyup', up); win.addEventListener('blur', blur);
    return () => { request.current++; stopBrowsing(); stop(); stopPreview?.(); win.removeEventListener('keydown', down); win.removeEventListener('keyup', up); win.removeEventListener('blur', blur); };
  }, [browserId, editorOpen, onExit, subscribeSpaceRelease]);

  // Entry and Space release each focus a new surface. Do not read again on every pointer move or editor close.
  const inspected = useRef<HTMLDivElement | null>(null);
  const restoreMarks = async (layer: HTMLDivElement) => {
    if (inspected.current === layer) return;
    inspected.current = layer;
    const items = await Promise.all(browserItems.map(async item => {
      const result = await inspect(pageProbe(item), false).catch(() => null);
      return result && samePageTarget(item, result.target) ? item : null;
    }));
    const matched = items.filter(item => item !== null);
    if (layer !== root.current || !matched.length) return;
    setPage(matched[0]!);
    setVerified(ids => new Set([...ids, ...matched.map(item => item.id)]));
  };

  const point = (event: PointerEvent<HTMLDivElement>): Point => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(0.999999, (event.clientX - box.left) / box.width)), y: Math.max(0, Math.min(0.999999, (event.clientY - box.top) / box.height)) };
  };
  const region = (a: Point, b: Point): BrowserAnnotationQuery => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });
  const fail = (error: unknown) => { setError(true); log.error({ error, browserId }, 'Could not inspect the selected page'); };
  const select = async (query: BrowserAnnotationQuery) => {
    const own = ++request.current;
    busyRef.current = true;
    setBusy(true); setError(false); setHover(null);
    try {
      const result = await inspect(query, true);
      if (own !== request.current) return;
      if (!result.screenshot) throw new Error('The selected page has no screenshot');
      setSelection({ ...result, pick: query }); setPage(result.target);
    } catch (error) { if (own === request.current) fail(error); }
    finally {
      busyRef.current = false;
      if (own === request.current) setBusy(false);
    }
  };
  const save = async (text: string) => {
    if (busy) return;
    if (editing) {
      draft.update(editing.id, text);
      closeEditor();
      return;
    }
    if (!selection?.screenshot) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const number = draft.reserveNumber();
      const screenshot = await markedAnnotationScreenshot(selection.screenshot, selection.target, number);
      const item = draft.add({ kind: 'browser', browserId, ...selection.target, pick: selection.pick, annotation: text, screenshot, ...(filePath ? { filePath } : {}) }, number);
      setVerified(ids => new Set(ids).add(item.id));
      closeEditor();
    } catch (error) { fail(error); } finally { busyRef.current = false; setBusy(false); }
  };
  return <>
    {!browsing && <div ref={root} tabIndex={-1} data-occludes-browser-page data-browser-annotation-layer
      onFocus={event => { if (event.target === event.currentTarget) void restoreMarks(event.currentTarget); }}
      aria-label={translate('annotations.hint')} aria-description={translate('annotations.hintBrowse')} className="absolute inset-0 z-10 touch-none cursor-crosshair overflow-hidden outline-none"
      onPointerDown={event => { if (editorOpen || busy || event.button !== 0) return; event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); start.current = point(event); setDrag(null); setHover(null); }}
      onPointerMove={event => {
        if (editorOpen || busy) return;
        const at = point(event);
        if (start.current) { setDrag(region(start.current, at)); return; }
        if (event.timeStamp - lastHover.current < 60) return;
        lastHover.current = event.timeStamp;
        const own = ++request.current;
        void inspect({ ...at, width: 0, height: 0 }, false).then(result => {
          if (own === request.current) { setHover(result.target); setPage(result.target); }
        }, () => { if (own === request.current) setHover(null); });
      }}
      onPointerUp={event => {
        const from = start.current; start.current = null;
        if (!from || editorOpen || busy) return;
        const query = region(from, point(event));
        const size = event.currentTarget.getBoundingClientRect();
        setDrag(null);
        void select(query.width * size.width > 4 || query.height * size.height > 4 ? query : { ...from, width: 0, height: 0 });
      }} onPointerCancel={() => { start.current = null; setDrag(null); }}>
      {!markersHidden && <PageMarkers items={browserItems.filter(item => verified.has(item.id) && samePageView(item, page) && item.id !== editingId)}
        edit={item => { if (!busy) { setHover(null); setSelection(null); setEditingId(item.id); } }} />}
      {editorTarget ? <PageHighlight item={editorTarget} />
        : hover && <div className="gg-comment-area" style={pageBox(hover)} />}
      {drag && <div className="pointer-events-none absolute border-2 border-[var(--live-light)] bg-[color-mix(in_oklab,var(--live-light)_10%,transparent)]" style={{ left: `${drag.x * 100}%`, top: `${drag.y * 100}%`, width: `${drag.width * 100}%`, height: `${drag.height * 100}%` }} />}
      {editorTarget && <div data-browser-annotation-input className={cn(annotationAboveClass, 'absolute top-2 z-[2] w-[min(var(--box),calc(100%_-_16px))] [--box:320px] pointer-coarse:[--box:560px]')}
        style={{ left: `clamp(8px, ${editorTarget.rect.x / editorTarget.viewport.width * 100}%, max(8px, calc(100% - var(--box) - 8px)))`,
          height: `clamp(0px, ${editorTarget.rect.y / editorTarget.viewport.height * 100}% - 16px, calc(100% - 16px))` }}>
        <AnnotationEditor ref={editor} key={editing?.id ?? 'new'} number={editing?.number ?? draft.nextAnnotationNumber} initialValue={editing?.annotation}
          onEdit={editing ? value => draft.update(editing.id, value) : undefined}
          busy={busy} onSave={value => void save(value)} onCancel={closeEditor}
          onRemove={editing ? () => { draft.remove(editing.id); closeEditor(); } : undefined} />
      </div>}
      {error && <div role="alert" className="pointer-events-none absolute bottom-4 left-1/2 w-max max-w-[calc(100%_-_32px)] -translate-x-1/2 rounded-xl bg-foreground px-4 py-2 text-center text-xs text-background shadow-lift">
        {translate('annotations.failed')}
      </div>}
    </div>}
    {tools && !browsing && draft.items.length > 0 && createPortal(
      <PageCommentMenu draft={draft} hidden={markersHidden} toggle={() => setMarkersHidden(!markersHidden)}
        busy={busy || !!selection} clear={() => { draft.clear(); closeEditor(); }} />, tools)}
  </>;
});
