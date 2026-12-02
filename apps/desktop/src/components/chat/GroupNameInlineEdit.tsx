import { GroupRenameContext } from './use-chat-commands'
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { resolveOrLoud } from '@gugu/core/shared/resolveOrLoud'
import { Pencil } from '@/lib/icons'
import { IconButton } from '../ui/IconButton'
import { InlineNameInput } from '../ui/InlineNameInput'
import { Button as ButtonPrimitive } from '@base-ui/react/button'

interface GroupNameInlineEditProps {
  name: string | null
  canEdit: boolean
  onCommit: (next: string) => Promise<void>
  /** 话题复用这个控件,但文案要说「话题」而不是「群名」(spec:界面文案中文写「话题」)。 */
  labels?: { editHint: string; placeholder: string }
  /** 在群自己的设置页里显示全名(换行);页头这类单行位置照旧截断。 */
  wrap?: boolean
  /** 详情页头部(第 16 版设计稿 .hero .nm):19px、点名字直接改、后面一支小铅笔。 */
  hero?: boolean
  /** Folder fronts reserve one line for the name, pencil and alias. */
  card?: boolean
}

// @@@2070 群名就地编辑:默认显示为文字;canEdit(manager)点名字旁的编辑钮或双击 → 变输入框(回车/失焦确认、Esc 取消)。
// 编辑钮是触屏上唯一的入口:双击与 title 提示在手机上都不成立。
// onCommit 只在「有改动的非空名」时触发——空名 / 未改静默取消(绝不提交空名,守「空群名 → '群聊'」兜底)。
// 抽成独立组件:编辑态/草稿/busy 局部自持,父层只提供当前 name + 保存回调(复用既有改名链路)。
export function GroupNameInlineEdit({
  name,
  canEdit,
  onCommit,
  labels,
  wrap = false,
  hero = false,
  card = false,
}: GroupNameInlineEditProps) {
  const { t } = useTranslation('messaging')
  const [editing, setEditing] = useState(false)

  useRequestedGroupRename(name, canEdit, setEditing)

  if (name === null) {
    return (
      <div
        data-testid="group-name-display"
        aria-busy="true"
        style={{
          fontSize: 'var(--font-heading)',
          fontWeight: 600,
          color: 'var(--text-secondary)',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          cursor: 'default',
          userSelect: 'none',
        }}
      >
        {t('group.nameLoading')}
      </div>
    )
  }

  const editor = canEdit && editing ? (
    <InlineNameInput name={name} onCommit={onCommit} onClose={() => setEditing(false)}
      placeholder={labels?.placeholder ?? t('group.namePlaceholder')}
      className={hero || card ? `col-start-1 row-start-1 min-w-0 justify-self-stretch leading-[22px] ${card ? 'text-left' : 'text-center'}` : undefined} />
  ) : null
  const startEditing = () => setEditing(true)
  if (hero || card) return renderGroupNameHero({ editor, card, name, canEdit, labels, startEditing, t })
  if (editor) return editor
  return renderGroupNameDisplay({ name, canEdit, wrap, labels, startEditing, t })
}

function useRequestedGroupRename(name: string | null, canEdit: boolean, setEditing: (editing: boolean) => void) {
  const renameCommand = useContext(GroupRenameContext)
  const handledRequest = useRef(0)
  useEffect(() => {
    if (renameCommand?.request && renameCommand.request !== handledRequest.current && canEdit && name !== null) {
      handledRequest.current = renameCommand.request
      setEditing(true)
    }
  }, [renameCommand?.request, canEdit, name, setEditing])
}

function renderGroupNameHero({
  editor, card, name, canEdit, labels, startEditing, t,
}: {
  editor: ReactNode
  card: boolean
  name: string
  canEdit: boolean
  labels: GroupNameInlineEditProps['labels']
  startEditing: () => void
  t: TFunction<'messaging'>
}) {
  const canStartEditing = canEdit && !editor
  return (
    <div className={`flex min-w-0 items-center ${card ? 'max-w-full' : 'justify-center'}`}>
      <div data-testid={editor ? undefined : 'group-name-display'} role={canStartEditing ? 'button' : undefined} tabIndex={canStartEditing ? 0 : undefined}
        onClick={canStartEditing ? startEditing : undefined}
        onKeyDown={canStartEditing ? (event) => { if (event.key === 'Enter') startEditing() } : undefined}
        className={`flex min-w-0 items-center [overflow-wrap:anywhere] gap-[6px] rounded-[var(--radius-document)] px-1 ${card ? 'text-left' : 'text-center'} text-[length:var(--font-heading)] leading-[22px] font-semibold ${canStartEditing ? 'cursor-text hover:bg-row-hover' : ''}`}>
        <div className={`grid min-w-0 ${card ? 'flex-1' : ''}`}>
          {/* Keep the wrapped name and pencil in the layout so the editor shares the same text center. */}
          <span className={`col-start-1 row-start-1 min-w-0 ${card ? 'truncate' : ''} ${editor ? 'invisible' : ''}`} title={card ? name ?? undefined : undefined}>{resolveOrLoud(name, 'group details title')}</span>
          {editor}
        </div>
        {renderGroupNamePencil(canEdit, editor, labels, startEditing, t)}
      </div>
    </div>
  )
}

function renderGroupNamePencil(
  canEdit: boolean,
  editor: ReactNode,
  labels: GroupNameInlineEditProps['labels'],
  startEditing: () => void,
  t: TFunction<'messaging'>,
) {
  return canEdit ? <ButtonPrimitive data-testid="group-name-edit" aria-label={labels?.editHint ?? t('group.editName')}
    onClick={(event) => { event.stopPropagation(); startEditing() }} className={`flex shrink-0 text-[var(--faint-fg)] ${editor ? 'invisible' : ''}`}><Pencil size={13} /></ButtonPrimitive> : null
}

function renderGroupNameDisplay({
  name, canEdit, wrap, labels, startEditing, t,
}: {
  name: string
  canEdit: boolean
  wrap: boolean
  labels: GroupNameInlineEditProps['labels']
  startEditing: () => void
  t: TFunction<'messaging'>
}) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <div
        data-testid="group-name-display"
        onDoubleClick={canEdit ? startEditing : undefined}
        style={{
          fontSize: 'var(--font-heading)',
          fontWeight: 600,
          color: 'var(--text-primary)',
          ...(wrap ? { overflowWrap: 'anywhere' } : { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
          minWidth: 0,
          cursor: canEdit ? 'text' : 'default',
          userSelect: canEdit ? 'none' : 'auto',
        }}
      >
        {resolveOrLoud(name, 'group members panel title')}
      </div>
      {canEdit ? (
        <IconButton size="sm" data-testid="group-name-edit" aria-label={labels?.editHint ?? t('group.editName')} onClick={startEditing}>
          <Pencil />
        </IconButton>
      ) : null}
    </div>
  )
}
