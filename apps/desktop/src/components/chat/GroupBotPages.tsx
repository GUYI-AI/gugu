import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ListenMode } from '@gugu/core/shared/types/chat'
import { Bot, CheckCircle, Copy, FileText, Plus, RotateCcw } from '@/lib/icons'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { isImeComposing } from '@/lib/ime'
import { formatRelativeTime } from '@/i18n/format'
import { Avatar } from '../Avatar'
import { Button } from '../ui/Button'
import { Chip } from '../ui/Chip'
import { Field } from '../ui/Field'
import { useToast } from '../toastContext'
import { WebhookDialog } from './GroupWebhookPages'
import { IntegrationDelete, IntegrationHeader, IntegrationLink, IntegrationRow, IntegrationSection, IntegrationSwitch, IntegrationTitle } from './IntegrationDetails'
import { settingsErrorStyle, settingsReadOnlyBoxStyle, settingsRowSubtitleStyle, settingsRowTitleStyle, settingsSectionLabelStyle } from './groupSettingsStyles'
import { copyTextWithFeedback } from '../../lib/copyTextWithFeedback'
import { GROUP_BOT_LIMIT, GROUP_BOT_NAME_MAX, GROUP_BOT_ORIGIN_MAX, groupBotInstructions, groupBotPollLine, isOwnBot, type GroupBot } from '../../lib/groups/groupBots'
import { groupBotList, type GroupBotsState } from './useGroupBots'

// gugu-dev#2745 群详情 → 机器人:列表(还没有 / 有几个 / 满 10 个)、新建框、接入页(还没连上 / 已接通)、设置页。

type Head = (title: ReactNode, action?: ReactNode) => ReactNode
type Viewer = { id: string | null; canManage: boolean }

const rowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, margin: '0 -8px', padding: '10px 8px', borderRadius: 'var(--radius-control)' }
const rowTextStyle: CSSProperties = { flex: 1, minWidth: 0 }
const rowLineStyle: CSSProperties = { color: 'var(--muted-fg)', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }
const emptyStyle: CSSProperties = { textAlign: 'center', padding: '40px 8px 24px', color: 'var(--muted-fg)', display: 'flex', flexDirection: 'column', alignItems: 'center' }
const emptyIconStyle: CSSProperties = { width: 44, height: 44, borderRadius: 'var(--radius-circle)', display: 'grid', placeItems: 'center', background: 'var(--muted)', color: 'var(--fg)' }
const emptyTitleStyle: CSSProperties = { ...settingsRowTitleStyle, margin: '12px 0 6px' }
const hintStyle: CSSProperties = { fontSize: 'var(--font-caption)', lineHeight: 'var(--lh-caption)', color: 'var(--muted-fg)', marginTop: 6 }
const monoStyle: CSSProperties = { fontFamily: 'var(--font-family-mono)', fontSize: 'var(--font-caption)', lineHeight: 'var(--lh-caption)', overflowWrap: 'anywhere', wordBreak: 'break-all' }
const keyBoxStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-control)', background: 'var(--card)', padding: '6px 6px 6px 10px' }
const statusCardStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, padding: 12, borderRadius: 'var(--radius-xl)', background: 'var(--muted)' }
const statusLineStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 4, fontSize: 'var(--font-caption)', color: 'var(--muted-fg)', marginTop: 2 }
const linkedStyle: CSSProperties = { color: 'var(--ok-fg)' }
const instructionsStyle: CSSProperties = { ...settingsReadOnlyBoxStyle, fontSize: 'var(--font-caption)', maxHeight: 360, overflowY: 'auto' }
const pictureRowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 12 }
const fullCountStyle: CSSProperties = { ...settingsRowSubtitleStyle, flexShrink: 0 }

/** Keys shown once: kept here only while the connect page that shows them is open (create, regenerate). */
const freshKeys = new Map<string, string>()

/** Ask for the list again every few seconds while a connect page waits for the bot's first poll. */
function useWatchFirstPoll(chatId: string, waiting: boolean) {
  useEffect(() => {
    if (!waiting) return
    const timer = window.setInterval(() => { void groupBotList.refresh(chatId) }, 5000)
    return () => window.clearInterval(timer)
  }, [chatId, waiting])
}

function PictureButton({ onPick }: { onPick: (file: File) => void }) {
  const { t } = useTranslation('messaging')
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <Button variant="secondary" size="sm" data-testid="group-bot-picture" onClick={() => input.current?.click()}>{t('group.bots.upload')}</Button>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden
        onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onPick(file) }} />
    </>
  )
}

