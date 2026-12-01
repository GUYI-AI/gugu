import {
  FILE_VIEWER_ATTRIBUTE,
  FILE_VIEWER_MENU_EVENT,
  type FileViewerMenuRequest,
  type FileViewerSelection,
} from '@/session/shared/preview/file-viewer-menu';
import type { ResourceContext } from '@/session/shared/resource-actions';
import { resourceMenuItems, runResourceAction } from '@/lib/resourceActions';

export interface FileViewerSnapshot {
  resource?: ResourceContext;
  quote: (selection: FileViewerSelection | null) => Promise<void> | void;
  selection?: FileViewerSelection;
}

/** A single binding per viewer; callbacks and editor selections are captured before the menu takes focus. */
export function bindFileViewerMenu(
  element: HTMLElement,
  snapshot: () => FileViewerSnapshot,
  onError: (error: unknown) => void,
): () => void {
  const id = crypto.randomUUID();
  let pending: { requestId: string; snapshot: FileViewerSnapshot } | null = null;
  element.setAttribute(FILE_VIEWER_ATTRIBUTE, id);
  const receive = (event: Event) => {
    const detail = (event as CustomEvent<FileViewerMenuRequest>).detail;
    if (detail.action === 'snapshot') {
      const current = snapshot();
      pending = { requestId: detail.requestId, snapshot: current };
      if (current.resource) detail.resourceActions = resourceMenuItems(current.resource).map(({ id, label }) => ({ id, label }));
      if (current.selection) detail.selection = current.selection;
      return;
    }
    if (!pending || pending.requestId !== detail.requestId) return;
    const captured = pending.snapshot;
    pending = null;
    if (detail.action === 'comment-selection') return; // Handled by the preview panel's captured selection.
    if (detail.action === 'copy-resource-url' || detail.action === 'send-resource-url') {
      if (captured.resource) void runResourceAction(detail.action, captured.resource);
      return;
    }
    try {
      void Promise.resolve(captured.quote(null)).catch(onError);
    } catch (error) {
      onError(error);
    }
  };
  element.addEventListener(FILE_VIEWER_MENU_EVENT, receive);
  return () => {
    pending = null;
    element.removeEventListener(FILE_VIEWER_MENU_EVENT, receive);
    if (element.getAttribute(FILE_VIEWER_ATTRIBUTE) === id) element.removeAttribute(FILE_VIEWER_ATTRIBUTE);
  };
}
