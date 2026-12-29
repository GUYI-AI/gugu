import { metadataSeparator } from '@/i18n/format'
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { PASSWORD_FILL_EVENT, takePasswordFill, takePasswordItem, type PasswordBetaUi, type PasswordField, type PasswordItem, type PasswordSaveDraft, type PasswordSecrets, type PasswordSnapshot, type PasswordUiCommand } from '@gugu/core/shared/passwordBetaProtocol'
import { passwordSaveDraft, passwordVault, PasswordVaultFailure } from '@/lib/passwordBetaNotifications'
import { refreshFailure, useReplica, type Reading, retryOf } from '@/lib/replica'
import { Unknown } from '../ui/Unknown'
import { ReadingSlot } from '../ui/ReadingSlot'
import { ChevronRight, Eye, EyeOff, Lock, LockOpen, Plus, Trash, X } from '@/lib/icons'
import { SettingsGroup, SettingsNote, SettingsPage, SettingsRow } from './SettingsPrimitives'
import { useSettingsDetail } from './SettingsDetailNavigation'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { IconButton } from '../ui/IconButton'
import { SearchField } from '../ui/SearchField'
import { Confirm } from '../password/passwordSheets'
import { RecoveryOffer } from '../password/PasswordRecovery'
import { isMissing, usePasswordCommand } from '../password/passwordModel'
import { PasswordSyncLost } from '../password/PasswordWayOut'
import { PasswordsMissing, PasswordUnlockGate } from '../password/PasswordUnlockGate'
import { ReadFailed } from '@/components/ui/ReadFailed'
import { useContactsStore } from '../../store/contactsContext'
import { Avatar } from '../Avatar'
import { AgentMenu } from './AgentMenu'
import { useOwnedAgents } from './channels/channelAgents'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './SettingsSelect'
import { messageForUser } from '@/lib/userFacingError'

declare global { interface Window { passwordVaultBeta?: PasswordBetaUi } }

/**
 * Settings → 密码. Four screens, laid out after the reference the owner chose (Muse 「安全存储」):
 * list → add/edit → detail (login info, Agent access, delete) → authorized Agents.
 * A credential is key-value: website, account, password, plus any named fields.
 * Access is per credential: listed Agents may read or write; everyone else must ask each time.
 */
type View = { kind: 'list' } | { kind: 'form'; id?: string } | { kind: 'request'; requestId: string } | { kind: 'detail'; id: string } | { kind: 'grants'; id: string }

const host = (origin: string) => { try { return new URL(origin).host } catch { return origin } }
const title = (item: PasswordItem) => item.name || host(item.origin)
/** A list row's second line: its website when it has a name, its account when you may see it, else what it holds. */
function subtitle(t: TFunction<'settings'>, item: PasswordItem): string {
  const parts = [...(item.name ? [host(item.origin)] : []), ...(item.account ? [item.account] : [])]
  if (parts.length) return parts.join(metadataSeparator())
  return [...(item.maskedAccount ? [t('passwords.account')] : []), ...(item.hasPassword ? [t('passwords.password')] : []), ...item.fields.map(field => field.name)].join(t('passwords.listSeparator'))
}
/** Name, website, account (unless secret) and value names; secret values are never in the snapshot to match. */
function matches(item: PasswordItem, query: string): boolean {
  const text = [item.name, host(item.origin), ...item.sites.map(host), item.account ?? item.maskedAccount, ...item.fields.map(field => field.name),
    ...item.fields.map(field => field.value ?? '')].join('\n').toLowerCase()
  return text.includes(query.trim().toLowerCase())
}
type PasswordLevel = PasswordItem['grants'][number]['level']
const LEVEL = { read: 'passwords.levelRead', write: 'passwords.levelWrite' } as const
/** A row is the field: the value is typed straight into it, and what you can do to it shows when you point at it, edit its
 * field, or the keyboard is on it (❌ after a click on one of its buttons: that focus outlived the pointer). */
const ROW = 'group/row'
// No header on mobile. On desktop the header mounts in this same commit, so the action never takes a turn in the body.
function placeAction(host: HTMLElement | null | undefined, action: ReactNode) {
  if (host === undefined) return action
  return host && createPortal(action, host)
}