export function GroupBotList({ chatId, bots, viewer, nameOf, head, bodyStyle, onOpen, onConnect }: {
  chatId: string
  bots: GroupBotsState
  viewer: Viewer
  /** A member's display name (the creator of someone else's bot). */
  nameOf: (userId: string) => string | null
  head: Head
  bodyStyle: CSSProperties
  onOpen: (botId: string) => void
  onConnect: (botId: string) => void
}) {
  const { t } = useTranslation('messaging')
  const [adding, setAdding] = useState(false)
  const list = bots.bots
  const now = Date.now()
  // In the group, or waiting for its managers' approval (「待审批」, as any agent added there); one removed is not listed.
  const seated = list?.filter((bot) => bot.seated || bot.pending) ?? null
  const full = (list?.filter((bot) => bot.seated).length ?? 0) >= GROUP_BOT_LIMIT
  const add = (variant: 'primary' | 'secondary') => (
    <Button variant={variant} className={variant === 'secondary' ? 'w-full' : undefined} disabled={full} data-testid="group-bot-add" onClick={() => setAdding(true)}>
      <Plus size={14} />{t('group.bots.add')}
    </Button>
  )
  const line = (bot: GroupBot) => {
    const own = isOwnBot(bot, viewer.id)
    const owner = !own && bot.ownerUserId ? nameOf(bot.ownerUserId) : null
    return [owner ? t('group.bots.ownedBy', { name: owner }) : null, bot.origin, groupBotPollLine(t, bot, now)].filter(Boolean).join(' · ')
  }
  return (
    <>
      {head(t('group.bots.title'))}
      <div style={bodyStyle} data-testid="group-bot-list">
        {seated === null ? null : seated.length === 0 ? (
          <div style={emptyStyle}>
            <span style={emptyIconStyle}><Bot size={22} /></span>
            <div style={emptyTitleStyle}>{t('group.bots.emptyTitle')}</div>
            <div>{t('group.bots.emptyBody')}</div>
            <div className="mt-4">{add('primary')}</div>
          </div>
        ) : (
          <>
            {seated.map((bot) => {
              const own = isOwnBot(bot, viewer.id)
              const open = () => onOpen(bot.id)
              return (
                <div key={bot.id} className={own ? 'gg-row cursor-pointer' : undefined} role={own ? 'button' : undefined} tabIndex={own ? 0 : undefined}
                  data-testid="group-bot-row" style={rowStyle} onClick={own ? open : undefined}
                  onKeyDown={own ? (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open() } } : undefined}>
                  <Avatar name={bot.name} avatarUrl={bot.avatar} seed={bot.id} size={36} isAgent />
                  <div style={rowTextStyle}>
                    <div className="flex items-center gap-[6px] font-medium">{bot.name}
                      {bot.pending ? <Chip appearance="filled" data-testid="group-bot-pending">{t('groupInvite.pendingApproval', { ns: 'contacts' })}</Chip> : null}</div>
                    <div style={rowLineStyle}>{line(bot)}</div>
                  </div>
                </div>
              )
            })}
            <div className="mt-3 flex items-center gap-3">
              <div className="flex-1">{add('secondary')}</div>
              {full ? <span style={fullCountStyle} data-testid="group-bot-full">{t('group.bots.full', { count: GROUP_BOT_LIMIT })}</span> : null}
            </div>
          </>
        )}
        {bots.error ? <div role="alert" style={settingsErrorStyle}>{bots.error}</div> : null}
      </div>
      {adding ? <GroupBotCreateDialog chatId={chatId} bots={bots} onClose={() => setAdding(false)}
        onCreated={(botId) => { setAdding(false); onConnect(botId) }} /> : null}
    </>
  )
}

