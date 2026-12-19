import { action, makeObservable, observable } from 'mobx';
import type { PeekTarget } from '@shared/extensions/app-runtime-protocol';
import { workspaceSession } from '@shared/extensions/app-runtime-protocol';
import { opensInImageViewer } from '@/lib/imageViewer';
import { openAttachmentImage, openViewerFromClick, workingCopyImageItem } from '@/lib/attachmentBytes';
import { rpc } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';
import { beginWorkspaceRead, previewReadsBytes, readWorkspaceFileBytes, type BegunRead } from '@renderer/features/sessions/workspace-backend/read-workspace-bytes';
import { pickSessionOpener } from './open-with';
import { isAbsolutePath } from '@renderer/features/sessions/stores/workspace-path';

const key = (sessionId: string | null, tabId: string) => `${sessionId ?? ''}\u0000${tabId}`;

type FolderPeek = Extract<PeekTarget, { kind: 'folder' }>;

/**
 * A project's folder no session holds is read through its workspace, held while its file is shown — beside an App's page,
 * or in the image viewer — as the new-task panel holds it. Resolves to letting it go; a hold that fails says why.
 */
export async function holdFolderWorkspace(target: FolderPeek): Promise<() => void> {
  if (workspaceSession(target.place)) return () => undefined;
  const { projectId, workspaceId } = target;
  const opened = await rpc.projects.openProject(projectId);
  const result = opened.success ? await rpc.projects.acquireProjectWorkspace(projectId, workspaceId) : opened;
  if (!result.success) throw new Error('message' in result.error ? result.error.message : result.error.type);
  // Nothing on screen is left to say a failure on: it goes to the log.
  return () => void rpc.projects.releaseProjectWorkspace(projectId, workspaceId).then(
    (released) => !released.success && log.warn('[peek] the folder was not let go', { project: projectId, workspaceId, error: released.error }),
    (error: unknown) => log.warn('[peek] the folder was not let go', { project: projectId, workspaceId, error: String(error) }),
  );
}

/**
 * G1 What is open beside an App's page (`files.openWith(file, { peek: true })`, `showSession(id, { peek: true })`), by the
 * slot that page is drawn in — a session's tab, the dock, a chat's panel (`sessionId` null), a phone's frame: the slot draws
 * it (`AppPeekSlot`), and the page is left as it is. One at a time: a new one takes the place of the last.
 */
class PeekStore {
  private readonly peeks = observable.map<string, PeekTarget>({}, { deep: false });
  /** A folder file's read, begun as it opens (`@@@first-read-early`): its preview's first read takes it. */
  private readonly begun = new WeakMap<PeekTarget, BegunRead>();

  constructor() {
    makeObservable(this, { open: action, show: action, close: action });
  }

  of(sessionId: string | null, tabId: string): PeekTarget | null {
    return this.peeks.get(key(sessionId, tabId)) ?? null;
  }

  open(sessionId: string | null, tabId: string, target: PeekTarget): void {
    if (target.kind === 'chat' && target.detail.choice.kind === 'none' && opensInImageViewer(target.detail.name, target.detail.file.contentType)) {
      const { detail } = target;
      openAttachmentImage({ kind: 'item', itemId: detail.itemId }, detail.name, { chatId: detail.chatId });
      return;
    }
    if (target.kind === 'folder' && target.app === undefined && opensInImageViewer(target.path, null)) {
      void this.openFolderImage(sessionId, tabId, target);
      return;
    }
    this.show(sessionId, tabId, target);
  }

  show(sessionId: string | null, tabId: string, target: PeekTarget): void {
    if (target.kind === 'folder' && target.app === undefined && !isAbsolutePath(target.path) && previewReadsBytes(target.path)) this.begun.set(target, beginWorkspaceRead(target.projectId, target.workspaceId, target.path));
    this.peeks.set(key(sessionId, tabId), target);
  }

  /**
   * A picture of a folder opens in the image viewer, as every picture does — its workspace held until the viewer lets it
   * go — unless an App claims it (its page, beside). One that cannot be held or opened is shown beside, which says why.
   */
  private async openFolderImage(sessionId: string | null, tabId: string, target: FolderPeek): Promise<void> {
    try {
      if ('tabKind' in await pickSessionOpener(target.path)) { this.show(sessionId, tabId, target); return; }
      const letGo = await holdFolderWorkspace(target);
      const item = workingCopyImageItem(target.name, (progress) => readWorkspaceFileBytes(target.projectId, target.workspaceId, target.path, !isAbsolutePath(target.path), undefined, progress));
      const releaseRead = item.release;
      await openViewerFromClick([{ ...item, release: () => { releaseRead?.(); letGo(); } }], 0);
    } catch (error) {
      log.warn('[peek] the picture did not open in the image viewer', { path: target.path, error: String(error) });
      this.show(sessionId, tabId, target);
    }
  }

  /** The read begun when `target` opened, once: a read again (the file changed) starts its own. */
  takeBegunRead(target: PeekTarget): BegunRead | undefined {
    const begun = this.begun.get(target);
    this.begun.delete(target);
    return begun;
  }

  close(sessionId: string | null, tabId: string): void {
    this.peeks.delete(key(sessionId, tabId));
  }
}

export const peekStore = new PeekStore();
