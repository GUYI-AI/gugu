import { useState, type CSSProperties, type ReactNode, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { Copy, Plug, Plus } from '@/lib/icons'
import { isImeComposing } from '@/lib/ime'
import { useChatStoreSelect } from '../../store/chatContext'
import { formatCalendarDay, formatRelativeTime } from '@/i18n/format'
import { Button } from '../ui/Button'
import { Chip } from '../ui/Chip'
import { Dialog as SessionDialog, DialogContent, DialogContentArea, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@renderer/lib/ui/dialog'
import { Field } from '../ui/Field'
import { useBackLayer } from '../ui/sheetStack'
import { useToast } from '../toastContext'
import { WebhookAvatar } from './MessageSenderAvatar'
import { WebhookTargetSheet, WebhookTargetsSummary } from './WebhookTargets'
import { IntegrationDelete, IntegrationHeader, IntegrationRow, IntegrationSection, IntegrationSwitch, IntegrationTitle } from './IntegrationDetails'
import { settingsErrorStyle, settingsReadOnlyBoxStyle, settingsRowSubtitleStyle, settingsRowTitleStyle } from './groupSettingsStyles'
import { copyTextWithFeedback } from '../../lib/copyTextWithFeedback'
import { GROUP_WEBHOOK_NAME_MAX, groupWebhookUrl, pickableTargets, type GroupWebhook, type WebhookMember } from '../../lib/groups/groupWebhooks'
import { useGroupWebhooks, type GroupWebhooksState } from './useGroupWebhooks'
import { webhookIdOf, webhookPage, type WebhooksPage } from './useSettingsPages'

// #3934 群管理 → 外部通知 → Webhook(话题详情里是同样两页):列表一页、每个 Webhook 一页(设计 gugu-dev#1529 的界面稿)。
// owner 11-26 定「随时复制」:详情页一直显示完整地址和「复制地址」;重置换新地址,旧地址立刻失效。
// 指向(21:28)在建时和详情页里设,存在 Webhook 上;不指向就按收听规则。

type Destination = { members: readonly WebhookMember[]; chatName?: string | null } | { agentName: string }
type Head = (title: ReactNode, action?: ReactNode) => ReactNode

const introStyle: CSSProperties = { fontSize: 'var(--font-body)', color: 'var(--muted-fg)', lineHeight: 1.6, margin: '0 0 8px' }
const rowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, margin: '0 -8px', padding: '10px 8px', borderRadius: 'var(--radius-control)', cursor: 'pointer' }
const rowTextStyle: CSSProperties = { flex: 1, minWidth: 0 }
const rowNameStyle: CSSProperties = { fontWeight: 500, display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }
const rowLineStyle: CSSProperties = { color: 'var(--muted-fg)', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }
const emptyStyle: CSSProperties = { textAlign: 'center', padding: '40px 8px 24px', color: 'var(--muted-fg)', display: 'flex', flexDirection: 'column', alignItems: 'center' }
const hintStyle: CSSProperties = { fontSize: 'var(--font-caption)', lineHeight: 'var(--lh-caption)', color: 'var(--muted-fg)', marginTop: 6 }
const monoStyle: CSSProperties = { fontFamily: 'var(--font-family-mono)', fontSize: 'var(--font-caption)', lineHeight: 'var(--lh-caption)', overflowWrap: 'anywhere', wordBreak: 'break-all' }
const exampleStyle: CSSProperties = { ...settingsReadOnlyBoxStyle, ...monoStyle, whiteSpace: 'pre-wrap' }
const offTagStyle: CSSProperties = { fontWeight: 400 }
const rowNameTextStyle: CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
const emptyTitleStyle: CSSProperties = { ...settingsRowTitleStyle, margin: '12px 0 6px' }
const createTargetsLabelStyle: CSSProperties = { ...settingsRowTitleStyle, marginTop: 8 }

const when = (iso: string | null) => (iso ? formatCalendarDay(iso, { withTime: true }) : null)

/** The page of a chat's page stack that is about its webhooks: the list, or one webhook. */
export function WebhookPages({ chatId, members, page, scrollRef, head, bodyStyle, push, pop }: {
  chatId: string
  /** The chat's current members, the ones a webhook can point at. */
  members: readonly WebhookMember[]
  page: WebhooksPage
  scrollRef?: Ref<HTMLDivElement>
  head: Head
  bodyStyle: CSSProperties
  push: (page: WebhooksPage) => void
  pop: () => void
}) {
  const webhooks = useGroupWebhooks(chatId)
  const webhookId = webhookIdOf(page)
  const chatName = useChatStoreSelect((store) => {
    const chat = store.chats.find((item) => item.id === chatId)
    return chat?.alias?.trim() || chat?.name
  })
  const props = { webhooks, destination: { members, chatName }, head, bodyStyle }
  return webhookId ? <GroupWebhookDetail {...props} webhookId={webhookId} onDeleted={pop} />
    : <GroupWebhookList {...props} scrollRef={scrollRef} onOpen={(id) => push(webhookPage(id))} />
}

export function GroupWebhookList({ scrollRef, webhooks, destination, head, bodyStyle, onOpen }: {
  webhooks: GroupWebhooksState
  destination: Destination
  head: Head
  scrollRef?: Ref<HTMLDivElement>
  bodyStyle: CSSProperties
  onOpen: (webhookId: string) => void
}) {
  const { t } = useTranslation('messaging')
  const [adding, setAdding] = useState(false)
  const { hooks } = webhooks
  const add = (variant: 'primary' | 'secondary') => (
    <Button variant={variant} className={variant === 'secondary' ? 'w-full' : undefined} data-testid="group-webhook-add" onClick={() => setAdding(true)}><Plus size={14} />{t('group.webhooks.add')}</Button>
  )
  return (
    <>
      {head(t('group.webhooks.title'))}
      <div ref={scrollRef} style={bodyStyle} data-testid="group-webhook-list">
        <p style={introStyle}>{'agentName' in destination ? t('group.webhooks.dmIntro') : t('group.webhooks.intro')}</p>
        {hooks === null ? null : hooks.length === 0 ? (
          <div style={emptyStyle}>
            <WebhookAvatar size={44} />
            <div style={emptyTitleStyle}>{t('group.webhooks.emptyTitle')}</div>
            <div>{t('agentName' in destination ? 'group.webhooks.dmEmpty' : 'group.webhooks.emptyBody')}</div>
            <div className="mt-4">{add('primary')}</div>
          </div>
        ) : (
          <>
            {hooks.map((hook) => (
              <div key={hook.id} className="gg-row" role="button" tabIndex={0} data-testid="group-webhook-row" style={rowStyle} onClick={() => onOpen(hook.id)}
                onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(hook.id) } }}>
                <WebhookAvatar size={36} />
                <div style={rowTextStyle}>
                  <div style={rowNameStyle}>
                    <span style={rowNameTextStyle}>{hook.name}</span>
                    {hook.disabledAt ? <Chip appearance="filled" style={offTagStyle}>{t('group.webhooks.disabledTag')}</Chip> : null}
                  </div>
                  <div style={rowLineStyle}>{hook.disabledAt ? t('group.webhooks.disabledLine')
                    : hook.lastUsedAt ? t('group.webhooks.lastUsed', { time: when(hook.lastUsedAt) }) : t('group.webhooks.neverUsed')}</div>
                </div>
              </div>
            ))}
            <div className="mt-3">{add('secondary')}</div>
          </>
        )}
        {webhooks.error ? <div role="alert" style={settingsErrorStyle}>{webhooks.error}</div> : null}
      </div>
      {adding ? <WebhookCreateDialog webhooks={webhooks} destination={destination} onClose={() => setAdding(false)} onCreated={(hook) => { setAdding(false); onOpen(hook.id) }} /> : null}
    </>
  )
}

