/** @jsxImportSource solid-js */
import { summaryChip } from '@session-chat/components/primitives/summary-chip.css';
import { useChatTranslator } from '@session-chat/localization';
import { runningText } from '@session-chat/styles/effects.css';
import { useCaches } from '@session-chat/components/contexts/CachesContext';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { FileMark, IconError } from '@session-chat/components/primitives/icons';
import { genericFileIcon } from '@session-chat/components/primitives/icons.css';
import { applyTokensToElement } from '@session-chat/core/highlight/apply-tokens';
import type { SharedCaches } from '@session-chat/core/caches';
import { basename } from '@session-chat/lib/path';
import { For, Show, createEffect, onCleanup } from 'solid-js';
import { changedFilePath } from '@gugu/session-core/acp';
import type { ChatDiff } from '@session-chat/model';
import type { DiffLayout, PatchLayout } from './diff.def';
import type { DiffRow } from './diff-lines';
import { diffBodyVisible } from './diff-visibility';
import * as css from './diff.css';

type DiffHeaderProps = { item: ChatDiff; section?: PatchLayout; headerH: number; hasBody: boolean };
function DiffHeader(props: DiffHeaderProps) {
  const commands = useCommands();
  const translate = useChatTranslator();
  const running = () => props.item.status === 'running' && !props.item.awaitingPermission;
  // A one-file patch shows that file's family; a patch over several files has no one family.
  const markName = () => { const changes = props.section?.patch.changes ?? []; return changes.length === 1 ? changedFilePath(changes[0]) ?? '' : ''; };
  const stats = () => props.hasBody && !props.item.awaitingPermission && props.section?.adds !== null && props.section?.dels !== null && ((props.section?.adds ?? 0) > 0 || (props.section?.dels ?? 0) > 0);
  return <div class={css.diffHeader({ hasBody: props.hasBody })} style={{ height: `${props.headerH}px` }} data-patch-scope={props.section?.patch.scope}>
    <FileMark name={markName()} size={12} class={genericFileIcon} />
    <For each={props.section?.patch.changes ?? []}>{change => {
      const path = () => changedFilePath(change);
      const label = () => ('oldPath' in change && typeof change.oldPath === 'string' ? `${basename(change.oldPath)} → ` : '') + (path() ? basename(path()!) : change.operation);
      return <button type="button" data-pane-opener="" class={css.diffFileName} title={path()} data-patch-path={path()} disabled={!path() || !commands().onOpenFile} onClick={() => {
        const target = path(); if (target) commands().onOpenFile?.({ path: target, itemId: props.item.id, source: 'diff' });
      }}><span classList={{ [runningText]: running() }}>{label()}</span></button>;
    }}</For>
    <Show when={stats()}><span class={css.diffAddsCount}>+{props.section?.adds}</span><span class={css.diffDelsCount}>−{props.section?.dels}</span></Show>
    <Show when={props.item.status === 'error'}>
      <Show when={props.item.error}>{reason => <span class={`${summaryChip} ${css.diffPushRight}`} data-slot="tool-call-error" title={reason()}>{reason()}</span>}</Show>
      <span class={css.diffErrorIcon} classList={{ [css.diffPushRight]: !props.item.error }} title={props.item.error ?? translate('transcript.failed')} aria-label={translate('transcript.error')}><IconError /></span>
    </Show>
  </div>;
}

