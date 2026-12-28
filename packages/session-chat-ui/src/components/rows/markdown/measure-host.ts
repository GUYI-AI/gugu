/**
 * An offscreen node on the body to measure in. Laid out, not displayed: `visibility: hidden` keeps boxes to read
 * (display:none has none). Kept and reused so a long transcript does not thrash the document; re-created if
 * something else removed it.
 */
export function offscreenMeasureHost(marker: string): { get(): HTMLElement; drop(): void } {
  let host: HTMLElement | null = null;
  return {
    get() {
      if (host?.isConnected) return host;
      host = document.createElement('div');
      host.setAttribute(marker, '');
      host.style.cssText =
        'position:absolute;top:0;left:-99999px;visibility:hidden;pointer-events:none;contain:layout style;';
      document.body.appendChild(host);
      return host;
    },
    drop() {
      if (host?.isConnected) host.remove();
      host = null;
    },
  };
}