export function GroupWebhookDetail({ webhooks, destination, webhookId, head, bodyStyle, onDeleted }: {
  webhooks: GroupWebhooksState
  destination: Destination
  webhookId: string
  head: Head
  bodyStyle: CSSProperties
  onDeleted: () => void
}) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const [editing, setEditing] = useState(false)
  const hook = webhooks.hooks?.find((entry) => entry.id === webhookId) ?? null
  const [nameDraft, setNameDraft] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<'reset' | 'delete' | null>(null)
  const [editingTargets, setEditingTargets] = useState(false)
  const [busy, setBusy] = useState(false)
  if (!hook) {
    return <>{head(t('group.webhooks.title'))}<div style={bodyStyle}>
      {webhooks.hooks ? <div style={settingsRowSubtitleStyle}>{t('group.webhooks.missing')}</div> : null}
      {webhooks.error ? <div role="alert" style={settingsErrorStyle}>{webhooks.error}</div> : null}
    </div></>
  }
  const url = groupWebhookUrl(hook.token)
  const commitName = () => {
    const next = nameDraft?.trim()
    setNameDraft(null)
    if (!next || next === hook.name) return
    void webhooks.update(hook, { name: next }).then((row) => { if (row) toast(t('group.webhooks.renamed'), 'success') })
  }
  const confirm = async () => {
    setBusy(true)
    const row = confirming === 'reset' ? await webhooks.rotate(hook) : await webhooks.remove(hook)
    setBusy(false)
    setConfirming(null)
    if (!row) return
    toast(t(confirming === 'reset' ? 'group.webhooks.resetDone' : 'group.webhooks.deleted'), 'success')
    if (confirming === 'delete') onDeleted()
  }
  const saveTargets = async (targetUserIds: string[]) => {
    setBusy(true)
    const row = await webhooks.update(hook, { targetUserIds })
    setBusy(false)
    if (!row) return
    setEditingTargets(false)
    toast(t('group.webhooks.targetsSaved'), 'success')
  }
  return (
    <>
      {head(<IntegrationTitle parent={t('group.webhooks.detailParent')} title={t('message.webhookTag')} />)}
      <div style={bodyStyle} data-testid="group-webhook-detail">
        <IntegrationHeader name={hook.name} subtitle={'agentName' in destination ? destination.agentName : destination.chatName}
          avatar={<span className="grid size-[54px] shrink-0 place-items-center rounded-xl bg-[color-mix(in_oklab,var(--live)_12%,transparent)] text-[var(--live-fg)]"><Plug size={28} /></span>}
          editLabel={t('group.webhooks.rename')} editing={editing} onEdit={setEditing} />
        {editing && (
          <Field.Root>
            <Field.Label>{t('group.webhooks.name')}</Field.Label>
            <Field.Input autoFocus data-testid="group-webhook-name" maxLength={GROUP_WEBHOOK_NAME_MAX}
              value={nameDraft ?? hook.name} onChange={(event) => setNameDraft(event.target.value)} onBlur={commitName}
              onKeyDown={(event) => { if (event.key === 'Enter' && !isImeComposing(event)) event.currentTarget.blur() }} />
            <Field.Description>{t('group.webhooks.nameHint')}</Field.Description>
          </Field.Root>
        )}

        <IntegrationSection title={t('group.webhooks.sectionSend')}>
          <IntegrationSwitch label={t('group.webhooks.enabled')} checked={!hook.disabledAt}
            hint={hook.disabledAt ? t('group.webhooks.enabledOff') : undefined}
            onChange={(next) => { void webhooks.setDisabled(hook, !next) }} />
          {'agentName' in destination
            ? <IntegrationRow label={t('group.webhooks.destination')}>{t('group.webhooks.dmDestination', { name: destination.agentName })}</IntegrationRow>
            : <WebhookTargetsSummary compact ids={hook.targetUserIds} members={destination.members} onEdit={() => setEditingTargets(true)} />}
        </IntegrationSection>

        <IntegrationSection title={t('group.webhooks.address')}>
          <div className="py-3">
            <code className="block whitespace-pre-wrap [overflow-wrap:anywhere]" style={monoStyle} data-testid="group-webhook-url">{url}</code>
            <p className="mt-2 mb-2 text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--muted-fg)]">{t('group.webhooks.addressWarning')}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="md" className="bg-[var(--card)]" data-testid="group-webhook-copy"
                onClick={() => { void copyTextWithFeedback(url).then(() => toast(t('group.webhooks.copied'), 'success'), () => {}) }}>
                <Copy size={15} />{t('group.webhooks.copy')}
              </Button>
              <Button variant="ghost" size="sm" className="ms-auto" data-testid="group-webhook-reset" onClick={() => setConfirming('reset')}>{t('group.webhooks.reset')}</Button>
            </div>
          </div>
        </IntegrationSection>

        <WebhookActivity hook={hook} />
        <details className="text-[length:var(--font-body)]">
          <summary className="cursor-pointer py-3">{t('group.webhooks.sectionHow')}</summary>
          <div style={exampleStyle}>{`curl -X POST '${url}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"text":"${t('group.webhooks.exampleText')}"}'`}</div>
          <div style={hintStyle}>{t('agentName' in destination ? 'group.webhooks.dmHowHint' : 'group.webhooks.howHint')}</div>
          <p style={hintStyle}>{t('group.webhooks.addressHint')}</p>
          <p style={hintStyle}>{t('group.webhooks.enabledOn')}</p>
        </details>
        {webhooks.error ? <div role="alert" style={settingsErrorStyle}>{webhooks.error}</div> : null}
        <IntegrationDelete label={t('group.webhooks.delete')} hint={t('group.webhooks.deleteHint')} testId="group-webhook-delete" onClick={() => setConfirming('delete')} />
      </div>
      {confirming ? (
        <WebhookDialog testId={`group-webhook-${confirming}-confirm`} onClose={() => setConfirming(null)}
          title={t(confirming === 'reset' ? 'group.webhooks.resetTitle' : 'group.webhooks.deleteTitle', { name: hook.name })}
          description={t(confirming === 'reset' ? 'group.webhooks.resetBody' : 'group.webhooks.deleteBody')}
          actions={<>
            <Button variant="secondary" disabled={busy} onClick={() => setConfirming(null)}>{t('common.cancel')}</Button>
            <Button variant="danger" disabled={busy} data-testid="group-webhook-confirm" onClick={() => { void confirm() }}>{t(confirming === 'reset' ? 'group.webhooks.resetConfirm' : 'group.webhooks.deleteConfirm')}</Button>
          </>} />
      ) : null}
      {editingTargets && 'members' in destination ? (
        <WebhookTargetSheet members={destination.members} initial={pickableTargets(hook, destination.members)} actionLabel={t('group.webhooks.targetsSave')}
          busy={busy} error={webhooks.error} onSave={(ids) => { void saveTargets(ids) }} onClose={() => setEditingTargets(false)} />
      ) : null}
    </>
  )
}

