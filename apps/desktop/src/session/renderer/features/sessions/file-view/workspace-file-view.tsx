import { useEffect, useMemo, useState } from 'react';
import { MessageFilePreview, type HostedPreviewFile } from '@/components/chat/MessageFilePreview';
import { downloadBlob } from '@/lib/download';
import { messageForUser } from '@/lib/userFacingError';
import { rpc } from '@renderer/lib/ipc';
import { openInMenuApps, type OpenInAppId } from '@shared/openInApps';
import { useReplica, type Reading } from '@/lib/replica';
import { useOpenInApps } from '@renderer/lib/hooks/useOpenInApps';
import { appSettingsModel, LOCAL_SETTINGS_HOST_KEY, type SettingsMeta } from '@renderer/features/settings/app-settings-client';
import { useToast } from '@renderer/lib/hooks/use-toast';
import { downloadSessionFile } from '@renderer/features/remote-hosts/workspace/remote-file-actions';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { registerHtmlPreview } from '@/components/preview/html-preview-registration';
import { mimeTypeFromName } from '@gugu/core/shared/imageMime.mjs';
import { citeIntoConversation } from '@renderer/lib/editor/cite-into-conversation';
import { selectionCite, viewerPick } from '@/components/preview/quote-preview-file';
import { selectionConversationOf } from '@shared/extensions/file-selection';
import { fileChangesChannel } from '@shared/core/fs/fsEvents';
import { workspaceBackend, workspaceEvents, workspaceRpc } from '../workspace-backend/workspace-backend';
import { watchWorkspaceDirectory } from '../workspace-backend/watch-directory';
import { parentOf } from '@/lib/remoteFolderPath';
import { readWorkspaceFileBytes, type BegunRead } from '../workspace-backend/read-workspace-bytes';
import { openPathWithFailureToast } from '../stores/open-file-in-file-editor';
import { fileBaseName } from '../stores/workspace-path';
import { getSessionView } from '../stores/session-selectors';
import { getFileKind } from '@renderer/lib/editor/fileKind';
import { FOLDER_APP_FILE_TAB, openFolderInTab } from './file-view-kinds';
import { OpenWithSystemButton } from './open-with-system-button';

interface WorkspaceFileViewProps {
  /** The working copy's root: a folder of it in the path is a way to its list. */
  root?: string;
  /** The tab it is drawn in: editing goes to the folder App in this tab, and reading comes back to it. */
  tabId?: string;
  projectId: string;
  workspaceId: string;
  /** The session whose file this is: its selection's Cite and Annotate go into its conversation. */
  sessionId?: string;
  /** The chat it is opened in (a group's folder beside the group's page): with no session, the selection's conversation. */
  chatId?: string;
  path: string;
  absolutePath: string;
  /** Inside the workspace, main also lets the system open it outside home. */
  inWorkspace: boolean;
  /** The read begun as the file opened (`@@@first-read-early`), taken by its first read. */
  takeBegunRead?: () => BegunRead | undefined;
  onClose: () => void;
}

/**
 * A file of a workspace in the preview a chat's file opens in: its bytes through that workspace (whichever machine it is
 * on), read again when the file changes there. A session's file tab and an App's peek both draw this.
 */
export function WorkspaceFileView({ root, tabId, projectId, workspaceId, sessionId, chatId, path, absolutePath, inWorkspace, takeBegunRead, onClose }: WorkspaceFileViewProps) {
  const { translate } = useSessionMessages();
  const { toast } = useToast();
  // 「打开方式」lists this computer's programs as the project tab's menu does (shared `openInMenuApps`).
  const openInApps = useOpenInMenu();
  const revision = useWorkspacePreviewRevision({ projectId, workspaceId, path, absolutePath, inWorkspace });
  const file = useMemo<HostedPreviewFile>(() => {
    const fileName = fileBaseName(path);
    const conversation = selectionConversationOf({ session: sessionId, chat: chatId });
    // Named where it is: its path on the machine it is on (file-selection.ts), the same for a cite and a comment.
    const reference = { name: fileName, target: absolutePath };
    const { elsewhere } = workspaceBackend(projectId);
    const kind = getFileKind(path);
    const editable = !!sessionId && (kind === 'html' || kind === 'csv' || kind === 'svg');
    const download = () => {
      // A session's file is copied to disk by main, any size; only a project's own folder (no session) is read here.
      if (sessionId) void downloadSessionFile(sessionId, inWorkspace ? path : absolutePath, fileName);
      else void readWorkspaceFileBytes(projectId, workspaceId, path, inWorkspace).then((blob) => downloadBlob(blob, fileName)).catch((error: unknown) => toast({ title: translate('remoteFiles.downloadFailed', { name: fileName }), description: messageForUser(error), variant: 'destructive' }));
    };
    return {
      kind: 'file',
      fileName,
      mimeType: mimeTypeFromName(fileName) ?? 'application/octet-stream',
      sizeBytes: 0,
      source: {
        kind: 'hosted',
        key: `${workspaceId}:${path}@${revision}`,
        read: () => readWorkspaceFileBytes(projectId, workspaceId, path, inWorkspace, takeBegunRead?.()),
        registerHtml: (documentHtml) => registerHtmlPreview(documentHtml, (content) => workspaceRpc(projectId).files.createPreview(projectId, workspaceId, absolutePath, content)),
        // One cite for a selection and the file menu's 引用: the session's draft, the file named by its path on its machine.
        quote: (selection) => conversation ? citeIntoConversation(conversation, selectionCite(conversation, reference, selection && viewerPick(selection))) : Promise.resolve(),
        selectable: { conversation, file: reference, cite: (cite) => conversation ? citeIntoConversation(conversation, cite) : undefined, sends: true },
        ...(sessionId ? { annotation: { sessionId, path } } : {}),
        // On another machine this computer's programs cannot reach it: it is downloaded instead.
        ...(elsewhere ? {} : localWorkspaceFileOpenActions(
          { projectId, workspaceId, absolutePath, inWorkspace }, openInApps, translate, toast,
        )),
        // On this computer the system's program takes it; from another machine it is downloaded (outside the workspace there: read back here).
        unreadableAction: elsewhere
          ? <Button size="sm" variant="outline" className="mt-4" onClick={download}>{translate('file.downloadInstead')}</Button>
          : <OpenWithSystemButton absolutePath={absolutePath} {...(inWorkspace ? { workspace: { projectId, workspaceId } } : {})} />,
        folders: workspacePreviewFolders({ root, tabId, projectId, sessionId, absolutePath, inWorkspace }),
        ...(editable ? { edit: () => getSessionView(projectId, sessionId!)?.paneLayout.open(FOLDER_APP_FILE_TAB, { filePath: absolutePath }, { from: tabId ?? null, intent: 'navigate' }) } : {}),
        download,
      },
    };
  }, [root, tabId, projectId, workspaceId, sessionId, chatId, path, absolutePath, inWorkspace, takeBegunRead, revision, translate, toast, openInApps]);
  return <MessageFilePreview fill tabbed readOnly={!sessionId} file={file} onClose={onClose} />;
}