const actions = (...nodes: ReactNode[]) => <span className="flex shrink-0 items-center opacity-0 transition-opacity duration-[var(--dur-fast)] group-row-kbd-focus:opacity-100 peer-focus-within:opacity-100 group-hover/row:opacity-100 [@media(hover:none)]:opacity-100">{nodes}</span>
const INLINE = 'rounded-[var(--radius-control)] !px-2 !py-1 hover:bg-[var(--hover)] focus:bg-[var(--hover)]'
const control = (input: ReactNode, ...end: ReactNode[]) => <div className="flex w-[400px] items-center gap-1"><div className="peer min-w-0 flex-1">{input}</div>{actions(...end)}</div>
/** Locked: an Agent sees the name only and 咕咕 fills the value. Unlocked: Agents with access may read it. */
const secretMark = (t: TFunction<'settings'>, label: string, secret: boolean, change: (value: boolean) => void) =>
  <IconButton key="secret" size="sm" aria-label={t(secret ? 'passwords.secretOn' : 'passwords.secretOff', { label })} aria-pressed={secret} onClick={() => change(!secret)}
    title={t(secret ? 'passwords.secretOnHint' : 'passwords.secretOffHint')}>{secret ? <Lock /> : <LockOpen />}</IconButton>

export function PasswordSection({ actionsHost }: { actionsHost?: HTMLElement | null } = {}) {
  const vault = useReplica(passwordVault, [])
  const snapshot = vault.state === 'value' ? vault.value : undefined
  const { busy, error, run, clear } = usePasswordCommand()
  const failure = refreshFailure(vault)
  return <PasswordUnlockGate sync={snapshot?.sync} lost={failure instanceof PasswordVaultFailure ? failure.way : undefined} busy={busy} error={error} run={run} clearError={clear}>
    {onRecovered => <PasswordContent vault={vault} snapshot={snapshot} busy={busy} error={error} run={run} clear={clear} actionsHost={actionsHost} onRecovered={onRecovered} />}
  </PasswordUnlockGate>
}

