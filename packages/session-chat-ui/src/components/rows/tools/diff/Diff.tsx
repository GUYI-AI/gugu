/** @jsxImportSource solid-js */
import { summaryChip } from '@session-chat/components/primitives/summary-chip.css';
import { useChatTranslator } from '@session-chat/localization';
import { runningText } from '@session-chat/styles/effects.css';
import { useCaches } from '@session-chat/components/contexts/CachesContext';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { FileMark, IconError, IconShieldAlert } from '@session-chat/components/primitives/icons';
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

function DiffFileButton(props: {
  change: PatchLayout['patch']['changes'][number];
  itemId: ChatDiff['id'];
  running: boolean;
}) {
  const commands = useCommands();
  const path = () => changedFilePath(props.change);
  const label = () => ('oldPath' in props.change && typeof props.change.oldPath === 'string' ? `${basename(props.change.oldPath)} → ` : '') + (path() ? basename(path()!) : props.change.operation);
  return <button type="button" data-pane-opener="" class={css.diffFileName} title={path()} data-patch-path={path()} disabled={!path() || !commands().onOpenFile} onClick={() => {
    const target = path();
    if (target) commands().onOpenFile?.({ path: target, itemId: props.itemId, source: 'diff' });
  }}><span classList={{ [runningText]: props.running }}>{label()}</span></button>;
}

function hasDiffStats(props: DiffHeaderProps) {
  return props.hasBody && !props.item.awaitingPermission
    && props.section?.adds !== null && props.section?.dels !== null
    && ((props.section?.adds ?? 0) > 0 || (props.section?.dels ?? 0) > 0);
}

export function DiffHeader(props: DiffHeaderProps) {
  const translate = useChatTranslator();
  const running = () => props.item.status === 'running' && !props.item.awaitingPermission;
  // A one-file patch shows that file's family; a patch over several files has no one family.
  const markName = () => { const changes = props.section?.patch.changes ?? []; return changes.length === 1 ? changedFilePath(changes[0]) ?? '' : ''; };
  return <div class={css.diffHeader({ hasBody: props.hasBody })} style={{ height: `${props.headerH}px` }} data-patch-scope={props.section?.patch.scope}>
    <FileMark name={markName()} size={12} class={genericFileIcon} />
    <For each={props.section?.patch.changes ?? []}>{change =>
      <DiffFileButton change={change} itemId={props.item.id} running={running()} />
    }</For>
    <Show when={hasDiffStats(props)}><span class={css.diffAddsCount}>+{props.section?.adds}</span><span class={css.diffDelsCount}>−{props.section?.dels}</span></Show>
    <Show when={props.item.awaitingPermission} fallback={<Show when={props.item.status === 'error'}>
      <Show when={props.item.error}>{reason => <span class={`${summaryChip} ${css.diffPushRight}`} data-slot="tool-call-error" title={reason()}>{reason()}</span>}</Show>
      <span class={css.diffErrorIcon} classList={{ [css.diffPushRight]: !props.item.error }} title={props.item.error ?? translate('transcript.failed')} aria-label={translate('transcript.error')}><IconError /></span>
    </Show>}><span class={`${css.diffPermissionIcon} ${css.diffPushRight}`} title={translate('transcript.awaitingPermission')} aria-label={translate('transcript.awaitingPermission')}><IconShieldAlert /></span></Show>
  </div>;
}

type DiffLinesProps = {
  running?: boolean;
  layout: Pick<PatchLayout, 'previewRows' | 'lang' | 'truncated'>;
  codeLineHeight: () => number;
  caches?: Pick<SharedCaches, 'highlightWhenReady'>;
  showMarkers?: boolean;
  /** Full recorded diffs use natural height; transcript previews retain measured rows. */
  wrapLines?: boolean;
  annotationSlots?: (row: DiffRow, index: number, control: HTMLElement, editor: HTMLElement) => void;
};
function createDiffLineHighlights(props: DiffLinesProps, elements: Map<number, HTMLElement>, contextCaches: Pick<SharedCaches, 'highlightWhenReady'>) {
  createEffect(() => {
    if (props.running || !props.layout.lang) return;
    const caches = props.caches ?? contextCaches;
    let cancelled = false;
    for (const [index, row] of props.layout.previewRows.entries()) {
      if (row.type === 'meta' || row.type === 'hunk') continue;
      void caches.highlightWhenReady(row.text, props.layout.lang).then(result => {
        const el = elements.get(index);
        if (!cancelled && el && result?.lines[0]) applyTokensToElement(el, result.lines[0]);
      });
    }
    onCleanup(() => { cancelled = true; });
  });
}

export function DiffLines(props: DiffLinesProps) {
  const elements = new Map<number, HTMLElement>();
  createDiffLineHighlights(props, elements, useCaches());
  return <div class={css.diffBodyCard} classList={{ [css.wrappedDiffBody]: props.wrapLines }}><div class={css.pdiffBody}>
    <For each={props.layout.previewRows}>{(row, index) => {
      let control: HTMLElement | undefined;
      const annotate = props.annotationSlots && (row.oldIdx !== undefined || row.newIdx !== undefined);
      return <>
        <div class={css.diffRowClasses[row.type]} style={props.wrapLines ? { 'min-height': `${props.codeLineHeight()}px` } : { height: `${props.codeLineHeight()}px` }} data-patch-row={row.type} data-old-line={row.oldIdx === undefined ? undefined : row.oldIdx + 1} data-new-line={row.newIdx === undefined ? undefined : row.newIdx + 1}>
          <Show when={annotate}><span class={css.annotationControl} style={{ height: `${props.codeLineHeight()}px` }} ref={el => { control = el; }} /></Show>
          <Show when={props.showMarkers}><span class={`${css.pdiffLine} ${css.diffMarker}`} style={{ 'line-height': `${props.codeLineHeight()}px` }}>{row.type === 'add' ? '+' : row.type === 'remove' ? '−' : ' '}</span></Show>
          <span class={`${css.pdiffLine} ${css.diffLineContent}`} style={{ 'line-height': `${props.codeLineHeight()}px` }} ref={el => { elements.set(index(), el); onCleanup(() => elements.delete(index())); }}>{row.text}</span>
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
  return <Show when={props.layout.sections.length} fallback={<DiffHeader item={props.item} headerH={props.headerH} hasBody={false} />}>
    <For each={props.layout.sections}>{section => <>
      <DiffHeader item={props.item} section={section} headerH={props.headerH} hasBody={diffBodyVisible(props.item) && section.previewRows.length > 0} />
      <Show when={diffBodyVisible(props.item)}><DiffLines running={props.item.status === 'running'} layout={section} codeLineHeight={props.codeLineHeight} /></Show>
    </>}</For>
  </Show>;
}
