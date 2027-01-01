import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle, Copy, FileText, RotateCcw } from '@/lib/icons'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { isImeComposing } from '@/lib/ime'
import { formatRelativeTime } from '@/i18n/format'
import { Avatar } from '../Avatar'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { useToast } from '../toastContext'
import { WebhookDialog } from './GroupWebhookPages'
import { IntegrationDelete, IntegrationHeader, IntegrationLink, IntegrationRow, IntegrationSection, IntegrationSwitch } from './IntegrationDetails'
import { settingsErrorStyle, settingsReadOnlyBoxStyle, settingsRowSubtitleStyle, settingsSectionLabelStyle } from './groupSettingsStyles'
import { copyTextWithFeedback } from '../../lib/copyTextWithFeedback'
import { GROUP_BOT_NAME_MAX, GROUP_BOT_ORIGIN_MAX, groupBotInstructions } from '../../lib/groups/groupBots'
import type { BotActions, BotIdentity, NewBot } from './useGroupBots'

// 一个机器人自己的几页(gugu-dev#2745):新建框、接入页、设置页。群详情和市场用的是同一套。

export type Head = (title: ReactNode, action?: ReactNode) => ReactNode

const rowTextStyle: CSSProperties = { flex: 1, minWidth: 0 }
const hintStyle: CSSProperties = { fontSize: 'var(--font-caption)', lineHeight: 'var(--lh-caption)', color: 'var(--muted-fg)', marginTop: 6 }
const monoStyle: CSSProperties = { fontFamily: 'var(--font-family-mono)', fontSize: 'var(--font-caption)', lineHeight: 'var(--lh-caption)', overflowWrap: 'anywhere', wordBreak: 'break-all' }
const keyBoxStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-control)', background: 'var(--card)', padding: '6px 6px 6px 10px' }
const statusCardStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, padding: 12, borderRadius: 'var(--radius-xl)', background: 'var(--muted)' }
const statusLineStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 4, fontSize: 'var(--font-caption)', color: 'var(--muted-fg)', marginTop: 2 }
const linkedStyle: CSSProperties = { color: 'var(--ok-fg)' }
const instructionsStyle: CSSProperties = { ...settingsReadOnlyBoxStyle, fontSize: 'var(--font-caption)', maxHeight: 360, overflowY: 'auto' }
const pictureRowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 12 }

/** Keys shown once: kept here only while the connect page that shows them is open (create, regenerate). */
const freshKeys = new Map<string, string>()

/** Ask for the list again every few seconds while a connect page waits for the bot's first poll. */
function useWatchFirstPoll(reread: () => unknown, waiting: boolean) {
  useEffect(() => {
    if (!waiting) return
    const timer = window.setInterval(() => { void reread() }, 5000)
    return () => window.clearInterval(timer)
  }, [reread, waiting])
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

/** 新建机器人, in a group or from the market (which names the product it is for). */
export function BotCreateDialog({ create: make, error, initial, onClose, onCreated }: {
  create: (input: NewBot) => Promise<{ id: string; token: string } | null>
  error: string | null
  initial?: { name: string; origin: string }
  onClose: () => void
  onCreated: (botId: string) => void
}) {
  const { t } = useTranslation('messaging')
  const [name, setName] = useState(initial?.name ?? '')
  const [origin, setOrigin] = useState(initial?.origin ?? '')
  const [bio, setBio] = useState('')
  const [avatar, setAvatar] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The face the bot will have is its id's, which it gets on create; until then the dialog's own one stands in.
  const [seed] = useState(() => `bot-draft:${crypto.randomUUID()}`)
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])
  const create = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    const bot = await make({ name, origin, bio, avatar })
    setBusy(false)
    if (!bot) return
    freshKeys.set(bot.id, bot.token)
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
        {error ? <div role="alert" style={settingsErrorStyle}>{error}</div> : null}
      </>}
      actions={<>
        <Button variant="secondary" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={busy || !name.trim()} data-testid="group-bot-create-submit" onClick={() => { void create() }}>{t('group.bots.create')}</Button>
      </>} />
  )
}