function GroupBotCreateDialog({ chatId, bots, onClose, onCreated }: {
  chatId: string
  bots: GroupBotsState
  onClose: () => void
  onCreated: (botId: string) => void
}) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const [name, setName] = useState('')
  const [origin, setOrigin] = useState('')
  const [bio, setBio] = useState('')
  const [avatar, setAvatar] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The face the bot will have is its id's, which it gets on create; until then the dialog's own one stands in.
  const [seed] = useState(() => `bot-draft:${chatId}:${crypto.randomUUID()}`)
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])
  const create = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    const bot = await bots.create({ name, origin, bio, avatar })
    setBusy(false)
    if (!bot) return
    freshKeys.set(bot.id, bot.token)
    // A group whose managers approve agents queues it, as any agent added there: the same notice says so.
    if (groupBotList.peekValue(chatId)?.find((entry) => entry.id === bot.id)?.pending) toast(t('group.picker.agentRequestPending'), 'success')
    onCreated(bot.id)
  }
  const enter = (event: React.KeyboardEvent) => { if (event.key === 'Enter' && !isImeComposing(event)) void create() }
  return (
    <WebhookDialog testId="group-bot-create" onClose={onClose} title={t('group.bots.createTitle')}
      body={<>
        <div style={settingsRowSubtitleStyle}>{t('group.bots.pictureOptional')}</div>
        <div style={pictureRowStyle}>
          <Avatar name={name || t('group.bots.title')} avatarUrl={preview} seed={seed} size={48} isAgent />
          <PictureButton onPick={(file) => { setAvatar(file); setPreview(URL.createObjectURL(file)) }} />
        </div>
        <Field.Root>
          <Field.Label>{t('group.bots.name')}</Field.Label>
          <Field.Input autoFocus data-testid="group-bot-create-name" maxLength={GROUP_BOT_NAME_MAX} value={name} onChange={(event) => setName(event.target.value)} onKeyDown={enter} />
        </Field.Root>
        <Field.Root>
          <Field.Label>{t('group.bots.originOptional')}</Field.Label>
          <Field.Input data-testid="group-bot-create-origin" maxLength={GROUP_BOT_ORIGIN_MAX} placeholder={t('group.bots.originPlaceholder')} value={origin} onChange={(event) => setOrigin(event.target.value)} onKeyDown={enter} />
        </Field.Root>
        <Field.Root>
          <Field.Label>{t('group.bots.bioOptional')}</Field.Label>
          <Field.Input data-testid="group-bot-create-bio" placeholder={t('group.bots.bioPlaceholder')} value={bio} onChange={(event) => setBio(event.target.value)} onKeyDown={enter} />
        </Field.Root>
        {bots.error ? <div role="alert" style={settingsErrorStyle}>{bots.error}</div> : null}
      </>}
      actions={<>
        <Button variant="secondary" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={busy || !name.trim()} data-testid="group-bot-create-submit" onClick={() => { void create() }}>{t('group.bots.create')}</Button>
      </>} />
  )
}

/** 接入: whether it has come yet, the key (only right after create or regenerate), and the text to hand over. */
export function GroupBotConnect({ chatId, bots, botId, head, bodyStyle }: {
  chatId: string
  bots: GroupBotsState
  botId: string
  head: Head
  bodyStyle: CSSProperties
}) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const [key] = useState(() => freshKeys.get(botId) ?? null)
  useEffect(() => () => { freshKeys.delete(botId) }, [botId])
  const bot = bots.bots?.find((entry) => entry.id === botId) ?? null
  const waiting = !!bot && !bot.lastPolledAt
  useWatchFirstPoll(chatId, waiting)
  if (!bot) return <>{head(t('group.bots.connect'))}<div style={bodyStyle}>{bots.error ? <div role="alert" style={settingsErrorStyle}>{bots.error}</div> : null}</div></>
  const instructions = groupBotInstructions(t, bot.name, key)
  const copy = (text: string, done: string) => { void copyTextWithFeedback(text).then(() => toast(done, 'success'), () => {}) }
  return (
    <>
      {head(t('group.bots.connect'))}
      <div style={bodyStyle} data-testid="group-bot-connect">
        <div style={statusCardStyle}>
          <Avatar name={bot.name} avatarUrl={bot.avatar} seed={bot.id} size={36} isAgent />
          <div style={rowTextStyle}>
            <div className="truncate font-medium">{bot.name}</div>
            {waiting ? <div style={statusLineStyle} data-testid="group-bot-waiting"><LoadingIndicator size="inline" />{t('group.bots.waitingFor', { name: bot.name })}</div>
              : <div style={statusLineStyle} data-testid="group-bot-linked"><span style={linkedStyle} className="inline-flex items-center gap-1"><CheckCircle size={12} />{t('group.bots.linked')}</span>
                {' · '}{t('group.bots.polledAgo', { time: formatRelativeTime(bot.lastPolledAt, { mode: 'elapsed' }) })}</div>}
          </div>
        </div>
        {key ? <>
          <div style={settingsSectionLabelStyle}>{t('group.bots.key')}</div>
          <div style={keyBoxStyle}>
            <code className="min-w-0 flex-1" style={monoStyle} data-testid="group-bot-key">{key}</code>
            <Button variant="secondary" size="sm" data-testid="group-bot-key-copy" onClick={() => copy(key, t('group.bots.keyCopied'))}><Copy size={14} />{t('group.bots.copy')}</Button>
          </div>
          <div style={hintStyle}>{t('group.bots.keyOnce')}</div>
        </> : null}
        {bots.error ? <div role="alert" style={settingsErrorStyle}>{bots.error}</div> : null}
        <div style={settingsSectionLabelStyle}>{t('group.bots.instructionsLabel')}</div>
        <div style={instructionsStyle} data-testid="group-bot-instructions">{instructions}</div>
        <Button variant="primary" className="mt-3 w-full" data-testid="group-bot-instructions-copy" onClick={() => copy(instructions, t('group.bots.instructionsCopied'))}>
          <Copy size={14} />{t('group.bots.copyInstructions')}
        </Button>
      </div>
    </>
  )
}

