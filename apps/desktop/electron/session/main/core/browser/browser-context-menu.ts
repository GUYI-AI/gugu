import { clipboard } from 'electron';
import { log } from '@main/lib/logger';
import { isExternalHttpUrl } from './browser-window-open';

export type BrowserMenuContext = {
  selectionText: string;
  linkURL: string;
  srcURL: string;
  mediaType: string;
};

/**
 * @@@electron44-clipboard (#4394) — electron 44 起 clipboard.writeText 返回 Promise。调用点都在同步的事件/菜单回调里:
 * 「已复制」的广播要等写入落地再发,失败记 error(裸调用会变成一声不响的 unhandled rejection)。
 */
export function copyTextThenNotify(text: string, onCopied?: () => void): void {
  void clipboard.writeText(text).then(
    () => onCopied?.(),
    (error: unknown) => { log.error('clipboard.writeText failed', { error: String(error) }); },
  );
}

/** What a right-click points at that the menu can copy or open: an image before the link around it. */
export function browserMenuTarget(context: Pick<BrowserMenuContext, 'linkURL' | 'srcURL' | 'mediaType'>): { kind: 'link' | 'image'; url: string } | null {
  if (context.mediaType === 'image' && isExternalHttpUrl(context.srcURL)) return { kind: 'image', url: context.srcURL };
  return isExternalHttpUrl(context.linkURL) ? { kind: 'link', url: context.linkURL } : null;
}