function WebhookActivity({ hook }: { hook: GroupWebhook }) {
  const { t } = useTranslation('messaging')
  return (
    <IntegrationSection title={t('group.webhooks.sectionRecord')}>
      <IntegrationRow label={t('group.webhooks.createdBy')}>{hook.createdByName ?? t('group.webhooks.creatorGone')}</IntegrationRow>
      <IntegrationRow label={t('group.webhooks.createdAt')}><time dateTime={hook.createdAt} title={when(hook.createdAt) ?? undefined}>{formatCalendarDay(hook.createdAt)}</time></IntegrationRow>
      <IntegrationRow label={t('group.webhooks.lastUsedAt')}>{hook.lastUsedAt
        ? <time dateTime={hook.lastUsedAt} title={when(hook.lastUsedAt) ?? undefined}>{formatRelativeTime(hook.lastUsedAt)}</time>
        : t('group.webhooks.neverUsed')}</IntegrationRow>
    </IntegrationSection>
  )
}

function WebhookCreateDialog({ webhooks, destination, onClose, onCreated }: {
  webhooks: GroupWebhooksState
  destination: Destination
  onClose: () => void
  onCreated: (hook: GroupWebhook) => void
}) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const [name, setName] = useState('')
  const [targets, setTargets] = useState<string[]>([])
  const [pickingTargets, setPickingTargets] = useState(false)
  const [busy, setBusy] = useState(false)
  const create = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    const row = await webhooks.create(name.trim(), targets)
    setBusy(false)
    if (!row) return
    toast(t('group.webhooks.created'), 'success')
    onCreated(row)
  }
  return (
    <WebhookDialog testId="group-webhook-create" onClose={onClose} title={t('group.webhooks.createTitle')} description={'agentName' in destination ? t('group.webhooks.dmDestination', { name: destination.agentName }) : t('group.webhooks.createBody')}
      body={<>
        <Field.Root className="mt-1">
          <Field.Label>{t('group.webhooks.name')}</Field.Label>
          <Field.Input autoFocus data-testid="group-webhook-create-name" maxLength={GROUP_WEBHOOK_NAME_MAX} placeholder={t('group.webhooks.namePlaceholder')}
            value={name} onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !isImeComposing(event)) void create() }} />
        </Field.Root>
        <div style={hintStyle}>{t('group.webhooks.createNameHint')}</div>
        {'members' in destination ? <>
          <div style={createTargetsLabelStyle}>{t('group.webhooks.targetsOptional')}</div>
          <WebhookTargetsSummary ids={targets} members={destination.members} onEdit={() => setPickingTargets(true)} />
          {pickingTargets ? <WebhookTargetSheet members={destination.members} initial={targets} actionLabel={t('common.done')}
            onSave={(ids) => { setTargets(ids); setPickingTargets(false) }} onClose={() => setPickingTargets(false)} /> : null}
        </> : null}
        {webhooks.error ? <div role="alert" style={settingsErrorStyle}>{webhooks.error}</div> : null}
      </>}
      actions={<>
        <Button variant="secondary" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={busy || !name.trim()} data-testid="group-webhook-create-submit" onClick={() => { void create() }}>{t('group.webhooks.create')}</Button>
      </>} />
  )
}

/** The settings pages' dialog: its header and actions stay in view, the middle scrolls (webhooks, bots). */
export function WebhookDialog({ testId, title, description, body, actions, onClose, closeBesideWhenNested }: {
  testId: string
  title: string
  description?: string
  body?: ReactNode
  actions: ReactNode
  onClose: () => void
  closeBesideWhenNested?: boolean
}) {
  useBackLayer(onClose, true)
  // The shared dialog keeps its header and actions in view and scrolls the middle when the keyboard shrinks the screen;
  // a hairline over the actions says there is more of it below (designer 12-12), and goes once it is all read.
  return (
    <SessionDialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent data-testid={testId} className="sm:max-w-[440px]" closeBesideWhenNested={closeBesideWhenNested}>
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <DialogContentArea>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
          {body}
        </DialogContentArea>
        <DialogFooter>{actions}</DialogFooter>
      </DialogContent>
    </SessionDialog>
  )
}
