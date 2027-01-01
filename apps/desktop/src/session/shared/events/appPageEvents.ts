import { defineEvent } from '@shared/lib/ipc/events';

/** What the bridge preload tells the host about its page (`ipc-message`). */
export const APP_PAGE_MESSAGES = ['gugu-page-painted', 'gugu-page-ready', 'gugu-widget-changed', 'gugu-guest-escape'] as const;

export type AppPageEvent = {
  pageId: string;
  type: 'dom-ready' | 'did-finish-load' | 'did-fail-load' | 'render-process-gone' | 'ipc-message' | 'focus' | 'blur' | 'input-idle';
  /** The fields the same event of a `<webview>` carries. */
  detail: Record<string, unknown>;
};
export const appPageEventChannel = defineEvent<AppPageEvent>('extensions:app-page-event');