/** Unmounting the credential screens while locked also clears their navigation and draft inputs. */
function PasswordContent({ vault, snapshot, busy, error, run, clear, actionsHost, onRecovered }: Omit<ScreenProps, 'go'> & {
  vault: Reading<PasswordSnapshot>; clear(): void; actionsHost?: HTMLElement | null; onRecovered(code: string): void
}) {
  const { t } = useTranslation('settings')
  const [view, setView] = useState<View>({ kind: 'list' })
  const [query, setQuery] = useState('')
  useEffect(() => {
    const open = () => {
      const requestId = takePasswordFill()
      if (requestId) { clear(); setView({ kind: 'request', requestId }) }
      const id = takePasswordItem()
      if (id) { clear(); setView({ kind: 'detail', id }) }
    }
    open()
    window.addEventListener(PASSWORD_FILL_EVENT, open)
    return () => window.removeEventListener(PASSWORD_FILL_EVENT, open)
  }, [clear])
  const item = 'id' in view && view.id ? snapshot?.items.find(value => value.reference.id === view.id) : undefined
  // A credential deleted elsewhere returns to the list instead of showing a stale page. A form being filled in stays, and adds a new one.
  useEffect(() => { if ('id' in view && view.kind !== 'form' && view.id && snapshot && !item) setView({ kind: 'list' }) }, [view, snapshot, item])
  const go = (next: View) => { clear(); setView(next) }
  const props = { snapshot, busy, run, go, error }
  const offer = <RecoveryOffer snapshot={snapshot} />
  const screen = (() => {
    if (view.kind === 'form') return <CredentialForm key={view.id ?? 'new'} item={item} {...props} />
    if (view.kind === 'request') return <RequestedForm key={view.requestId} requestId={view.requestId} {...props} />
    if (view.kind === 'detail' && item) return <CredentialDetail key={item.reference.id} item={item} {...props} />
    if (view.kind === 'grants' && item && snapshot) return <GrantsPage {...props} item={item} actionsHost={actionsHost} />
  })()
  if (screen) return <>{screen}{offer}</>
  const failure = refreshFailure(vault)
  const missing = failure instanceof PasswordVaultFailure ? failure.code : ''
  if (isMissing(missing)) return <PasswordsMissing code={missing} busy={busy} error={error} run={run} clearError={clear} />
  const add = <Button variant="primary" disabled={busy} onClick={() => go({ kind: 'form' })}>{t('passwords.add')}</Button>
  const hasItems = !!snapshot?.items.length
  const listed = snapshot?.items.filter(value => !query.trim() || matches(value, query))
  return <SettingsPage data-testid="password-settings">
    <div className="flex items-center justify-between gap-3">
      <SettingsNote>{t('passwords.intro')}</SettingsNote>
      {placeAction(actionsHost, add)}
    </div>
    {snapshot?.sync?.state === 'lost' && <PasswordSyncLost way={snapshot.sync.way} busy={busy} error={error} run={run} clearError={clear} onRecovered={onRecovered} />}
    {hasItems && <SearchField aria-label={t('passwords.search')} placeholder={t('passwords.searchPlaceholder')} value={query} onChange={event => setQuery(event.target.value)}
      clearLabel={t('passwords.clearSearch')} onClear={() => setQuery('')} />}
    <SettingsGroup presentation="navigation">
      {vault.state === 'unknown' && <SettingsRow title={<Unknown className="w-40" />} />}
      {listed?.map(value => <SettingsRow key={value.reference.id} title={title(value)} description={subtitle(t, value)}
        control={<span className="flex items-center gap-1 text-[length:var(--font-caption)] text-[var(--text-secondary)]">{!!value.grants.length && t('passwords.agentCount', { count: value.grants.length })}<ChevronRight size={16} aria-hidden="true" className="gg-settings-row-chevron" /></span>}
        onClick={() => go({ kind: 'detail', id: value.reference.id })} />)}
      {hasItems && !listed?.length && <SettingsRow title={<span className="text-[var(--text-secondary)]">{t('passwords.noMatches')}</span>} />}
      {snapshot && !snapshot.items.length && <SettingsRow title={<span className="text-[var(--text-secondary)]">{t('passwords.empty')}</span>} />}
    </SettingsGroup>
    {failure && <ReadFailed kind="page" data-testid="password-vault-failed" message={messageForUser(failure)} onRetry={retryOf(vault)} />}
    {error && <SettingsNote tone="danger" role="alert">{error}</SettingsNote>}
    {offer}
  </SettingsPage>
}

/** The form an Agent's save request opens, with what it proposed (passwordSaveDraft) handed to it once. */
function RequestedForm({ requestId, ...props }: ScreenProps & { requestId: string }) {
  const { t } = useTranslation('settings')
  const draft = useReplica(passwordSaveDraft, [requestId])
  const credentialId = draft.state === 'value' ? draft.value?.credentialId : undefined
  // A request to change a stored credential opens on that credential, once the vault's state is there to find it in.
  if (draft.state === 'value' && draft.value && !(credentialId && !props.snapshot)) {
    const item = credentialId ? props.snapshot?.items.find(value => value.reference.id === credentialId) : undefined
    return <CredentialForm item={item} request={{ id: requestId, draft: draft.value }} {...props} />
  }
  return <RequestWaiting requestId={requestId} go={props.go}>
    <ReadingSlot reading={draft} placeholder="h-40 w-full">
      {value => value ? <Unknown className="h-40 w-full" /> : <SettingsNote>{t('passwords.requestHandled')}</SettingsNote>}
    </ReadingSlot>
  </RequestWaiting>
}

function RequestWaiting({ requestId, go, children }: { requestId: string; go(view: View): void; children: ReactNode }) {
  const { t } = useTranslation('settings')
  useSettingsDetail(`password-request:${requestId}`, t('passwords.addTitle'), () => go({ kind: 'list' }))
  return <SettingsPage data-testid="password-request">{children}</SettingsPage>
}

interface ScreenProps {
  snapshot?: PasswordSnapshot; busy: boolean; error: string
  run(command: PasswordUiCommand): Promise<{ ok: true; snapshot: PasswordSnapshot; secrets?: PasswordSecrets; recoveryCode?: string } | undefined>
  go(view: View): void
}

