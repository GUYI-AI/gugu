import { ZOOM_TARGET_ATTRIBUTE, ZOOM_TARGET_EVENT, type ZoomCommand } from '@gugu/session-shared/zoom';

/** Main uses only the focused viewer in its own window; no App or hidden page is addressed. */
export function fileZoomScript(command: ZoomCommand): string {
  return `(() => {
    const target = document.activeElement?.closest('[${ZOOM_TARGET_ATTRIBUTE}]');
    if (!target || !target.checkVisibility()) return false;
    const detail = { command: ${JSON.stringify(command)}, handled: false };
    target.dispatchEvent(new CustomEvent('${ZOOM_TARGET_EVENT}', { detail }));
    return detail.handled;
  })()`;
}
