import { clipboard, shell } from 'electron';
import { sessionHostCopy } from '@main/core/host-copy';
import { linkMenuEntries } from '@shared/link-menu';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import type { ContentMenuEntry } from '@shared/content-context-menu';
import { browserLinkCopiedChannel } from '@shared/events/browserEvents';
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

export function browserContextMenuItems(context: BrowserMenuContext, actions: {
  copySelection?(): void | Promise<void>;
  open(url: string): void | Promise<void>;
  openTab(url: string): void | Promise<void>;
  openSystem(url: string): void | Promise<void>;
  reload(): void | Promise<void>;
}): ContentMenuEntry[] {
  const selected = context.selectionText?.trim();
  const target = browserMenuTarget(context);
  const copyTarget = (value: NonNullable<typeof target>) => copyTextThenNotify(value.url,
    () => events.emit(browserLinkCopiedChannel, value));
  const targetItems: ContentMenuEntry[] = target?.kind === 'link'
    ? linkMenuEntries(sessionHostCopy().linkMenu, action => {
      if (action === 'copy-link') return copyTarget(target);
      if (action === 'open-link-system') return actions.openSystem(target.url);
      return actions.openTab(target.url);
    })
    : target ? [
      { id: 'copy-link', label: 'Copy Image URL', click: () => copyTarget(target) },
      { id: 'open-link', label: 'Open Image', click: () => actions.open(target.url) },
      { id: 'open-tab', label: 'Open Image in New Tab', click: () => actions.openTab(target.url) },
    ] : [];
  return [
    ...(selected ? [{ id: 'copy', label: 'Copy', click: actions.copySelection ?? (() => copyTextThenNotify(selected)) }] : []),
    ...(selected && targetItems.length ? [{ type: 'separator' as const }] : []),
    ...targetItems,
    ...(selected || targetItems.length ? [{ type: 'separator' as const }] : []),
    { id: 'reload', label: 'Reload', click: actions.reload },
  ];
}

export function openBrowserLinkInSystem(url: string): Promise<void> { return shell.openExternal(url); }