function BotProfile({ bot, bots, groupName, own }: {
  bot: GroupBot
  bots: GroupBotsState
  groupName: string | null
  own: boolean
}) {
  const { t } = useTranslation('messaging')
  const [editing, setEditing] = useState(false)
  const [drafts, setDrafts] = useState<{ name?: string; origin?: string; bio?: string }>({})
  const commit = (field: 'name' | 'origin' | 'bio') => {
    const next = drafts[field]
    setDrafts((current) => ({ ...current, [field]: undefined }))
    if (next === undefined) return
    const was = bot[field] ?? ''
    if (next.trim() === was || (field === 'name' && !next.trim())) return
    void (field === 'origin' ? bots.setOrigin(bot, next) : bots.setProfile(bot, field === 'name' ? { display_name: next } : { bio: next }))
  }
  const field = (name: 'name' | 'origin' | 'bio', label: string, value: string, max?: number) => (
    <Field.Root>
      <Field.Label>{label}</Field.Label>
      <Field.Input autoFocus={name === 'name'} data-testid={`group-bot-${name}`} maxLength={max} disabled={!own} value={drafts[name] ?? value}
        onChange={(event) => setDrafts((current) => ({ ...current, [name]: event.target.value }))} onBlur={() => commit(name)}
        onKeyDown={(event) => { if (event.key === 'Enter' && !isImeComposing(event)) event.currentTarget.blur() }} />
    </Field.Root>
  )
  return (
    <>
      <IntegrationHeader avatar={<Avatar name={bot.name} avatarUrl={bot.avatar} seed={bot.id} size={54} isAgent />}
        name={bot.name} subtitle={<span data-testid="group-bot-group">{groupName && t('group.bots.inNamedGroup', { name: groupName })}</span>}
        editLabel={t('group.bots.editProfile')} editing={editing} onEdit={own ? setEditing : undefined} />
      {own && editing ? (
        <div className="flex flex-col gap-4">
          <div><PictureButton onPick={(file) => { void bots.setAvatar(bot, file) }} /></div>
          {field('name', t('group.bots.name'), bot.name, GROUP_BOT_NAME_MAX)}
          {field('origin', t('group.bots.originOptional'), bot.origin ?? '', GROUP_BOT_ORIGIN_MAX)}
          {field('bio', t('group.bots.bioOptional'), bot.bio ?? '')}
        </div>
      ) : (
        <IntegrationSection>
          <IntegrationRow label={t('group.bots.origin')}>{bot.origin || '—'}</IntegrationRow>
          <IntegrationRow label={t('group.bots.bio')}>{bot.bio || '—'}</IntegrationRow>
        </IntegrationSection>
      )}
    </>
  )
}

