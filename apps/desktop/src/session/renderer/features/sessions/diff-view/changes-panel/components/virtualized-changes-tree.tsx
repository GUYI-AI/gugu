import { GrowingList } from '@gugu/session-ui/react/growing-list';
import { ChevronDown, ChevronRight } from '@/lib/icons'
import { useCallback, useMemo } from 'react';
import { useWorkspace } from '@/lib/workspace/workspace';
import { useSessionViewContext } from '@renderer/features/sessions/session-view-context';
import {
  buildNestedVisibleRows,
  isChainExpanded,
  type TreeRow,
} from '@renderer/features/sessions/file-tree/tree-utils';
import { FileMark, FolderMark } from '@gugu/session-ui/file-mark';
import { cn } from '@renderer/utils/utils';
import { CHANGE_ROW_HEIGHT, ChangeStatusAffordance, type ChangeRow } from './changes-list-item';
import type { VirtualizedChangesListProps } from './virtualized-changes-list';
import { buildChangesTree } from './changes-tree-utils';

import { STATE_LAYERS } from '@renderer/lib/ui/state-layers';

const NO_FOLDS: readonly string[] = [];

export function VirtualizedChangesTree<T extends ChangeRow>({
  changes,
  rootPath,
  onSelectChange,
  onDoubleClickChange,
  isSelected,
  onToggleSelect,
  onPrefetch,
  activePath,
  className,
  foldKey = 'changes',
}: VirtualizedChangesListProps<T>) {
  // Folded folders are in the session's workspace node: they stay folded after a restart. Paths not in the tree now are kept
  // (the changes load after the first frame).
  const { sessionId } = useSessionViewContext();
  const [folds, setFolds] = useWorkspace<readonly string[]>(['sessions', sessionId], `folds:${foldKey}`, NO_FOLDS);
  const collapsedPaths = useMemo(() => new Set(folds), [folds]);

  const tree = useMemo(() => buildChangesTree(changes, rootPath), [changes, rootPath]);

  const expandedPaths = useMemo(() => {
    const expanded = new Set<string>();
    for (const path of tree.directoryPaths) {
      if (!collapsedPaths.has(path)) expanded.add(path);
    }
    return expanded;
  }, [tree.directoryPaths, collapsedPaths]);

  const visibleRows = useMemo(
    () => buildNestedVisibleRows(tree.rootNodes, expandedPaths),
    [tree, expandedPaths]
  );

  const toggleChain = useCallback((chain: readonly { path: string }[], expanded: boolean) => {
    const next = new Set(collapsedPaths);
    for (const segment of chain) {
      if (expanded) next.add(segment.path);
      else next.delete(segment.path);
    }
    setFolds(next.size ? [...next] : NO_FOLDS);
  }, [collapsedPaths, setFolds]);

  return (
    <GrowingList
      className={cn('h-full overflow-y-auto overflow-x-hidden py-2 px-1 [scrollbar-gutter:stable] pointer-fine:pr-0', className)}
      count={visibleRows.length}
      getKey={(index) => `${visibleRows[index]!.node.type}:${visibleRows[index]!.node.path}`}
      gap={2}
      estimateSize={() => CHANGE_ROW_HEIGHT}
      overscan={5}
      renderLine={(index) => {
          const row = visibleRows[index]!;
          const node = row.node;
          const style: React.CSSProperties = { height: CHANGE_ROW_HEIGHT };
          if (node.type === 'directory') {
            const expanded = isChainExpanded(row.chain, expandedPaths);
            return (
              <DirectoryRow
                key={`${node.type}:${node.path}`}
                row={row}
                isExpanded={expanded}
                onToggle={() => toggleChain(row.chain, expanded)}
                style={style}
              />
            );
          }
          const change = tree.changeByPath.get(node.path);
          if (!change) return null;
          return (
            <FileRow
              key={`${node.type}:${node.path}`}
              row={row}
              change={change}
              isSelected={isSelected?.(change.path) ?? false}
              isActive={change.path === activePath}
              onToggleSelect={onToggleSelect}
              onClick={() => onSelectChange?.(change)}
              onDoubleClick={() => onDoubleClickChange?.(change)}
              onMouseEnter={() => onPrefetch?.(change)}
              style={style}
            />
          );
      }}
    />
  );
}

function DirectoryRow({
  row,
  isExpanded,
  onToggle,
  style,
}: {
  row: TreeRow;
  isExpanded: boolean;
  onToggle: () => void;
  style: React.CSSProperties;
}) {
  const paddingLeft = row.renderDepth * 12 + 4;
  const displayName =
    row.chain.length > 1 ? row.chain.map((segment) => segment.name).join('/') : row.node.name;
  return (
    <button
      type="button"
      onClick={onToggle}
      className="group/item flex h-7 w-full items-center gap-1.5 rounded-md pr-2 select-none hover:bg-row-hover active:bg-row-press"
      style={{ ...style, paddingLeft }}
    >
      <span className="shrink-0 text-foreground-muted">
        {isExpanded ? (
          <ChevronDown className="h-3.5 w-3.5" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5" />
        )}
      </span>
      <FolderMark open={isExpanded} size={16} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate text-left text-sm">{displayName}</span>
    </button>
  );
}

function FileRow({
  row,
  change,
  isSelected,
  isActive,
  onToggleSelect,
  onClick,
  onDoubleClick,
  onMouseEnter,
  style,
}: {
  row: TreeRow;
  change: ChangeRow;
  isSelected: boolean;
  isActive: boolean;
  onToggleSelect?: (path: string) => void;
  onClick: () => void;
  onDoubleClick: () => void;
  onMouseEnter: () => void;
  style: React.CSSProperties;
}) {
  const paddingLeft = row.renderDepth * 12 + 4;
  const node = row.node;
  return (
    <button
      type="button"
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onMouseEnter={onMouseEnter}
      style={{ ...style, paddingLeft }}
      className={cn(
        'group/item flex h-7 w-full select-none items-center gap-2 rounded-md pr-2 hover:bg-row-hover active:bg-row-press',
        isActive && `bg-row-selected hover:bg-row-selected active:bg-row-selected ${STATE_LAYERS}`
      )}
    >
      <span className="inline-block w-3.5 shrink-0" />
      <span className="shrink-0">
        <FileMark name={node.name} size={16} />
      </span>
      <span
        className={cn(
          'min-w-0 flex-1 truncate text-left text-sm',
          change.status === 'deleted' && 'line-through text-foreground-muted'
        )}
      >
        {node.name}
      </span>
      <ChangeStatusAffordance
        change={change}
        filename={node.name}
        isSelected={isSelected}
        onToggleSelect={onToggleSelect}
      />
    </button>
  );
}
