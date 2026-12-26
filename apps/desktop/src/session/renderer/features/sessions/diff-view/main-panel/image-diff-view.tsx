import type { Result } from '@gugu/session-shared';
import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { ReadingSlot } from '@/components/ui/ReadingSlot';
import { ofMachine, replica, useReplica, valueOf, type Reading } from '@/lib/replica';
import { useWorkspace } from '@renderer/features/sessions/session-view-context';
import { MicroLabel } from '@renderer/lib/ui/label';
import { formatBytes } from '@renderer/utils/formatBytes';
import {
  HEAD_REF,
  type ImageReadResult,
  type ImageUnavailableReason,
} from '@shared/core/git/types';
import { gitRefToString } from '@shared/core/git/utils';
import type { ActiveFile } from '@shared/view-state';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { workspaceRpc } from '@renderer/features/sessions/workspace-backend/workspace-backend';
import { IMAGE_RETRY_DELAYS_MS, workspaceImage, type WorkspaceImage } from '@renderer/features/sessions/workspace-backend/workspace-image';

interface ImageDiffViewProps {
  projectId: string;
  workspaceId: string;
  activeFile: ActiveFile;
}

type SideState =
  | { status: 'ready'; dataUrl: string; mimeType: string; size: number }
  | { status: 'missing' }
  | { status: 'unavailable'; reason: ImageUnavailableReason };

type Side = 'original' | 'modified';

function unavailableMessageKey(reason: ImageUnavailableReason) {
  switch (reason) {
    case 'ssh':
      return 'diff.imageUnavailableSsh';
    case 'unsupported':
      return 'diff.imageUnsupported';
    case 'too-large':
      return 'diff.imageTooLarge';
    case 'lfs-pointer':
      return 'diff.imageLfsPointer';
    case 'git-error':
      return 'diff.imageUnavailable';
  }
}

function fromImageReadResult(result: ImageReadResult): SideState {
  switch (result.kind) {
    case 'image':
      return {
        status: 'ready',
        dataUrl: result.image.dataUrl,
        mimeType: result.image.mimeType,
        size: result.image.size,
      };
    case 'missing':
      return { status: 'missing' };
    case 'unavailable':
      return { status: 'unavailable', reason: result.reason };
  }
}

/** Right after a write a side can briefly fail to read (file mid-write, index mid-update): retried. */
class TransientImageError extends Error {}

type ImageRpcResult = Result<{ result: ImageReadResult }, unknown>;

async function loadGitImage(call: () => Promise<ImageRpcResult>): Promise<SideState> {
  const res = await call();
  if (!res.success) throw new TransientImageError('Failed to load image', { cause: res.error });
  return fromImageReadResult(res.data.result);
}

function loadFromRef(
  projectId: string,
  workspaceId: string,
  filePath: string,
  ref: string
): Promise<SideState> {
  return loadGitImage(() =>
    workspaceRpc(projectId).gitWorktree.getImageAtRef(projectId, workspaceId, filePath, ref)
  );
}

type ImageFile = { path: string; group: ActiveFile['group']; originalRef: string; modifiedRef: string | null };

function loadOriginal(
  projectId: string,
  workspaceId: string,
  activeFile: ImageFile
): Promise<SideState> {
  const ref = activeFile.group === 'staged' ? gitRefToString(HEAD_REF) : activeFile.originalRef;
  return loadFromRef(projectId, workspaceId, activeFile.path, ref);
}

async function loadModified(
  projectId: string,
  workspaceId: string,
  activeFile: ImageFile
): Promise<SideState> {
  const state = await (() => {
    switch (activeFile.group) {
      case 'staged':
        return loadGitImage(() =>
          workspaceRpc(projectId).gitWorktree.getImageAtIndex(projectId, workspaceId, activeFile.path)
        );
      // 'disk' is read through workspaceImage (the component's own reading); a ref otherwise.
      default:
        return loadFromRef(projectId, workspaceId, activeFile.path, activeFile.modifiedRef ?? gitRefToString(HEAD_REF));
    }
  })();
  if (state.status === 'unavailable' && state.reason === 'git-error') throw new TransientImageError('Preview unavailable');
  return state;
}

/** Keyed by what names its bytes; bytes that change in place add the worktree's status revision. */
const imageDiffSide = replica({
  name: 'imageDiffSide',
  ...ofMachine,
  read: (_owner, projectId: string, workspaceId: string, side: Side, activeFile: ImageFile, _revision: number): Promise<SideState> =>
    side === 'original' ? loadOriginal(projectId, workspaceId, activeFile) : loadModified(projectId, workspaceId, activeFile),
  fresh: Infinity,
  keep: 60_000,
  retry: IMAGE_RETRY_DELAYS_MS.length,
  retryDelay: (attempt) => IMAGE_RETRY_DELAYS_MS[Math.min(attempt, IMAGE_RETRY_DELAYS_MS.length - 1)]!,
});