type DiffLinesProps = {
  running?: boolean;
  layout: Pick<PatchLayout, 'previewRows' | 'lang' | 'truncated'>;
  codeLineHeight: () => number;
  caches: Pick<SharedCaches, 'highlightWhenReady'>;
  showMarkers?: boolean;
  /** Full recorded diffs use natural height; transcript previews retain measured rows. */
  wrapLines?: boolean;
  /** The file's own line numbers before each row (its new ones; a removed line has none), in this many digits. */
  numberWidth?: number;
  /** A row's words when they are not its text; '' leaves the row out. */
  rowLabel?: (row: DiffRow, index: number) => string;
  annotationSlots?: (row: DiffRow, index: number, control: HTMLElement, editor: HTMLElement) => void;
};
export function DiffLines(props: DiffLinesProps) {
  const elements = new Map<number, HTMLElement>();
  createEffect(() => {
    if (props.running || !props.layout.lang) return;
    let cancelled = false;
    for (const [index, row] of props.layout.previewRows.entries()) {
      if (row.type === 'meta' || row.type === 'hunk') continue;
      void props.caches.highlightWhenReady(row.text, props.layout.lang).then(result => {
        const el = elements.get(index);
        if (!cancelled && el && result?.lines[0]) applyTokensToElement(el, result.lines[0]);
      });
    }
    onCleanup(() => { cancelled = true; });
  });
  return <div class={css.diffBodyCard} classList={{ [css.wrappedDiffBody]: props.wrapLines }}><div class={css.pdiffBody}>
    <For each={props.layout.previewRows}>{(row, index) => {
      let control: HTMLElement | undefined;
      const annotate = props.annotationSlots && (row.oldIdx !== undefined || row.newIdx !== undefined);
      const label = () => props.rowLabel ? props.rowLabel(row, index()) : row.text;
      return <>
        <div class={css.diffRowClasses[row.type]} classList={{ [css.diffRowLeftOut]: label() === '' && row.type === 'hunk' }} style={props.wrapLines ? { 'min-height': `${props.codeLineHeight()}px` } : { height: `${props.codeLineHeight()}px` }} data-patch-row={row.type} data-old-line={row.oldIdx === undefined ? undefined : row.oldIdx + 1} data-new-line={row.newIdx === undefined ? undefined : row.newIdx + 1}>
          <Show when={props.numberWidth}><span aria-hidden="true" class={`${css.pdiffLine} ${css.diffLineNumber}`} style={{ 'line-height': `${props.codeLineHeight()}px`, width: `calc(${props.numberWidth}ch + 8px)` }}>{row.newIdx === undefined ? '' : row.newIdx + 1}</span></Show>
          {/* Every row keeps the column, so a line that takes no comment starts where the others do. */}
          <Show when={props.annotationSlots}><span class={css.annotationControl} style={{ height: `${props.codeLineHeight()}px` }} ref={el => { if (annotate) control = el; }} /></Show>
          <Show when={props.showMarkers}><span class={`${css.pdiffLine} ${css.diffMarker}`} style={{ 'line-height': `${props.codeLineHeight()}px` }}>{row.type === 'add' ? '+' : row.type === 'remove' ? '−' : ' '}</span></Show>
          <span class={`${css.pdiffLine} ${css.diffLineContent}`} style={{ 'line-height': `${props.codeLineHeight()}px` }} ref={el => { elements.set(index(), el); onCleanup(() => elements.delete(index())); }}>{label()}</span>
        </div>
        <Show when={annotate}><div ref={editor => { if (control) props.annotationSlots?.(row, index(), control, editor); }} /></Show>
      </>;
    }}</For>
    <Show when={props.layout.truncated}><div style={{ height: `${props.codeLineHeight()}px`, 'line-height': `${props.codeLineHeight()}px` }}>…</div></Show>
  </div></div>;
}

type DiffProps = { item: ChatDiff; layout: DiffLayout; codeLineHeight: () => number; headerH: number };
/** The same patch presentation serves live, settled and direct contract mounts. */
export function Diff(props: DiffProps) {
  const caches = useCaches();
  return <Show when={props.layout.sections.length} fallback={<DiffHeader item={props.item} headerH={props.headerH} hasBody={false} />}>
    <For each={props.layout.sections}>{section => <>
      <DiffHeader item={props.item} section={section} headerH={props.headerH} hasBody={diffBodyVisible(props.item) && section.previewRows.length > 0} />
      <Show when={diffBodyVisible(props.item)}><DiffLines running={props.item.status === 'running'} layout={section} caches={caches} codeLineHeight={props.codeLineHeight} /></Show>
    </>}</For>
  </Show>;
}