function useWorkspacePreviewRevision(
  { projectId, workspaceId, path, absolutePath, inWorkspace }: Pick<WorkspaceFileViewProps, 'projectId' | 'workspaceId' | 'path' | 'absolutePath' | 'inWorkspace'>,
): number {
  const [revision, setRevision] = useState(0);
  // What it re-reads on: the change feed, which on Linux only carries directories someone watches.
  useEffect(() => {
    // A peek's path is the machine's own (a Windows one keeps its backslashes); one with no separator names no directory.
    if (!inWorkspace || !/[\\/]/.test(absolutePath)) return;
    return watchWorkspaceDirectory(projectId, workspaceId, parentOf(absolutePath));
  }, [projectId, workspaceId, absolutePath, inWorkspace]);
  useEffect(
    () =>
      workspaceEvents.on(fileChangesChannel, ({ workspaceId: changed, update }) => {
        if (changed !== workspaceId) return;
        if (update.kind === 'resync' || update.changes.some((change) => change.path === path)) setRevision((n) => n + 1);
      }),
    [workspaceId, path],
  );
  return revision;
}

function localWorkspaceFileOpenActions(
  { projectId, workspaceId, absolutePath, inWorkspace }: Pick<WorkspaceFileViewProps, 'projectId' | 'workspaceId' | 'absolutePath' | 'inWorkspace'>,
  openInApps: ReturnType<typeof useOpenInMenu>,
  translate: ReturnType<typeof useSessionMessages>['translate'],
  toast: ReturnType<typeof useToast>['toast'],
): Pick<HostedPreviewFile['source'], 'openExternal' | 'openIn'> {
  return {
    openExternal: () => void openPathWithFailureToast(absolutePath, inWorkspace ? { projectId, workspaceId } : undefined),
    // 「用 VS Code、访达、终端打开」: this computer's programs, as the project tab's menu lists them.
    ...(openInApps ? { openIn: openInApps.map(({ id, label }) => ({
      key: id,
      label: translate('titlebar.openIn', { app: label }),
      open: () => void rpc.app.openIn({ app: id, path: absolutePath }).then((result) => {
        if (!result?.success) toast({
          title: translate('titlebar.openInFailed', { app: label }),
          description: messageForUser(result?.error),
          variant: 'destructive',
        });
      }),
    })) } : {}),
  };
}

function workspacePreviewFolders(
  { root, tabId, projectId, sessionId, absolutePath, inWorkspace }: Pick<WorkspaceFileViewProps, 'root' | 'tabId' | 'projectId' | 'sessionId' | 'absolutePath' | 'inWorkspace'>,
) {
  return absolutePath.split(/[\\/]/).slice(0, -1).map((name, index, parts) => {
    const here = parts.slice(0, index + 1).join('/');
    const inside = root !== undefined && sessionId && tabId && inWorkspace && (here === root || here.startsWith(`${root}/`));
    if (!inside) return { name };
    return {
      name,
      open: () => {
        const view = getSessionView(projectId, sessionId);
        if (view) openFolderInTab(view.paneLayout, tabId, here.slice(root.length + 1));
      },
    };
  });
}

function useOpenInMenu(): { id: OpenInAppId; label: string }[] | null {
  const apps = useOpenInApps();
  const openIn = useReplica(appSettingsModel, ['openIn', LOCAL_SETTINGS_HOST_KEY]) as Reading<SettingsMeta<'openIn'>>;
  const terminal = useReplica(appSettingsModel, ['terminal', LOCAL_SETTINGS_HOST_KEY]) as Reading<SettingsMeta<'terminal'>>;
  return useMemo(() => {
    if (apps.state !== 'value' || openIn.state !== 'value' || terminal.state !== 'value') return null;
    return openInMenuApps({
      installed: apps.value.availability,
      hidden: openIn.value.value.hidden,
      terminalEnabled: terminal.value.value.enabled === true,
      defaultApp: openIn.value.value.default,
    }).map((app) => ({ id: app.id, label: apps.value.labels[app.id] ?? app.label }));
  }, [apps, openIn, terminal]);
}