function sideOf(reading: Reading<WorkspaceImage | null>): Reading<SideState> {
  if (reading.state !== 'value') return reading;
  return { ...reading, value: reading.value ? { status: 'ready', ...reading.value } : { status: 'missing' } };
}

function ImageSidePanel({ label, reading, side }: { label: string; reading: Reading<SideState>; side: Side }) {
  const { translate } = useSessionMessages();
  const state = valueOf(reading);
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-baseline gap-2 border-b border-border px-4 py-2">
        <span className="font-sans text-xs text-foreground-muted">{label}</span>
        {state?.status === 'ready' && (
          // 一次性 10px caption → MicroLabel(design.md Reject:tiny muted prose);
          // 字节数是「数」,mono 才是它的家(design.md:mono 唯一的活是命令/包名/路径/
          // 标识符/版本号/计数)—— 2026-09-22 两条一起改。
          <MicroLabel className="font-mono">{formatBytes(state.size)}</MicroLabel>
        )}
      </div>
      <div className="flex flex-1 items-center justify-center overflow-auto p-4">
        <ReadingSlot reading={reading} placeholder="h-40 w-40"
          failed={(error) => (error instanceof TransientImageError ? translate(unavailableMessageKey('git-error')) : error.message)}>
          {(value) => <ImageSideContent state={value} side={side} />}
        </ReadingSlot>
      </div>
    </div>
  );
}

function ImageSideContent({ state, side }: { state: SideState; side: Side }) {
  const { translate } = useSessionMessages();
  switch (state.status) {
    case 'missing':
      return (
        <div className="text-center text-xs text-foreground-muted">
          {translate(side === 'original' ? 'diff.fileAdded' : 'diff.fileDeleted')}
        </div>
      );
    case 'unavailable':
      return (
        <div className="text-center text-xs text-foreground-muted">{translate(unavailableMessageKey(state.reason))}</div>
      );
    case 'ready':
      return <PreviewImage state={state} alt={side} />;
  }
}

function PreviewImage({
  state,
  alt,
}: {
  state: Extract<SideState, { status: 'ready' }>;
  alt: string;
}) {
  const { translate } = useSessionMessages();
  const [decodeFailed, setDecodeFailed] = useState(false);

  if (decodeFailed) {
    return <div className="text-center text-xs text-foreground-muted">{translate('diff.imageDecodeFailed')}</div>;
  }

  return (
    <img
      key={state.dataUrl}
      src={state.dataUrl}
      alt={alt}
      className="max-h-full max-w-full object-contain"
      onError={() => setDecodeFailed(true)}
    />
  );
}

export const ImageDiffView = observer(function ImageDiffView({
  projectId,
  workspaceId,
  activeFile,
}: ImageDiffViewProps) {
  const { translate } = useSessionMessages();
  const workspace = useWorkspace();
  const git = workspace.gitWorktree;

  // Plain data: the pane's file may be observable.
  const file: ImageFile = {
    path: activeFile.path,
    group: activeFile.group,
    originalRef: gitRefToString(activeFile.originalRef),
    modifiedRef: activeFile.modifiedRef ? gitRefToString(activeFile.modifiedRef) : null,
  };

  // For disk/staged groups a ref's bytes can change without the file changing
  // (a commit moving HEAD, a re-stage). Pinning to statusRevision reruns the
  // load whenever GitWorktreeStore observes an fs-watch or index event.
  const reactiveRevision =
    activeFile.group === 'disk' || activeFile.group === 'staged' ? git.statusRevision : 0;

  const original = useReplica(imageDiffSide, [projectId, workspaceId, 'original', file, reactiveRevision]);
  // The working tree's image is the workspace's own (one read, kept current by the file feed); a ref's is the diff's.
  const onDisk = useReplica(workspaceImage, file.group === 'disk' ? [projectId, workspaceId, file.path] : null);
  const atRef = useReplica(imageDiffSide, file.group === 'disk' ? null : [projectId, workspaceId, 'modified', file, reactiveRevision]);
  const modified = file.group === 'disk' ? sideOf(onDisk) : atRef;

  return (
    <div className="flex h-full min-h-0 w-full">
      <ImageSidePanel label={translate('diff.original')} reading={original} side="original" />
      <div className="w-px shrink-0 bg-border" />
      <ImageSidePanel label={translate('diff.modified')} reading={modified} side="modified" />
    </div>
  );
});
