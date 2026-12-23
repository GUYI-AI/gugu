import type { MessageItem } from '@gugu/core/shared/types/chat';
import type { PreviewFile } from '@/components/chat/MessageFilePreview';
import type { PreparedChatFile } from '@shared/extensions/app-runtime-protocol';
import { parseExtensionTabKind } from '@shared/extensions/manifest';

/** The preinstalled workspace App's tab (apps/desktop/preinstalled-apps/workspace, `WORKSPACE_APP_ID`): with no file, the chat's folder. */
export const WORKSPACE_APP_KIND = 'workspace.main';

/**
 * One thing a chat has open beside its messages, as one tab of the chat's strip (owner 10-24: one App's one resource
 * is one tab): an App's own page in this chat — the chat's folder is one, the workspace App's — or a file of the chat,
 * in the App that opens it; no App claims it (`kind: null`): the host's preview.
 */
export interface PanelItem {
  /** A transient message, never serialized: the click's authorization is consumed at the first guest binding. */
  takeOpening?: () => PreparedChatFile | undefined;
  /** `<extensionId>.<tab>`; null: no App claims the file, the host's file preview. */
  kind: string | null;
  /** The folder file it shows; none for an App's own page (the folder is one), or a file its message alone holds (a whisper's). */
  itemId?: string;
  title: string;
  /** Original file name for downloads and tooltips; title is its display name. */
  fileName?: string;
  /** What kind of file it is (`typedFileName`): who opens it is decided by this. None without a file. */
  typedName?: string;
  /** The file as the host's preview reads it (kind null only). */
  preview?: PreviewFile;
  /** The message it was opened from: the preview forwards it. */
  message?: MessageItem;
  /** The topic it was opened from when no message says so: a group file's link clicked in that topic. */
  topicChatId?: string;
  /** A file's page waiting on its host: the open it waits for (`beginWait`). */
  waitId?: string;
}

export const folderItem = (): PanelItem => ({ kind: WORKSPACE_APP_KIND, title: '' });
/** A file asked for before its host answered: its tab up at once, the page waiting. Never kept (`kind` null). */
export const waitingItem = (itemId: string, title: string, waitId: string, message?: MessageItem): PanelItem => ({ kind: null, itemId, title, waitId, ...(message ? { message } : {}) });
export const isWaitingItem = (item: PanelItem | null | undefined): boolean => !!item?.waitId;
export const isFolderItem = (item: PanelItem | null | undefined): boolean => item?.kind === WORKSPACE_APP_KIND && !item.itemId;

const appOf = (kind: string | null) => (kind === null ? null : (parseExtensionTabKind(kind)?.extensionId ?? kind));

/**
 * A page's resource identity. Multiple independent navigation contexts can show this same resource.
 */
export const panelItemKey = (item: PanelItem): string =>
  item.itemId ? `file:${appOf(item.kind) ?? ''}:${item.itemId}` : item.preview ? `message-file:${item.message?.id}` : `page:${item.kind ?? ''}`;

/**
 * The slot identity of a tab's page — what the App's context says its tab is, and what its title, badge, error and peek
 * are kept under (`extensionSurfaceStore`, `peekStore`, with no session).
 */
export const groupPageSlot = (chatId: string, tabId: string, page?: number) =>
  `group-app-slot:${chatId}#${tabId}${page === undefined ? '' : `:${page}`}`;
