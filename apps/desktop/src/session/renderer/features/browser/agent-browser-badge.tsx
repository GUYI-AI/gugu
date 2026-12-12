import { useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { mirrorDocument } from '@renderer/lib/aux-document';
import { rpc } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';
import { agentBadgeWindowName } from '@shared/aux-window';

type Layer = { name: string; root: HTMLElement; release: () => void };
/** Transparent margin around the bar so its shadow is not cut off (main subtracts it when placing the layer). */
const BADGE_LAYER_PADDING = 8;

function openLayer(opener: Window, browserId: string): Layer | null {
  const name = agentBadgeWindowName(browserId);
  const win = opener.open('about:blank', name);
  if (!win) {
    log.warn('[agent-browser-badge] could not open the bar layer', { browserId });
    return null;
  }
  const doc = win.document;
  doc.title = 'agent';
  const stopMirror = mirrorDocument(opener.document, doc);
  for (const node of [doc.documentElement, doc.body]) {
    node.style.setProperty('background', 'transparent', 'important');
    node.style.setProperty('margin', '0');
    node.style.setProperty('overflow', 'hidden');
  }
  const skin = (opener as Window & { __EMDASH_MOUNT__?: HTMLElement }).__EMDASH_MOUNT__ ?? opener.document.querySelector('.gugu-skin');
  const root = doc.createElement('div');
  const syncSkin = () => { root.className = skin?.className ?? 'gugu-skin'; };
  syncSkin();
  const Observer = opener.document.defaultView?.MutationObserver ?? MutationObserver;
  const skinObserver = new Observer(syncSkin);
  if (skin) skinObserver.observe(skin, { attributes: true, attributeFilter: ['class'] });
  // The layer is as big as the bar: main reads the document's preferred size.
  doc.body.style.width = 'max-content';
  root.style.cssText = `display:inline-block;padding:${BADGE_LAYER_PADDING}px;background:transparent`;
  const sizeObserver = new ResizeObserver(() => {
    const rect = root.getBoundingClientRect();
    doc.documentElement.style.width = `${Math.ceil(rect.width)}px`;
    doc.documentElement.style.height = `${Math.ceil(rect.height)}px`;
  });
  sizeObserver.observe(root);
  doc.body.append(root);
  return { name, root, release: () => { sizeObserver.disconnect(); skinObserver.disconnect(); stopMirror(); } };
}

/**
 * The bar at the bottom of a browser page an Agent holds. The page is a native view above the UI, so the bar is drawn
 * into a window layer sized to it (main places it bottom-centre over the page; browser-page-views.ts).
 */
export function AgentBrowserBadge({ browserId, hostElement, shown, children }: {
  browserId: string;
  hostElement: HTMLElement | null;
  shown: boolean;
  children: ReactNode;
}) {
  const [layer, setLayer] = useState<Layer | null>(null);
  useLayoutEffect(() => {
    const opener = hostElement?.ownerDocument.defaultView;
    if (!shown || !opener) return;
    const opened = openLayer(opener, browserId);
    if (!opened) return;
    setLayer(opened);
    return () => {
      setLayer(null);
      opened.release();
      // Main owns the layer; window.close() would close the whole Gugu window.
      void rpc.browser.closeAgentBadgeLayers([opened.name]);
    };
  }, [browserId, hostElement, shown]);
  return layer ? createPortal(children, layer.root) : null;
}
