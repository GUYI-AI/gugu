import { GroupRenameContext } from './use-chat-commands'
import { useContext, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { resolveOrLoud } from '@gugu/core/shared/resolveOrLoud'
import { Pencil } from '@/lib/icons'
import { IconButton } from '../ui/IconButton'
import { InlineNameInput } from '../ui/InlineNameInput'
import { NameEditSheet } from '../contacts/AliasSheet'
import { useMobileShell } from '@/hooks/useMobileShell'
import { Button as ButtonPrimitive } from '@base-ui/react/button'

// @@@2070 群名就地编辑:默认显示为文字;canEdit(manager)点名字旁的编辑钮或双击 → 变输入框(回车/失焦确认、Esc 取消)。
// 编辑钮是触屏上唯一的入口:双击与 title 提示在手机上都不成立。
// onCommit 只在「有改动的非空名」时触发——空名 / 未改静默取消(绝不提交空名,守「空群名 → '群聊'」兜底)。
// 抽成独立组件:编辑态/草稿/busy 局部自持,父层只提供当前 name + 保存回调(复用既有改名链路)。
export function GroupNameInlineEdit({
  name,
  canEdit,
  onCommit,
  labels,
  hero = false,
  phoneTopic = false,
}: {
  name: string | null
  canEdit: boolean
  onCommit: (next: string) => Promise<void>
  /** 话题复用这个控件,但文案要说「话题」而不是「群名」(spec:界面文案中文写「话题」)。 */
  labels?: { editHint: string; placeholder: string }
  /** 详情页头部(第 16 版设计稿 .hero .nm):19px、点名字直接改、后面一支小铅笔。 */
  hero?: boolean
  phoneTopic?: boolean
}) {
  const { t } = useTranslation('messaging')
  const mobile = useMobileShell()
  const [editing, setEditing] = useState(false)

  const request = useContext(GroupRenameContext)?.request
  const handledRequest = useRef(0)
  useEffect(() => {
    if (request && request !== handledRequest.current && canEdit && name !== null) {
      handledRequest.current = request
      setEditing(true)
    }
  }, [request, canEdit, name])

  if (name === null) return (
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

  const closeEditor = () => setEditing(false)
  const sheet = canEdit && editing && mobile && !labels
  const editor = canEdit && editing && !sheet ? (
    <InlineNameInput name={name} onCommit={onCommit} onClose={closeEditor}
      placeholder={labels?.placeholder ?? t('group.namePlaceholder')}
      className={hero ? 'col-start-1 row-start-1 min-w-0 justify-self-stretch text-center'
        : phoneTopic ? undefined : 'w-full text-[length:var(--font-heading)] font-semibold'} />
  ) : null
  const startEditing = () => setEditing(true)
  const canStartEditing = canEdit && !editing
  const renderHero = () => (
    <div className="flex min-w-0 items-center justify-center">
      <div data-testid={editor ? undefined : 'group-name-display'} role={canStartEditing ? 'button' : undefined} tabIndex={canStartEditing ? 0 : undefined}
        onClick={canStartEditing ? startEditing : undefined}
        onKeyDown={canStartEditing ? (event) => { if (event.key === 'Enter') startEditing() } : undefined}
        className={`flex min-w-0 items-center [overflow-wrap:anywhere] gap-[6px] rounded-[var(--radius-document)] px-1 text-center text-[length:var(--font-heading)] leading-[var(--lh-heading)] font-semibold ${canStartEditing ? 'cursor-text hover:bg-row-hover' : ''}`}>
        <div className="grid min-w-0">
          {/* Keep the wrapped name and pencil in the layout so the editor shares the same text center. */}
          <span className={`col-start-1 row-start-1 min-w-0 ${editor ? 'invisible' : ''}`}>{resolveOrLoud(name, 'group details title')}</span>
          {editor}
        </div>
        {canEdit ? <ButtonPrimitive data-testid="group-name-edit" aria-label={labels?.editHint ?? t('group.editName')}
          onClick={(event) => { event.stopPropagation(); startEditing() }} className={`flex shrink-0 text-[var(--faint-fg)] ${editor ? 'invisible' : ''}`}><Pencil size={13} /></ButtonPrimitive> : null}
      </div>
    </div>
  )
  const nameLabel = () => (
    <div className="flex min-w-0 items-center gap-1">
      <div
        data-testid="group-name-display"
        onDoubleClick={canEdit ? startEditing : undefined}
        style={{
          fontSize: 'var(--font-heading)',
          fontWeight: 600,
          color: 'var(--fg)',
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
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
  const renderPhoneTopic = () => <div className="gg-phone-topic-name-edit">
    <div data-testid={editor ? undefined : 'group-name-display'} className="gg-phone-topic-name-title">
      <div><span className={editor ? 'invisible' : undefined}>{name}</span></div>
      {editor}
    </div>
    {canEdit && <IconButton size="lg" className="gg-phone-topic-edit-action" data-testid="group-name-edit" aria-label={labels?.editHint ?? t('group.editName')}
      onClick={startEditing} disabled={editing}><Pencil size={16} aria-hidden /></IconButton>}
  </div>
  const renderBody = () => {
    if (phoneTopic) return renderPhoneTopic()
    if (editor && !hero) return editor
    return <>
      {hero ? renderHero() : nameLabel()}
      {sheet ? <NameEditSheet title={t('group.renameTitle')} label={t('group.namePlaceholder')}
        value={name} placeholder={t('group.namePlaceholder')} onSave={onCommit} onClose={closeEditor} /> : null}
    </>
  }
  return renderBody()
}