function CredentialForm({ item, request, busy, run, go, error }: ScreenProps & { item?: PasswordItem; request?: { id: string; draft: PasswordSaveDraft } }) {
  const { t } = useTranslation('settings')
  const editing = !!item
  const back = () => go(item ? { kind: 'detail', id: item.reference.id } : { kind: 'list' })
  useSettingsDetail(editing ? `password-edit:${item.reference.id}` : 'password-add', editing ? title(item) : t('passwords.addTitle'), back)
  const draft = request?.draft
  const [origin, setOrigin] = useState(() => item?.origin ?? draft?.origin ?? '')
  const [name, setName] = useState(() => draft?.name ?? item?.name ?? '')
  const [account, setAccount] = useState(() => draft?.account || item?.account || '')
  const [accountSecret, setAccountSecret] = useState(() => draft?.accountSecret ?? item?.accountSecret ?? false)
  const [password, setPassword] = useState(() => draft?.password ?? '')
  const [sites, setSites] = useState<string[]>(() => item?.sites ?? [])
  const [shown, setShown] = useState(false)
  // A credential without a login, such as an API key, gets the two login rows only on request.
  const [login, setLogin] = useState(() => !item || !!item.maskedAccount || !!item.account || item.hasPassword || !!draft?.account || !!draft?.password)
  // Blank keeps a stored secret. Only an explicit proposal pre-fills it.
  const [fields, setFields] = useState<PasswordField[]>(() => {
    const stored = (item?.fields ?? []).map(field => {
      const proposed = draft?.fields.find(value => value.id === field.id)
      return { id: field.id, name: field.name, value: proposed?.value || field.value || '', secret: proposed?.secret ?? field.secret }
    })
    return [...stored, ...(draft?.fields ?? []).filter(field => !stored.some(value => value.id === field.id)).map(field => ({ ...field, secret: field.secret ?? true }))]
  })
  const storedField = (id: string) => item?.fields.some(field => field.id === id)
  const updateField = (index: number, patch: Partial<PasswordField>) => setFields(list => list.map((field, at) => at === index ? { ...field, ...patch } : field))
  useEffect(() => () => { setPassword(''); setAccount(''); setFields([]) }, [])
  const keep = '••••••••'
  const submit = async () => {
    const result = await run({ type: 'save', origin: origin.trim(), name: name.trim(), account, accountSecret, password,
      fields: fields.filter(field => field.name.trim()).map(field => ({ ...field, name: field.name.trim(), secret: field.secret ?? true })), sites, reference: item?.reference, requestId: request?.id })
    // Not saved: what was typed stays, to be saved again. Leaving the form clears it (above).
    if (!result) return
    const saved = editing ? item : result.snapshot.items.find(value => value.origin === new URL(origin.trim()).origin)
    go(saved ? { kind: 'detail', id: saved.reference.id } : { kind: 'list' })
  }
  const loginRows = () => <>
    {login && <SettingsRow className={ROW} title={t('passwords.account')} control={control(<Field.Input variant="bare" className={INLINE} aria-label={t('passwords.account')} autoComplete="off" type={accountSecret ? 'password' : 'text'} value={account}
      placeholder={editing && accountSecret && item.maskedAccount ? keep : t('passwords.accountPlaceholder')} onChange={event => setAccount(event.target.value)} />,
      secretMark(t, t('passwords.account'), accountSecret, setAccountSecret))} />}
    {login && <SettingsRow className={ROW} title={t('passwords.password')} control={control(
      <Field.Input variant="bare" className={INLINE} aria-label={t('passwords.password')} type={shown ? 'text' : 'password'} autoComplete="new-password" value={password} placeholder={editing && item.hasPassword ? keep : t('passwords.password')} onChange={event => setPassword(event.target.value)} />,
      !!password && <IconButton key="show" size="sm" aria-label={t(shown ? 'passwords.hidePassword' : 'passwords.showPassword')} onClick={() => setShown(value => !value)}>{shown ? <EyeOff /> : <Eye />}</IconButton>)} />}
  </>
  return <SettingsPage data-testid="password-form">
    {draft && <SettingsNote>{t(editing ? 'passwords.requestEdit' : 'passwords.requestSave', { agent: draft.agentName })}</SettingsNote>}
    <form className="contents" onSubmit={event => { event.preventDefault(); void submit() }}>
      <SettingsGroup>
        <SettingsRow className={ROW} title={t('passwords.name')} control={control(<Field.Input variant="bare" className={INLINE} aria-label={t('passwords.name')} value={name} placeholder={t('passwords.namePlaceholder')} onChange={event => setName(event.target.value)} />)} />
        <SettingsRow className={ROW} title={t('passwords.website')} control={control(<Field.Input variant="bare" className={INLINE} required type="url" aria-label={t('passwords.website')} value={origin} readOnly={!!draft} placeholder="https://example.com" onChange={event => setOrigin(event.target.value)} />)} />
        {!!sites.length && <SettingsRow title={t('passwords.alsoFills')} control={<div className="flex w-[400px] flex-wrap gap-1 pl-2">
          {sites.map(site => <span key={site} className="group/site flex h-6 items-center rounded-full bg-[var(--hover)] pl-2 pr-1 text-[length:var(--font-caption)]">{host(site)}
            <IconButton size="sm" aria-label={t('passwords.stopFilling', { site: host(site) })} className="!size-4 text-[var(--text-secondary)] opacity-0 hover:text-[var(--fg)] focus-visible:opacity-100 group-hover/site:opacity-100 [@media(hover:none)]:opacity-100"
              onClick={() => setSites(list => list.filter(value => value !== site))}><X size={11} aria-hidden="true" /></IconButton></span>)}
        </div>} />}
      </SettingsGroup>
      <SettingsGroup>
        {loginRows()}
        {fields.map((field, index) => {
          const label = field.name || t('passwords.thisField')
          const secret = field.secret !== false
          const required = !!draft && !field.value && !storedField(field.id)
          return <SettingsRow key={field.id} className={ROW}
            title={<div className="-ml-2 w-[180px]"><Field.Input variant="bare" className={INLINE} aria-label={t('passwords.fieldName')} value={field.name} placeholder={t('passwords.fieldNamePlaceholder')} onChange={event => updateField(index, { name: event.target.value })} /></div>}
            control={control(
              <Field.Input variant="bare" className={INLINE} aria-label={t('passwords.fieldValue', { name: label })} type={secret ? 'password' : 'text'} autoComplete="off" value={field.value} required={required}
                placeholder={required ? t('passwords.toFill') : secret ? (storedField(field.id) ? keep : t('passwords.secretValue')) : t('passwords.value')}
                onChange={event => updateField(index, { value: event.target.value })} />,
              secretMark(t, label, secret, value => updateField(index, { secret: value })),
              <IconButton key="remove" size="sm" aria-label={t('passwords.removeField', { name: label })} onClick={() => setFields(list => list.filter((_, at) => at !== index))}><Trash /></IconButton>)} />
        })}
        <SettingsRow title={<div className="flex gap-1">
          <Button variant="ghost" size="sm" className="ml-[calc(-1*var(--button-inset))]" onClick={() => setFields(list => [...list, { id: crypto.randomUUID(), name: '', value: '', secret: true }])}><Plus size={14} aria-hidden="true" />{t('passwords.addField')}</Button>
          {!login && <Button variant="ghost" size="sm" onClick={() => setLogin(true)}><Plus size={14} aria-hidden="true" />{t('passwords.addLogin')}</Button>}
        </div>} />
      </SettingsGroup>
      {error && <SettingsNote tone="danger" role="alert">{error}</SettingsNote>}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={back}>{t('passwords.cancel')}</Button>
        <Button variant="primary" type="submit" disabled={busy}>{t(editing ? 'passwords.save' : 'passwords.add')}</Button>
      </div>
    </form>
  </SettingsPage>
}

