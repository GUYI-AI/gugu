import { placeLink } from '@shared/extensions/file-openers';
import { deliverToApp, deliverToChatFilePage } from './app-surface-events';

type FileLink = { appId: string; tabKind: string; at: Record<string, string> };
type Link =
  | (FileLink & { kind: 'chatFile'; chatId: string; itemId: string })
  | (FileLink & { kind: 'sessionFile'; sessionId: string; filePath: string })
  | {
      kind: 'app'; appId: string; tab: string; path: string; query: Record<string, string>;
      opened: 'own' | { chat: string } | { session: string };
    };

/** Tells the App what a link points at: its pages there, open or still opening; a gugu link also its background page. */
export async function sendAppLink(link: Link): Promise<void> {
  if (link.kind === 'app') {
    deliverToApp(link.appId, { type: 'link', tab: link.tab, path: link.path, query: link.query, file: null }, link.opened);
    return;
  }
  const candidate = { extensionId: link.appId, tabKind: link.tabKind };
  if (link.kind === 'chatFile') {
    deliverToChatFilePage(link.appId, placeLink(candidate, link.at, link.itemId), link.chatId, link.itemId);
    return;
  }
  const { deliverToSessionFilePage } = await import('./app-bridge');
  await deliverToSessionFilePage(candidate, link.at, link.sessionId, link.filePath);
}
