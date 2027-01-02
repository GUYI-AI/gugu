import { useEffect, useMemo, useState } from 'react';
import { MessageFilePreview, type HostedPreviewFile } from '@/components/chat/MessageFilePreview';
import { downloadBlob } from '@/lib/download';
import { keepFile } from '@/lib/files/keepFile';
import { messageForUser } from '@/lib/userFacingError';
import { useToast } from '@renderer/lib/hooks/use-toast';
import { downloadSessionFile } from '@renderer/features/remote-hosts/workspace/remote-file-actions';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { registerHtmlPreview } from '@/components/preview/html-preview-registration';
import { mimeTypeFromName } from '@gugu/core/shared/imageMime.mjs';
import { citeIntoConversation } from '@renderer/lib/editor/cite-into-conversation';
import { selectionCite, viewerPick } from '@/components/preview/quote-preview-file';
import { selectionConversationOf } from '@shared/extensions/file-selection';
import { workspaceBackend } from '../workspace-backend/workspace-backend';
import { watchWorkspacePath } from '../workspace-backend/watch-directory';
import { readWorkspaceFileBytes, type BegunRead } from '../workspace-backend/read-workspace-bytes';
import { openPathWithFailureToast } from '@renderer/lib/local-file-actions';
import { showLocalPath } from '@/lib/messages/followMessageLink';
import { fileBaseName } from '../stores/workspace-path';
import { getSessionView } from '../stores/session-selectors';
import { getFileKind } from '@renderer/lib/editor/fileKind';
import { FOLDER_APP_FILE_TAB, openFolderInTab } from './file-view-kinds';
import { OpenWithSystemButton } from './open-with-system-button';

/** Root and tab keep navigation in the workspace; session or chat owns the selection. */
interface WorkspaceFileViewProps {
  root?: string;
  tabId?: string;
  projectId: string;
  workspaceId: string;
  sessionId?: string;
  chatId?: string;
  path: string;
  absolutePath: string;
  /** Inside the workspace, main also lets the system open it outside home. */
  inWorkspace: boolean;
  /** The read begun as the file opened (`@@@first-read-early`), taken by its first read. */
  takeBegunRead?: () => BegunRead | undefined;
  onClose: () => void;
}

/** Session tabs and App peeks read in the host workspace and follow its change feed. */
export function WorkspaceFileView({ root, tabId, projectId, workspaceId, sessionId, chatId, path, absolutePath, inWorkspace, takeBegunRead, onClose }: WorkspaceFileViewProps) {
  const { translate } = useSessionMessages();
  const { toast } = useToast();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!inWorkspace || !/[\\/]/.test(absolutePath)) return;
    return watchWorkspacePath(projectId, workspaceId, absolutePath, () => setRevision(n => n + 1));
  }, [projectId, workspaceId, absolutePath, inWorkspace]);
  const file = useMemo<HostedPreviewFile>(() => {
    const fileName = fileBaseName(path);
    const conversation = selectionConversationOf({ session: sessionId, chat: chatId });
    const reference = { name: fileName, target: absolutePath };
    const { elsewhere } = workspaceBackend(projectId);
    const workspace = inWorkspace ? { projectId, workspaceId } : undefined;
    const localOpenActions = () => ({
      openExternal: () => void openPathWithFailureToast(absolutePath, workspace),
      local: { kind: 'local' as const, path: absolutePath, open: true, reveal: () => showLocalPath(absolutePath) },
    });
    const folders = absolutePath.split(/[\\/]/).slice(0, -1).map((name, index, parts) => {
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
    const download = () => {
      // A session's file is copied to disk by main, any size; only a project's own folder (no session) is read here.
      if (sessionId) void downloadSessionFile(sessionId, inWorkspace ? path : absolutePath, fileName);
      else void readWorkspaceFileBytes(projectId, workspaceId, path, inWorkspace).then((blob) => keepFile([], (leave) => downloadBlob(blob, fileName, leave))).catch((error: unknown) => toast({ title: translate('remoteFiles.downloadFailed', { name: fileName }), description: messageForUser(error), variant: 'destructive' }));
    };
    return {
      kind: 'file',
      fileName,
      mimeType: mimeTypeFromName(fileName) ?? 'application/octet-stream',
      sizeBytes: 0,
      source: {
        kind: 'hosted',
        key: `${workspaceId}:${path}@${revision}`,
        read: (progress) => readWorkspaceFileBytes(projectId, workspaceId, path, inWorkspace, takeBegunRead?.(), progress),
        registerHtml: (documentHtml) => registerHtmlPreview(documentHtml, (content) => workspaceBackend(projectId).createPreview(projectId, workspaceId, absolutePath, content)),
        quote: (selection) => conversation ? citeIntoConversation(conversation, selectionCite(conversation, reference, selection && viewerPick(selection))) : Promise.resolve(),
        selectable: { conversation, file: reference, cite: (cite) => conversation ? citeIntoConversation(conversation, cite) : undefined, sends: true },
        ...(sessionId ? { annotation: { sessionId, path } } : {}),
        // The local system cannot open a path on another machine. Offer downloading its bytes instead.
        ...(elsewhere ? {} : localOpenActions()),
        unreadableAction: elsewhere
          ? <Button size="sm" variant="outline" onClick={download}>{translate('file.downloadInstead')}</Button>
          : <OpenWithSystemButton absolutePath={absolutePath} {...(workspace ? { workspace } : {})} />,
        folders,
        // A file outside the working copy is only read (`@@@outside-file`): no edit.
        ...(sessionId && inWorkspace && ['html', 'csv', 'svg'].includes(getFileKind(path)) ? { edit: () => getSessionView(projectId, sessionId)?.paneLayout.open(FOLDER_APP_FILE_TAB, { filePath: absolutePath }, { from: tabId ?? null, intent: 'navigate' }) } : {}),
        download,
      },
    };
  }, [root, tabId, projectId, workspaceId, sessionId, chatId, path, absolutePath, inWorkspace, takeBegunRead, revision, translate, toast]);
  return <MessageFilePreview fill tabbed readOnly={!sessionId} file={file} onClose={onClose} />;
}
