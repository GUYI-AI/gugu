/** @jsxImportSource solid-js */
import { createMemo, For, Show } from 'solid-js'
import { FILE_ROW, fileRowsHeight, fileRowStyle } from '@gugu/session-shared/file-row'
import { defineUnit } from '@session-chat/core/units'
import type { MeasureCtx } from '@session-chat/core/define'
import { useCommands } from '@session-chat/components/contexts/CommandsContext'
import { IconEdit } from '@session-chat/components/primitives/icons'
import { useChatTranslator } from '@session-chat/localization'
import { basename } from '@session-chat/lib/path'
import type { FileChangeSummaryItem } from '@session-chat/model'
import { fileChangePatches } from '@session-chat/state/file-change-summary'
import { FileCard, OpenWithButton } from '../file-card/FileCard'
import { conversationColumnWidth } from '../message/metrics'
import * as css from '../file-card/file-card.css'

/**
 * 一轮改完之后的「已编辑」卡:每个文件一枚文件行(`file-card`),第二行是增删数和所在文件夹,点它在对话旁看该轮改动。
 * 完整路径在悬停提示里。多个文件时先是一枚总数「已编辑 3 个文件」,点它展开 / 收起清单(默认收起)。
 *
 * ❌ 卡里不铺逐行改动。对话里的这张卡只列文件和增删数,改动去右侧看(点文件在旁边打开)—— 把每个文件的 `+edited` `+two` 摊在对话里,一轮改十个文件就是一整屏 diff(owner 10-17)。
 */
const widthOf = (ctx: MeasureCtx) => ctx.theme.layout.agentConversation ? conversationColumnWidth(ctx.width, ctx.theme.layout.phone) : ctx.width
const isSingle = (item: FileChangeSummaryItem) => item.files.length === 1
type File = FileChangeSummaryItem['files'][number]

/** The folder a file sits in, as its last levels: 「…/task-home/notes」; the whole path is the card's tooltip. */
function lastFolders(path: string, levels: number): string {
  const parts = path.split(/[\\/]/).filter(Boolean).slice(0, -1)
  return parts.length > levels ? `…/${parts.slice(-levels).join('/')}` : parts.join('/')
}
type Counts = { adds: number | null; dels: number | null }

function height(item: FileChangeSummaryItem, ctx: MeasureCtx): number {
  const list = fileRowsHeight(item.files.map(() => ({ kind: 'file' })), widthOf(ctx))
  if (isSingle(item)) return list
  return FILE_ROW.height + (ctx.expanded(item.id) ? FILE_ROW.gap + list : 0)
}

/** 「已编辑，+3 −0，…/a/b」, the counts in the diff colours. */
function Detail(props: { before?: string; counts: Counts; after?: string }) {
  const t = useChatTranslator()
  const counted = () => props.counts.adds !== null && props.counts.dels !== null
  return <>
    {props.before}
    <Show when={counted()}>
      {props.before ? t('metadata.separator') : ''}<span class={css.adds}>+{props.counts.adds}</span>{' '}<span class={css.dels}>−{props.counts.dels}</span>
    </Show>
    <Show when={props.after}>{props.before || counted() ? t('metadata.separator') : ''}{props.after}</Show>
  </>
}

export const fileChangeSummaryUnitDef = defineUnit<FileChangeSummaryItem, Record<string, never>>({
  kind: 'file-change-summary',
  margin: { top: 8, bottom: 8 },
  vars: {},
  measure: height,
  Render(props) {
    const t = useChatTranslator()
    const commands = useCommands()
    const width = createMemo(() => widthOf(props.ctx.measureCtx!()))
    const single = () => isSingle(props.data)
    const open = () => single() || props.ctx.viewState.isCollapsed(props.data.id)
    const canOpen = () => !!(commands().onOpenFileChange || commands().onOpenFile)
    const openChange = (file: File) => {
      const { onOpenFileChange, onOpenFile } = commands()
      if (onOpenFileChange) onOpenFileChange({ turnId: props.data.turnId, path: file.path, patches: fileChangePatches(file.path, file.diffs) })
      else onOpenFile?.({ path: file.path, itemId: file.diffs[0].id, source: 'diff' })
    }
    return (
      <div data-slot="file-change-summary" data-turn-id={props.data.turnId} class={css.strip} style={{ ...fileRowStyle(), width: `${width()}px` }}>
        <Show when={!single()}>
          <FileCard name={t('transcript.editedFiles', { count: props.data.files.length })} title="" icon={<IconEdit />} expanded={open()} collapseId={props.data.id}
            label={t(open() ? 'transcript.collapseFiles' : 'transcript.expandFiles')} detail={<Detail counts={props.data} />} />
        </Show>
        <Show when={open()}>
          <div class="gg-file-rows" style={{ 'margin-top': single() ? undefined : `${FILE_ROW.gap}px` }}>
            <For each={props.data.files}>
              {(file) => (
                <FileCard name={basename(file.path)} title={file.path} disabled={!canOpen()} onOpen={() => openChange(file)}
                  detail={<Detail before={single() ? t('transcript.edited') : undefined} counts={file} after={lastFolders(file.path, single() ? 1 : 2)} />}
                  end={<Show when={canOpen()}><OpenWithButton output={{ kind: 'file', path: file.path }} itemId={file.diffs[0].id} name={basename(file.path)} /></Show>} />
              )}
            </For>
          </div>
        </Show>
      </div>
    )
  }
})