/** 设置: the creator's page. 收到什么 is the group managers' to change; the creator sees it like everyone else. */
export function GroupBotSettings({ groupName, bots, botId, viewer, head, bodyStyle, onConnect, onDeleted }: {
  groupName: string | null
  bots: GroupBotsState
  botId: string
  viewer: Viewer
  head: Head
  bodyStyle: CSSProperties
  onConnect: (botId: string) => void
  onDeleted: () => void
}) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const bot = bots.bots?.find((entry) => entry.id === botId) ?? null
  const listenId = useId()
  const [confirming, setConfirming] = useState<'reset' | 'delete' | null>(null)
  const [busy, setBusy] = useState(false)
  if (!bot) return <>{head(t('group.bots.title'))}<div style={bodyStyle}>{bots.error ? <div role="alert" style={settingsErrorStyle}>{bots.error}</div> : null}</div></>
  const own = isOwnBot(bot, viewer.id)
  const confirm = async () => {
    setBusy(true)
    if (confirming === 'reset') {
      const token = await bots.rotate(bot)
      setBusy(false)
      setConfirming(null)
      if (token) { freshKeys.set(bot.id, token); onConnect(bot.id) }
      return
    }
    const removed = await bots.remove(bot)
    setBusy(false)
    setConfirming(null)
    if (removed === null) return
    toast(t('group.bots.deleted'), 'success')
    onDeleted()
  }
  const listen: ListenMode = bot.listenMode ?? 'passive'
  const listenLabel = (mode: ListenMode) => t(mode === 'passive' ? 'group.bots.listenPassive' : 'group.bots.listenActive')
  return (
    <>
      {head(<IntegrationTitle parent={t('group.bots.title')} title={t('group.bots.detailTitle')} />)}
      <div style={bodyStyle} data-testid="group-bot-settings">
        <BotProfile key={bot.id} bot={bot} bots={bots} groupName={groupName} own={own} />

        <IntegrationSection title={t('group.bots.connection')}>
          <IntegrationRow label={t('group.bots.lastPoll')}>
            <span data-testid="group-bot-last-poll">{bot.lastPolledAt ? formatRelativeTime(bot.lastPolledAt, { mode: 'elapsed' }) : t('group.bots.neverPolled')}</span>
          </IntegrationRow>
          {own && <>
            <IntegrationLink icon={<FileText size={17} />} label={t('group.bots.instructionsLabel')} testId="group-bot-open-instructions" onClick={() => onConnect(bot.id)} />
            <IntegrationLink icon={<RotateCcw size={17} />} label={t('group.bots.reset')} testId="group-bot-reset" onClick={() => setConfirming('reset')} />
          </>}
        </IntegrationSection>

        <IntegrationSection title={groupName ? t('group.bots.groupMessages', { name: groupName }) : t('group.bots.receives')}>
          {viewer.canManage ? (
            <div role="radiogroup" aria-label={t('group.bots.receives')} data-testid="group-bot-receives" className="divide-y divide-[var(--border)]">
              {(['passive', 'active'] as const).map((mode) => (
                <label key={mode} className="flex min-h-11 cursor-pointer items-center gap-3 py-2">
                  <input type="radio" name={listenId} value={mode} checked={listen === mode} className="size-4 shrink-0 accent-[var(--fg)] dark:[color-scheme:dark]"
                    onChange={() => { void bots.setListenMode(bot, mode) }} />
                  {listenLabel(mode)}
                </label>
              ))}
            </div>
          ) : <div data-testid="group-bot-receives" className="py-3">{listenLabel(listen)}</div>}
        </IntegrationSection>

        {own && <>
          <IntegrationSection title={t('group.bots.sectionSwitch')}>
            <IntegrationSwitch label={t('group.bots.disable')} checked={bot.disabled} onChange={(next) => { void bots.setDisabled(bot, next) }}
              hint={t(bot.disabled ? 'group.bots.disabledOn' : 'group.bots.disableHint')} />
          </IntegrationSection>
          <IntegrationDelete label={t('group.bots.delete')} hint={t('group.bots.deleteHint')} testId="group-bot-delete" onClick={() => setConfirming('delete')} />
        </>}
        {bots.error ? <div role="alert" style={settingsErrorStyle}>{bots.error}</div> : null}
      </div>
      {confirming ? (
        <WebhookDialog testId={`group-bot-${confirming}-confirm`} onClose={() => setConfirming(null)}
          title={t(confirming === 'reset' ? 'group.bots.resetTitle' : 'group.bots.deleteTitle', { name: bot.name })}
          description={t(confirming === 'reset' ? 'group.bots.resetBody' : 'group.bots.deleteBody')}
          actions={<>
            <Button variant="secondary" disabled={busy} onClick={() => setConfirming(null)}>{t('common.cancel')}</Button>
            <Button variant="danger" disabled={busy} data-testid="group-bot-confirm" onClick={() => { void confirm() }}>{t(confirming === 'reset' ? 'group.bots.resetConfirm' : 'group.bots.deleteConfirm')}</Button>
          </>} />
      ) : null}
    </>
  )
}
