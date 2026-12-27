import { observer } from 'mobx-react-lite';
import { useEffect } from 'react';
import { ImageDiffView } from '@renderer/features/sessions/diff-view/main-panel/image-diff-view';
import { diskDiffReading, useDiskDiffModels } from './disk-diff-reading';
import { retryOf, useReplica, useReplicaFetching } from '@/lib/replica';
import type { DiffTabResource } from '@renderer/features/sessions/diff-view/stores/diff-tab-resource';
import {
  useSessionViewContext,
  useWorkspace,
  useWorkspaceId,
  useWorkspaceSurface,
} from '@renderer/features/sessions/session-view-context';
import { CodeMirrorDiffEditor } from '@renderer/lib/codemirror/diff-editor';
import { HtmlContentRenderer } from '@renderer/lib/editor/html-renderer';
import { resolveWorkspaceResourcePath } from '@renderer/lib/editor/workspace-resource-path';
import { ModelStatusOverlay } from '@renderer/lib/text-model/model-status-overlay';
import { modelRegistry } from '@renderer/lib/text-model/model-registry';
import { buildModelUri } from '@renderer/lib/text-model/model-uri';
import { useModelStatus } from '@renderer/lib/text-model/use-model';
import { ReadFailedLine } from '@renderer/lib/ui/read-failed-line';
import { MarkdownRenderer } from '@renderer/lib/ui/markdown-renderer';
import { fileLanguage } from '@gugu/session-shared/file-language';
import { HEAD_REF, STAGED_REF } from '@shared/core/git/types';
import type { ActiveFile } from '@shared/view-state';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

interface DiffFileRendererProps {
  tab: DiffTabResource;
}

/**
 * Routes a diff tab to the correct renderer based on its renderer kind.
 * Mirrors the FileRenderer pattern for file tabs.
 */
export const DiffFileRenderer = observer(function DiffFileRenderer({ tab }: DiffFileRendererProps) {
  const { translate } = useSessionMessages();
  const { projectId } = useSessionViewContext();
  const workspaceId = useWorkspaceId();

  switch (tab.renderer.kind) {
    case 'text':
      return <TextDiffRenderer tab={tab} />;
    case 'image': {
      const activeFile = tabToActiveFile(tab);
      return (
        <ImageDiffView
          key={`${workspaceId}:${tab.diffGroup}:${tab.path}`}
          projectId={projectId}
          workspaceId={workspaceId}
          activeFile={activeFile}
        />
      );
    }
    case 'binary':
      return (
        <div className="text-foreground-muted flex h-full items-center justify-center px-4 text-center text-xs">
          {translate('diff.binaryNoDiff')}
        </div>
      );
  }
});

