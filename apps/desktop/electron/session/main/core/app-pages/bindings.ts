import { webContents } from 'electron';
import { workspaceSession } from '@shared/extensions/app-runtime-protocol';
import type { AppHostAction, AppHostActionResult } from '@shared/extensions/host-actions';
import { log } from '@main/lib/logger';
import type { BridgeCaller, SurfaceBinding } from '../apps/app-bridge-types';
import { requireHost } from './bridge-host';

type AppSurfaceCaller = Pick<BridgeCaller, 'extensionId' | 'kind' | 'binding' | 'pageId'>;

export const bindings = new Map<number, SurfaceBinding>();

/** Native embedding uses only the host's live binding and host-measured surface bounds. */
export function appPagePresentation(caller: AppSurfaceCaller) {
  const binding = bindings.get(caller.pageId);
  const contents = webContents.fromId(caller.pageId);
  if (caller.kind !== 'page' || !binding || caller.binding !== binding || !contents || contents.isDestroyed()
    || binding.extensionId !== caller.extensionId || !workspaceSession(binding) || binding.embedderId === null
    || !Number.isFinite(binding.metrics.x) || !Number.isFinite(binding.metrics.y)) throw new Error('The App has no current native task surface');
  const embedder = webContents.fromId(binding.embedderId);
  if (!embedder || embedder.isDestroyed()) throw new Error('The App host window closed');
  return { embedder, metrics: binding.metrics, scale: contents.getZoomFactor() / embedder.getZoomFactor() };
}

/** Pages whose `gugu.reportError` someone reads back instead of a tab showing it (`app_check`). */
const errorWatchers = new Map<number, (message: string, level: 'error' | 'hint') => void>();

/**
 * What an App's real pages recorded (`gugu.reportError` — errors, and hints for its author like F62's; uncaught errors
 * come through the runtime's own report), wherever the page is: a group's side panel, a task's tab. Kept per App,
 * newest last, each with the page it came from and when (摩擦单 F68: `app_check` reads them — a hint a real page
 * recorded is not "the check passed"). The check's own page is not among them: what it reports goes to the check.
 */
interface AppErrorRecord {
  at: string;
  message: string;
  /** `hint`: a note for the App's author (摩擦单 F62), not a sign the App is broken. */
  level: 'error' | 'hint';
  page: {
    /** `<extensionId>.<tabName>`; the background page and a program, said as such. */
    tabKind: string;
    chatId: string | null;
    itemId: string | null;
    sessionId: string | null;
    tabId: string;
  viewState?: Record<string, unknown>;
  navigation?: { canBack: boolean; canForward: boolean; backToConversation?: boolean };
  };
}
const ERROR_RECORD_MAX = 50;
const errorRecords = new Map<string, AppErrorRecord[]>();

/** The App's recent records from its real pages, newest last (摩擦单 F68, for `app_check`). */
export function recentAppErrors(appId: string): readonly AppErrorRecord[] {
  return errorRecords.get(appId) ?? [];
}

function recordAppError(caller: AppSurfaceCaller, message: string, level: 'error' | 'hint'): void {
  const { extensionId: appId, binding } = caller;
  const records = errorRecords.get(appId) ?? [];
  const page = binding
    ? { tabKind: `${appId}.${binding.tabName}`, chatId: binding.conversation, itemId: binding.itemId, sessionId: workspaceSession(binding), tabId: binding.tabId }
    : { tabKind: `${appId} (${caller.kind === 'background' ? 'background page' : 'program'})`, chatId: null, itemId: null, sessionId: null, tabId: '' };
  records.push({ at: new Date().toISOString(), message, level, page });
  if (records.length > ERROR_RECORD_MAX) records.splice(0, records.length - ERROR_RECORD_MAX);
  errorRecords.set(appId, records);
  log.warn('Extension reported an error', { extensionId: appId, chatId: binding?.conversation ?? null, message });
}

/**
 * What a page says about itself (title / badge / error) goes to the window that draws it — a task's tab or a group's
 * slot alike; the renderer keeps it by page. A page drawn nowhere (`app_check`'s) has no header: the call succeeds.
 * It lasts as long as the document that said it: see `newDocument`.
 */
export async function sayAboutPage(binding: SurfaceBinding, action: AppHostAction): Promise<void> {
  if (binding.embedderId !== null) await deliver(binding, action);
}

/** What a page, the background page or a program reports (`gugu.reportError`, or the host for it) — the one way it goes. */
export async function reportFrom(caller: AppSurfaceCaller, message: string, level: 'error' | 'hint'): Promise<void> {
  // A page someone is reading back (`app_check`) has no tab to show it on: it goes to them.
  const watcher = errorWatchers.get(caller.pageId);
  if (watcher) {
    watcher(message, level);
    return;
  }
  // Any context may report (摩擦单 F13), and every real page's report is kept in the App's record (F68) — the
  // agent's check reads it. A hint (F62) is for the App's author: neither a slot nor a tab says the App is broken.
  recordAppError(caller, message, level);
  // Its tab or slot says the App has an error (摩擦单 F63), without stopping anyone.
  if (level === 'error' && caller.binding) await sayAboutPage(caller.binding, { kind: 'reportError', message });
}

/**
 * An App page tried to go somewhere else (统筹 06:52, as L9 does on the phone): it stays where it is — `will-navigate`
 * keeps it on its own `gugu-ext://<id>` — and now its author hears why, as an error the page reported itself: the App's
 * record, its slot's red dot, `app_check`. A link out opens with `gugu.openBrowserTab`.
 */
export function reportBlockedNavigation(webContentsId: number, url: string): void {
  const binding = bindings.get(webContentsId);
  if (!binding) return;
  let where = url;
  try {
    where = new URL(url).origin;
  } catch {
    // Not a URL at all: said as it was written.
  }
  const message = `This page stays on its own origin: going to ${where} was stopped. Open links with gugu.openBrowserTab(url).`;
  void reportFrom({ extensionId: binding.extensionId, kind: 'page', binding, pageId: webContentsId }, message, 'error').catch(() => undefined);
}

/** `app_check`: hear what this page reports with `gugu.reportError`, until the returned stop. */
export function watchAppSurfaceErrors(webContentsId: number, onError: (message: string, level: 'error' | 'hint') => void): () => void {
  errorWatchers.set(webContentsId, onError);
  return () => {
    if (errorWatchers.get(webContentsId) === onError) errorWatchers.delete(webContentsId);
  };
}

/** Native guest shortcuts use the same host-stamped own-tab action as navigation.go. */
export async function forwardSurfaceNavigation(webContentsId: number, delta: -1 | 1): Promise<void> {
  const binding = bindings.get(webContentsId);
  if (!binding || binding.modal || binding.widget || binding.embedderId === null) return;
  await deliver(binding, { kind: 'navigateTab', delta });
}

/** Sends one action to the renderer that draws this surface: a tab of a task, or a slot in no task (`sessionId` null). */
export function deliver(binding: SurfaceBinding, action: AppHostAction): Promise<AppHostActionResult> {
  return requireHost().deliver(
    {
      extensionId: binding.extensionId,
      sessionId: workspaceSession(binding),
      tabId: binding.tabId,
      pageId: binding.pageId,
      chatId: binding.conversation,
      embedderId: binding.embedderId,
    },
    action
  );
}
