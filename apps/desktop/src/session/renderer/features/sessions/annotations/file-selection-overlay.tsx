import type { FileSelectionAsk } from '@shared/extensions/file-selection';
import type { AppFileMenuAsk } from '@shared/extensions/app-context-menu';
import { selectionCite } from '@/components/preview/quote-preview-file';
import { citeIntoConversation } from '@renderer/lib/editor/cite-into-conversation';
import { notify } from '@/lib/notices';
import { openCommentLine } from './selection-line';

const failed = (error: unknown) => notify({ tier: 'error', title: error instanceof Error ? error.message : String(error) });

/**
 * Cite or Comment pressed on an App page's menu (the runtime drew it in `guest`): a draft in the composer, or the comment
 * box at the selection (`selection-line.tsx`), whose comment joins the conversation's draft. The wire name of Comment
 * stays `send` (API 60).
 */
export function runFileSelection(guest: HTMLElement, container: HTMLElement | null, ask: FileSelectionAsk, placement?: 'selection' | 'bottom'): void {
  if (ask.action === 'cite') { citeIntoConversation(ask.conversation, selectionCite(ask.conversation, ask.file, ask.pick)).catch(failed); return; }
  // The page's CSS px, scaled to the guest's box (its zoom and the window's included).
  const box = guest.getBoundingClientRect(), scale = box.width / ask.viewport.width;
  openCommentLine(ask.conversation, new DOMRect(box.x + ask.rect.x * scale, box.y + ask.rect.y * scale, ask.rect.width * scale, ask.rect.height * scale), guest,
    { kind: 'file', file: ask.file, places: ask.pick.places, ...(ask.pick.text ? { text: ask.pick.text } : {}) }, container, placement);
}

/** An App's file menu, its rows the window runs (API 68, either host): a cite or a quote into the composer, a comment, or the file's gugu URL. */
export async function runAppFileMenu(ask: AppFileMenuAsk, anchor?: { guest: HTMLElement; container: HTMLElement | null; x: number; y: number }): Promise<void> {
  if (ask.action === 'comment-selection') {
    if (!anchor || !ask.conversation || !ask.pick) return;
    const { guest, container, x, y } = anchor;
    const box = guest.getBoundingClientRect();
    openCommentLine(ask.conversation, new DOMRect(box.left + x, box.top + y, 0, 0), guest,
      { kind: 'file', file: ask.file, places: ask.pick.places, ...(ask.pick.text ? { text: ask.pick.text } : {}) }, container);
    return;
  }
  if (ask.action === 'cite-selection') {
    if (ask.conversation && ask.pick) await citeIntoConversation(ask.conversation, selectionCite(ask.conversation, ask.file, ask.pick)).catch(failed);
    return;
  }
  if (ask.action === 'quote-file') {
    await citeIntoConversation(ask.conversation!, selectionCite(ask.conversation!, ask.file, null)).catch(failed);
    return;
  }
  const { runResourceAction } = await import('@/lib/resourceActions');
  await runResourceAction(ask.action, { kind: 'file', target: { kind: 'file', ...ask.link! } });
}