/** Owns text diff model registration and preview rendering. */
const TextDiffRenderer = observer(function TextDiffRenderer({ tab }: DiffFileRendererProps) {
  const { projectId } = useSessionViewContext();
  const workspaceId = useWorkspaceId();
  const diffView = useWorkspaceSurface().diffView;
  const { translate } = useSessionMessages();

  const root = `workspace:${workspaceId}`;
  const uri = buildModelUri(root, tab.path);
  const language = fileLanguage(tab.path) ?? 'text';

  const originalUri = (() => {
    if (tab.diffGroup === 'disk') {
      return modelRegistry.toGitUri(uri, STAGED_REF);
    }
    if (tab.diffGroup === 'git' || tab.diffGroup === 'pr') {
      return modelRegistry.toGitUri(uri, tab.originalRef);
    }
    return modelRegistry.toGitUri(uri, HEAD_REF);
  })();

  const modifiedUri = (() => {
    if (tab.diffGroup === 'staged') return modelRegistry.toGitUri(uri, STAGED_REF);
    if (tab.diffGroup === 'pr') {
      return modelRegistry.toGitUri(uri, tab.modifiedRef ?? HEAD_REF);
    }
    if (tab.diffGroup === 'git') {
      return modelRegistry.toGitUri(uri, tab.modifiedRef ?? HEAD_REF);
    }
    return uri;
  })();

  const disk = tab.diffGroup === 'disk';
  const deleted = tab.status === 'deleted';
  const diskKey: [string, string, string] | null = disk && !deleted ? [projectId, workspaceId, tab.path] : null;
  const reading = useReplica(diskDiffReading, diskKey);
  const readingDisk = useReplicaFetching(diskDiffReading, diskKey);
  const diskRead = deleted ? null : reading.state === 'value' ? reading.value : undefined;
  useDiskDiffModels(disk, projectId, workspaceId, root, tab.path, language, diskRead);

  useEffect(() => {
    if (tab.diffGroup === 'disk') {
      void modelRegistry
        .registerModel(projectId, workspaceId, root, tab.path, language, 'git', STAGED_REF)
        .catch(() => {});
    } else if (tab.diffGroup === 'staged') {
      void modelRegistry
        .registerModel(projectId, workspaceId, root, tab.path, language, 'git', HEAD_REF)
        .catch(() => {});
      void modelRegistry
        .registerModel(projectId, workspaceId, root, tab.path, language, 'git', STAGED_REF)
        .catch(() => {});
    } else {
      void modelRegistry
        .registerModel(projectId, workspaceId, root, tab.path, language, 'git', tab.originalRef)
        .catch(() => {});
      const effectiveModifiedRef = tab.modifiedRef ?? HEAD_REF;
      void modelRegistry
        .registerModel(
          projectId,
          workspaceId,
          root,
          tab.path,
          language,
          'git',
          effectiveModifiedRef
        )
        .catch(() => {});
    }

    return () => {
      modelRegistry.unregisterModel(originalUri);
      if (tab.diffGroup !== 'disk') modelRegistry.unregisterModel(modifiedUri);
    };
  }, [
    originalUri,
    modifiedUri,
    language,
    tab.path,
    tab.diffGroup,
    tab.originalRef,
    tab.modifiedRef,
    tab.status,
    projectId,
    workspaceId,
    root,
    uri,
  ]);

  if (!diffView) return null;
  if (diskKey && (reading.state === 'unknown' || (reading.state === 'error' && readingDisk))) {
    return <div className="relative h-full"><ModelStatusOverlay status="loading" /></div>;
  }
  if (diskKey && reading.state !== 'unknown' && reading.error) {
    return <ReadFailedLine className="h-full justify-center" message={translate('session.readFileFailed')} onRetry={retryOf(reading)} />;
  }

  if (tab.viewMode === 'preview' && tab.renderer.kind === 'text' && tab.renderer.previewKind) {
    return (
      <DiffContentPreview
        tab={tab}
        contentUri={modifiedUri}
        previewKind={tab.renderer.previewKind}
      />
    );
  }

  return (
    <div className="file-diff-view flex h-full flex-col">
      <div className="relative min-h-0 flex-1">
        <CodeMirrorDiffEditor
          originalUri={originalUri}
          modifiedUri={modifiedUri}
          diffStyle={diffView.diffStyle}
        />
      </div>
    </div>
  );
});

interface DiffContentPreviewProps {
  tab: DiffTabResource;
  contentUri: string;
  previewKind: 'markdown' | 'html';
}

const DiffContentPreview = observer(function DiffContentPreview({
  tab,
  contentUri,
  previewKind,
}: DiffContentPreviewProps) {
  const { translate } = useSessionMessages();
  const { projectId } = useSessionViewContext();
  const workspaceId = useWorkspaceId();
  const workspacePath = useWorkspace().path;
  const surface = useWorkspaceSurface();
  const status = useModelStatus(contentUri);
  void modelRegistry.bufferVersions.get(contentUri);

  if (tab.status === 'deleted') {
    return (
      <div className="text-foreground-muted flex h-full items-center justify-center px-4 text-center text-xs">
        {translate('diff.deletedNoPreview')}
      </div>
    );
  }

  if (status !== 'ready') {
    return (
      <div className="relative h-full bg-background-secondary-1">
        <ModelStatusOverlay status={status} />
      </div>
    );
  }

  const content = modelRegistry.getModelByUri(contentUri)?.getValue() ?? '';

  if (previewKind === 'html') {
    return <HtmlContentRenderer filePath={tab.path} rawContent={content} />;
  }

  const workspaceImages = {
    projectId,
    workspaceId,
    pathOf: (src: string) => resolveWorkspaceResourcePath({ workspacePath, containingFilePath: tab.path, resourcePath: src }),
  };

  const openWorkspaceLink = (href: string): boolean => {
    const target = resolveWorkspaceResourcePath({
      workspacePath,
      containingFilePath: tab.path,
      resourcePath: href,
    });
    if (!target) return false;
    surface.openFile(target);
    return true;
  };

  return (
    <div className="relative h-full overflow-y-auto bg-background-secondary-1">
      <MarkdownRenderer
        content={content}
        density="comfortable"
        frontmatter
        className="w-full max-w-3xl px-8 py-8"
        workspaceImages={workspaceImages}
        onOpenLink={openWorkspaceLink}
      />
    </div>
  );
});

function tabToActiveFile(tab: DiffTabResource): ActiveFile {
  return {
    path: tab.path,
    type: tab.diffGroup === 'disk' ? 'disk' : 'git',
    group: tab.diffGroup,
    originalRef: tab.originalRef,
    modifiedRef: tab.modifiedRef,
    prNumber: tab.prNumber,
    prBaseOid: tab.prBaseOid,
    prHeadOid: tab.prHeadOid,
    commitOriginalSha: tab.commitOriginalSha,
    commitModifiedSha: tab.commitModifiedSha,
  };
}