/** 接入: whether it has come yet, the key (only right after create or regenerate), and the text to hand over. */
export function BotConnect({ bot, botId, error, reread, head, bodyStyle }: {
  /** Null until its list is read. */
  bot: BotIdentity | null
  botId: string
  error: string | null
  /** Reads the list `bot` is from again. */
  reread: () => unknown
  head: Head
  bodyStyle: CSSProperties
}) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const [key] = useState(() => freshKeys.get(botId) ?? null)
  useEffect(() => () => { freshKeys.delete(botId) }, [botId])
  const waiting = !!bot && !bot.lastPolledAt
  useWatchFirstPoll(reread, waiting)
  if (!bot) return <>{head(t('group.bots.connect'))}<div style={bodyStyle}>{error ? <div role="alert" style={settingsErrorStyle}>{error}</div> : null}</div></>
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
        {error ? <div role="alert" style={settingsErrorStyle}>{error}</div> : null}
        <div style={settingsSectionLabelStyle}>{t('group.bots.instructionsLabel')}</div>
        <div style={instructionsStyle} data-testid="group-bot-instructions">{instructions}</div>
        <Button variant="primary" className="mt-3 w-full" data-testid="group-bot-instructions-copy" onClick={() => copy(instructions, t('group.bots.instructionsCopied'))}>
          <Copy size={14} />{t('group.bots.copyInstructions')}
        </Button>
      </div>
    </>
  )
}

function BotProfile({ bot, actions, subtitle, own }: {
  bot: BotIdentity
  actions: BotActions
  subtitle: ReactNode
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
    void (field === 'origin' ? actions.setOrigin(bot, next) : actions.setProfile(bot, field === 'name' ? { display_name: next } : { bio: next }))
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
        name={bot.name} subtitle={<span data-testid="group-bot-group">{subtitle}</span>}
        editLabel={t('group.bots.editProfile')} editing={editing} onEdit={own ? setEditing : undefined} />
      {own && editing ? (
        <div className="flex flex-col gap-4">
          <div><PictureButton onPick={(file) => { void actions.setAvatar(bot, file) }} /></div>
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

/** 设置: the creator's page. `groups` is where it is managed from: this group's messages, or every group it is in. */
export function BotSettings({ bot, actions, error, own, title, subtitle, groups, head, bodyStyle, onConnect, onDeleted }: {
  bot: BotIdentity
  actions: BotActions
  error: string | null
  own: boolean
  title: ReactNode
  /** Under the bot's name. */
  subtitle: ReactNode
  groups: ReactNode
  head: Head
  bodyStyle: CSSProperties
  onConnect: (botId: string) => void
  onDeleted: () => void
}) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const [confirming, setConfirming] = useState<'reset' | 'delete' | null>(null)
  const [busy, setBusy] = useState(false)
  if (!bot) return <>{head(t('group.bots.title'))}<div style={bodyStyle}>{error ? <div role="alert" style={settingsErrorStyle}>{error}</div> : null}</div></>
  const confirm = async () => {
    setBusy(true)
    if (confirming === 'reset') {
      const token = await actions.rotate(bot)
      setBusy(false)
      setConfirming(null)
      if (token) { freshKeys.set(bot.id, token); onConnect(bot.id) }
      return
    }
    const removed = await actions.remove(bot)
    setBusy(false)
    setConfirming(null)
    if (removed === null) return
    toast(t('group.bots.deleted'), 'success')
    onDeleted()
  }
  return (
    <>
      {head(title)}
      <div style={bodyStyle} data-testid="group-bot-settings">
        <BotProfile key={bot.id} bot={bot} actions={actions} subtitle={subtitle} own={own} />

        <IntegrationSection title={t('group.bots.connection')}>
          <IntegrationRow label={t('group.bots.lastPoll')}>
            <span data-testid="group-bot-last-poll">{bot.lastPolledAt ? formatRelativeTime(bot.lastPolledAt, { mode: 'elapsed' }) : t('group.bots.neverPolled')}</span>
          </IntegrationRow>
          {own && <>
            <IntegrationLink icon={<FileText size={17} />} label={t('group.bots.instructionsLabel')} testId="group-bot-open-instructions" onClick={() => onConnect(bot.id)} />
            <IntegrationLink icon={<RotateCcw size={17} />} label={t('group.bots.reset')} testId="group-bot-reset" onClick={() => setConfirming('reset')} />
          </>}
        </IntegrationSection>

        {groups}

        {own && <>
          <IntegrationSection title={t('group.bots.sectionSwitch')}>
            <IntegrationSwitch label={t('group.bots.disable')} checked={bot.disabled} onChange={(next) => { void actions.setDisabled(bot, next) }}
              hint={t(bot.disabled ? 'group.bots.disabledOn' : 'group.bots.disableHint')} />
          </IntegrationSection>
          <IntegrationDelete label={t('group.bots.delete')} hint={t('group.bots.deleteHint')} testId="group-bot-delete" onClick={() => setConfirming('delete')} />
        </>}
        {error ? <div role="alert" style={settingsErrorStyle}>{error}</div> : null}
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
