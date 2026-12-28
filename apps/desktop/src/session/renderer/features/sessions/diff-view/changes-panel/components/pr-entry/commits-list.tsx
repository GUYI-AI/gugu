import type { Commit, GitChange, GitObjectRef } from '@gugu/session-core/git';
import { GrowingList } from '@gugu/session-ui/react/growing-list';
import { ChevronDown, ChevronRight } from '@/lib/icons'
import { observer } from 'mobx-react-lite';
import { useMemo, useState } from 'react';
import { usePrefetchDiffModels } from '@renderer/features/sessions/diff-view/changes-panel/hooks/use-prefetch-diff-models';
import { activeDiffResource } from '@renderer/features/sessions/diff-view/pane-selectors';
import {
  useSessionViewContext,
  useWorkspace,
  useWorkspaceId,
  useWorkspaceSurface,
} from '@renderer/features/sessions/session-view-context';
import { EmptyState } from '@renderer/lib/ui/empty-state';
import { RelativeTime } from '@renderer/lib/ui/relative-time';
import { cn } from '@renderer/utils/utils';
import { commitRef, refsEqual } from '@shared/core/git/utils';
import { ChangesListItem } from '../changes-list-item';
import { ReadingSlot } from '@/components/ui/ReadingSlot';
import { retryOf, useReplica } from '@/lib/replica';
import { ReadFailedLine } from '@renderer/lib/ui/read-failed-line';
import { commitFiles } from './use-commit-files';
import { type CommitRange, useCommits } from './use-commits';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

import { STATE_LAYERS } from '@renderer/lib/ui/state-layers';

const ESTIMATED_COMMIT_ROW_HEIGHT = 43;
const COMMIT_ROW_GAP = 4;

type CommitListEmptyState = {
  label: string;
  description: string;
};

type ExpandedCommitState = {
  rangeIdentity: string;
  hashes: ReadonlySet<string>;
};

const EMPTY_EXPANDED_HASHES: ReadonlySet<string> = new Set();

function commitRangeIdentity(range: CommitRange | undefined): string {
  if (!range) return 'none';
  return `${range.source}:${range.baseRefOid}:${range.headRefOid}`;
}

export const CommitRangeCommitsList = observer(function CommitRangeCommitsList({
  range,
  emptyState,
}: {
  range: CommitRange | undefined;
  emptyState?: CommitListEmptyState;
}) {
  const { projectId } = useSessionViewContext();
  const workspaceId = useWorkspaceId();
  const rangeIdentity = commitRangeIdentity(range);
  const [expanded, setExpanded] = useState<ExpandedCommitState>(() => ({
    rangeIdentity,
    hashes: new Set(),
  }));
  const { translate } = useSessionMessages();
  const empty = emptyState ?? { label: translate('pr.noCommits'), description: translate('pr.noCommitsAvailable') };
  const { first, pages, more, loadingMore, moreFailed } = useCommits(projectId, workspaceId, range);
  const commits = pages.flatMap((page) => page.commits);
  const expandedHashes =
    expanded.rangeIdentity === rangeIdentity ? expanded.hashes : EMPTY_EXPANDED_HASHES;
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);

  const toggleExpanded = (hash: string) => {
    setExpanded((current) => {
      const currentHashes =
        current.rangeIdentity === rangeIdentity ? current.hashes : EMPTY_EXPANDED_HASHES;
      const next = new Set(currentHashes);
      if (next.has(hash)) {
        next.delete(hash);
      } else {
        next.add(hash);
      }
      return { rangeIdentity, hashes: next };
    });
  };

  if (!range) return <EmptyState label={empty.label} description={empty.description} />;
  return (
    <ReadingSlot reading={first} placeholder="my-2 h-[125px] w-full" className="px-3 py-2" failed={() => translate('pr.commitsFailed')}>
      {() => commits.length === 0 ? <EmptyState label={empty.label} description={empty.description} /> : (
        <div ref={setScroller} className="h-full overflow-x-hidden overflow-y-auto py-2 [scrollbar-gutter:stable]">
          <GrowingList
            scroller={scroller}
            count={commits.length}
            getKey={(index) => commits[index]?.hash ?? index}
            gap={COMMIT_ROW_GAP}
            estimateSize={() => ESTIMATED_COMMIT_ROW_HEIGHT}
            overscan={5}
            renderLine={(index) => {
              const commit = commits[index]!;
              return (
                <CommitItem
                  commit={commit}
                  isExpanded={expandedHashes.has(commit.hash)}
                  isFirst={index === 0}
                  isLast={index === commits.length - 1}
                  onToggleExpanded={() => toggleExpanded(commit.hash)}
                />
              );
            }}
          />
          {moreFailed ? (
            <ReadFailedLine className="justify-center py-2" message={translate('pr.commitsFailed')} onRetry={retryOf(moreFailed)} />
          ) : (loadingMore || more) && (
            <div className="flex justify-center py-2">
              <button
                className="hover:bg-row-hover active:bg-row-press rounded-md px-3 py-1 text-xs text-foreground-muted hover:text-foreground"
                onClick={more ?? undefined}
                disabled={loadingMore}
              >
                {translate(loadingMore ? 'pr.loadingMore' : 'pr.loadMore')}
              </button>
            </div>
          )}
        </div>
      )}
    </ReadingSlot>
  );
});