function CredentialDetail({ snapshot, item, busy, run, go, error }: ScreenProps & { item: PasswordItem }) {
  const { t } = useTranslation('settings')
  useSettingsDetail(`password:${item.reference.id}`, title(item), () => go({ kind: 'list' }))
  const [secrets, setSecrets] = useState<PasswordSecrets>()
  const [confirming, setConfirming] = useState(false)
  // Plaintext lives only while this page is open and is dropped when the credential changes.
  useEffect(() => { setSecrets(undefined) }, [item.reference.version])
  const reveal = async () => {
    if (secrets) { setSecrets(undefined); return }
    const reply = await run({ type: 'reveal', reference: item.reference })
    if (reply?.secrets) setSecrets(reply.secrets)
  }
  const eye = <IconButton size="sm" aria-label={t(secrets ? 'passwords.hide' : 'passwords.showVerified')} disabled={busy} onClick={() => { void reveal() }}>{secrets ? <EyeOff /> : <Eye />}</IconButton>
  const hidden = <span className="tracking-widest text-[var(--text-secondary)]">••••••••</span>
  // Once revealed, keep the eye visible so the person can hide the value again.
  const value = (text: string | undefined, secret?: boolean) => <div className="flex items-center gap-1">
    {secret && snapshot?.canReveal && <span className={secrets ? 'flex' : 'flex opacity-0 transition-opacity duration-[var(--dur-fast)] group-row-kbd-focus:opacity-100 group-hover/row:opacity-100 [@media(hover:none)]:opacity-100'}>{eye}</span>}
    <span className="select-text">{text ?? hidden}</span></div>
  const named = (name: string, secret: boolean) => secret
    ? <span className="flex items-center gap-1">{name}<Lock size={13} aria-label={t('passwords.secret')} className="text-[var(--text-secondary)]" /></span> : name
  // Dots with no way to see what is behind them are explained once: at the password, or at the first kept value without one.
  const explained = snapshot?.canReveal ? undefined : item.hasPassword ? 'password' : item.accountSecret && item.maskedAccount ? 'account' : item.fields.find(field => field.secret)?.id
  const where = (key: string) => key === explained ? t('passwords.showOnMac') : undefined
  const authorized = item.grants.length
  return <SettingsPage data-testid="password-detail">
    <SettingsGroup>
      <SettingsRow title={title(item)}
        description={[...(item.name ? [host(item.origin)] : []), ...item.sites.map(host)].join(metadataSeparator()) || undefined}
        control={<Button variant="ghost" size="sm" onClick={() => go({ kind: 'form', id: item.reference.id })}>{t('passwords.edit')}</Button>} />
    </SettingsGroup>
    <SettingsGroup>
      {(item.account || item.maskedAccount) && <SettingsRow className={ROW} title={named(t('passwords.account'), item.accountSecret)} description={where('account')} control={value(item.account ?? secrets?.account ?? item.maskedAccount, item.accountSecret)} />}
      {item.hasPassword && <SettingsRow className={ROW} title={named(t('passwords.password'), true)} description={where('password')} control={value(secrets?.password, true)} />}
      {item.fields.map(field => <SettingsRow key={field.id} className={ROW} title={named(field.name, field.secret)} description={where(field.id)}
        control={value(field.value ?? secrets?.fields.find(entry => entry.id === field.id)?.value, field.secret)} />)}
    </SettingsGroup>
    <SettingsGroup presentation="navigation">
      <SettingsRow title={t('passwords.authorizedAgents')} description={t('passwords.othersAsk')}
        control={<span className="flex items-center gap-1 text-[var(--text-secondary)]">{authorized ? t('passwords.authorizedCount', { count: authorized }) : t('passwords.none')}<ChevronRight size={16} aria-hidden="true" className="gg-settings-row-chevron" /></span>}
        onClick={() => go({ kind: 'grants', id: item.reference.id })} />
    </SettingsGroup>
    <SettingsGroup presentation="danger">
      <SettingsRow title={<span className="text-[var(--danger)]">{t('passwords.delete')}</span>} onClick={() => setConfirming(true)} />
    </SettingsGroup>
    {error && <SettingsNote tone="danger" role="alert">{error}</SettingsNote>}
    {confirming && <Confirm title={t('passwords.deleteTitle', { name: title(item) })} label={t('passwords.deleteLabel', { name: title(item) })} body={t('passwords.deleteBody')} action={t('passwords.delete')} busy={busy}
      testId="password-delete-dialog" onClose={() => setConfirming(false)}
      onConfirm={() => { void run({ type: 'delete', reference: item.reference }).then(ok => { setConfirming(false); if (ok) go({ kind: 'list' }) }) }} />}
  </SettingsPage>
}

function GrantsPage({ item, busy, run, go, error, actionsHost }: ScreenProps & { item: PasswordItem; actionsHost?: HTMLElement | null }) {
  const { t } = useTranslation(['settings', 'contacts'])
  useSettingsDetail(`password-grants:${item.reference.id}`, t('passwords.authorizedAgents'), () => go({ kind: 'detail', id: item.reference.id }))
  const owned = useOwnedAgents()
  const { contacts, contactsStatus, refreshContacts } = useContactsStore()
  const set = (subject: string, level?: PasswordLevel) => {
    const others = item.grants.filter(grant => grant.subject !== subject)
    void run({ type: 'grants', reference: item.reference, grants: level ? [...others, { subject, level }] : others })
  }
  const add = <AgentMenu agents={owned.filter(agent => !item.grants.some(grant => grant.subject === `agent:${agent.id}`))}
    onPick={id => set(`agent:${id}`, 'read')} label={t('passwords.grantAgent')} empty={contactsStatus === 'ready' ? t('passwords.noCandidates') : t('contacts:common.loading')}
    testId="password-grant-add" trigger={<Button variant="primary" disabled={busy}><Plus size={14} aria-hidden="true" />{t('passwords.grantAgent')}</Button>} />
  return <SettingsPage data-testid="password-grants">
    <div className="flex items-center justify-between gap-3">
      <SettingsNote>{t('passwords.grantsNote')}</SettingsNote>
      {placeAction(actionsHost, add)}
    </div>
    <SettingsGroup>
      {item.grants.map(grant => {
        const id = grant.subject.slice('agent:'.length)
        const agent = contacts.find(contact => contact.id === id)
        // Gone only once the contacts are read and it is not among them.
        const name = agent?.display_name ?? (contactsStatus === 'ready' ? t('passwords.removedAgent') : null)
        return <SettingsRow key={grant.subject} data-testid={`password-grant-${id}`}
          leading={<Avatar name={name ?? ''} avatarUrl={agent?.avatar} seed={id} size="sm" isAgent />}
          title={name ?? <Unknown className="w-32" />}
          control={<GrantLevel name={name ?? ''} level={grant.level} disabled={busy} onChange={level => set(grant.subject, level)} />} />
      })}
      {!item.grants.length && <SettingsRow title={<span className="text-[var(--text-secondary)]">{t('passwords.noGrants')}</span>} />}
    </SettingsGroup>
    {contactsStatus === 'error' && <ReadFailed kind="page" message={t('contacts:common.loadFailed')} onRetry={() => void refreshContacts()} />}
    {error && <SettingsNote tone="danger" role="alert">{error}</SettingsNote>}
  </SettingsPage>
}

/** What one Agent may do with this credential, and taking that away, in one place. */
function GrantLevel({ name, level, disabled, onChange }: { name: string; level: PasswordLevel; disabled: boolean; onChange: (level?: PasswordLevel) => void }) {
  const { t } = useTranslation('settings')
  return <Select<PasswordLevel | 'revoke'> value={level} disabled={disabled} onValueChange={next => { if (next && next !== level) onChange(next === 'revoke' ? undefined : next) }}>
    <SelectTrigger aria-label={`${t('passwords.permission')} ${name}`}><SelectValue>{t(LEVEL[level])}</SelectValue></SelectTrigger>
    <SelectContent align="end" alignItemWithTrigger={false}>
      {(['read', 'write'] as const).map(value => <SelectItem key={value} value={value}>{t(LEVEL[value])}</SelectItem>)}
      <SelectItem value="revoke" className="text-[var(--menu-danger)]">{t('passwords.revoke')}</SelectItem>
    </SelectContent>
  </Select>
}