function CommitItem({
  commit,
  isExpanded,
  isFirst,
  isLast,
  onToggleExpanded,
}: {
  commit: Commit;
  isExpanded: boolean;
  isFirst: boolean;
  isLast: boolean;
  onToggleExpanded: () => void;
}) {
  const shortHash = commit.hash.slice(0, 7);

  return (
    <div className="flex items-stretch">
      <div className="relative ml-3 w-4 shrink-0">
        <div
          className={cn(
            'absolute left-1/2 top-0 h-[19px] w-px -translate-x-1/2 bg-border',
            isFirst && 'invisible'
          )}
        />
        <div className="absolute top-[19px] left-1/2 size-1.5 -translate-x-1/2 rounded-full bg-foreground-passive" />
        <div
          className={cn(
            'absolute bottom-0 left-1/2 top-[25px] w-px -translate-x-1/2 bg-border',
            isLast && 'invisible'
          )}
        />
      </div>
      <div className="min-w-0 flex-1 pr-1 pointer-fine:pr-0">
        <button
          className={cn(
            'group flex w-full rounded-md px-2 py-1 text-left hover:bg-row-hover active:bg-row-press',
            isExpanded && `bg-background-1 hover:bg-background-1 active:bg-background-1 ${STATE_LAYERS}`
          )}
          onClick={onToggleExpanded}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm">{commit.subject}</span>
            <span className="flex min-w-0 items-center gap-1 text-xs text-foreground-muted">
              <span className="min-w-0 truncate font-medium">{commit.author}</span>
              {' '}
              <RelativeTime compact value={commit.date} className="text-foreground-muted" />
              {' '}
              <span className="font-mono text-foreground-passive">{shortHash}</span>
              {isExpanded ? (
                <ChevronDown className="size-3.5 shrink-0 text-foreground-muted" />
              ) : (
                <ChevronRight className="size-3.5 shrink-0 text-foreground-muted" />
              )}
            </span>
          </span>
        </button>
        {isExpanded && <CommitFilesList commit={commit} />}
      </div>
    </div>
  );
}

const parentShaForCommit = (commit: Commit): string | null => commit.parents[0] ?? null;

const parentRefForCommit = (commit: Commit): GitObjectRef =>
  commitRef(parentShaForCommit(commit) ?? `${commit.hash}^`);

const commitRefForCommit = (commit: Commit): GitObjectRef => commitRef(commit.hash);

const refsMatch = (left: GitObjectRef | undefined, right: GitObjectRef): boolean =>
  left !== undefined && refsEqual(left, right);

const CommitFilesList = observer(function CommitFilesList({ commit }: { commit: Commit }) {
  const { translate } = useSessionMessages();
  const { projectId } = useSessionViewContext();
  const workspaceId = useWorkspaceId();
  const workspace = useWorkspace();
  const sessionView = useWorkspaceSurface();
  const originalRef = useMemo(() => parentRefForCommit(commit), [commit]);
  const modifiedRef = useMemo(() => commitRefForCommit(commit), [commit]);
  const originalSha = useMemo(() => parentShaForCommit(commit), [commit]);
  const files = useReplica(commitFiles, [projectId, workspaceId, commit.hash]);
  const prefetchDiff = usePrefetchDiffModels(
    projectId,
    workspaceId,
    'git',
    originalRef,
    modifiedRef
  );

  const _activeDiff = activeDiffResource(sessionView.activePane);
  const activePath =
    _activeDiff?.diffGroup === 'git' &&
    refsEqual(_activeDiff.originalRef, originalRef) &&
    refsMatch(_activeDiff.modifiedRef, modifiedRef)
      ? _activeDiff.path
      : undefined;

  const openPreview = (change: GitChange) => {
    sessionView.activePane.open(
      'diff',
      {
        activeFile: {
          path: change.path,
          type: 'git',
          group: 'git',
          originalRef,
          modifiedRef,
          commitOriginalSha: originalSha,
          commitModifiedSha: commit.hash,
        },
        status: change.status,
      },
      { intent: 'navigate' }
    );
  };

  const openDiff = (change: GitChange) => {
    sessionView.activePane.open(
      'diff',
      {
        activeFile: {
          path: change.path,
          type: 'git',
          group: 'git',
          originalRef,
          modifiedRef,
          commitOriginalSha: originalSha,
          commitModifiedSha: commit.hash,
        },
        status: change.status,
      },
      { intent: 'newTab' }
    );
  };

  return (
    <div className="pb-1">
      <ReadingSlot reading={files} placeholder="h-7 w-full" className="py-1" failed={() => translate('pr.filesFailed')}>
        {(changes) => changes.length === 0 ? <div className="px-2 py-1 text-xs text-foreground-passive">{translate('pr.noFileChanges')}</div> : (
          <div className="flex flex-col gap-0.5">
            {changes.map((change) => (
              <ChangesListItem
                key={change.path}
                change={change}
                rootPath={workspace.path}
                isActive={change.path === activePath}
                className="h-7"
                onClick={() => openPreview(change)}
                onDoubleClick={() => openDiff(change)}
                onMouseEnter={() => prefetchDiff(change.path)}
              />
            ))}
          </div>
        )}
      </ReadingSlot>
    </div>
  );
});
