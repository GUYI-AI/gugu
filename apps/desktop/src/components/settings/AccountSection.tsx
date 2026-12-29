import { messageForUser } from '@/lib/userFacingError';
import { useEffect, useRef, useState } from 'react'
import { authService } from '../../lib/auth'
import type { AuthUser } from '../../store/auth'
import { Avatar } from '../Avatar'
import { SettingsGroup, SettingsNote, SettingsPage, SettingsRow } from './SettingsPrimitives'
import { SettingsChoice } from './SettingsChoice'
import { Button } from '../ui/Button'
import { LoadingIndicator } from '../../lib/loading/LoadingIndicator'
import { LogOut } from '@/lib/icons'
import { resolveOrLoud } from '@gugu/core/shared/resolveOrLoud'
import { useTranslation } from 'react-i18next'
import { OCCUPATION_KEYS, OCCUPATION_OTHER_MAX, occupationComplete, parseOccupation, type Occupation } from '@gugu/core/shared/firstRun'
import { writeOccupation } from '../../lib/firstRun'
import { ownSettings } from '../../lib/ownSettings'
import { useReplica, retryOf, refreshFailure } from '../../lib/replica'
import { clearViewState, useViewState } from '../../lib/viewStateTable'
import { Unknown } from '../ui/Unknown'
import { RefreshFailed } from '../ui/RefreshFailed'
import '../../i18n/registerMainCatalog'
import { rendererLogger } from '../../lib/log'
import { useCapability } from '../../lib/installationCapabilities'
import { spaces } from '../../features/accounts/spaces'
import { SwitchAccountSheet } from '../me/SwitchAccountSheet'
import { GuguSubscriptionRow } from '../../session/renderer/features/settings/subscriptions/GuguSubscriptionRow'
import { AccountLoginMethods } from './AccountLoginMethods'
import { PasswordRecoveryGroup } from '../password/PasswordRecovery'
import { AccountDeletionSettings } from './accountDeletion/AccountDeletionSettings'

import { ReferralAccountPreview } from '../referralPreview/ReferralPreview'
import { edition } from '@gugu/edition/renderer'
import { isImeComposing } from '@/lib/ime'
import { BlockedSettings } from '../safety/BlockedSettings'
import { useIpRegion } from '../safety/useIpRegion'
import { ReadFailed } from '@/components/ui/ReadFailed'

const log = rendererLogger('settings/account')

interface AccountSectionProps {
  mobile?: boolean
  user: AuthUser | null
  updateUser: (userId: string, fields: Partial<AuthUser>) => void
  logout: () => Promise<{ success: boolean }>
}

type AccountEdit = { nickname?: string; bio?: string; occupation?: { draft: Occupation | null } }
const ACCOUNT_EDIT = { conversation: '', panel: 'settings/account', persist: false }

function AccountBioField({ mobile, value, placeholder, onChange, onKeyDown }: {
  mobile: boolean
  value: string
  placeholder: string
  onChange: (value: string) => void
  onKeyDown: React.KeyboardEventHandler<HTMLInputElement>
}) {
  const field = { id: 'settings-account-bio', className: 'gg-settings-input window-no-drag-region', value, placeholder }
  return mobile
    ? <textarea {...field} rows={2} onChange={event => onChange(event.target.value)} />
    : <input {...field} data-field="wide" onKeyDown={onKeyDown} onChange={event => onChange(event.target.value)} />
}

export function AccountSection({ user, updateUser, logout, mobile = false }: AccountSectionProps) {
  const billing = useCapability('billing')
  const { t } = useTranslation('settings')
  const { t: tMain } = useTranslation('main')
  const managed = edition.account.useManaged()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const region = useIpRegion(user?.id ?? null)

  // Edits not saved yet live in the view-state table (memory only): closing Settings and opening it again keeps them;
  // a restart does not (by design). A field equal to the saved value again is no edit (another device may have saved it).
  const [edit, setEdit] = useViewState<AccountEdit>(ACCOUNT_EDIT, {})
  const savedName = user?.nickname ?? ''
  const savedBio = user?.bio ?? ''
  const nickname = edit.nickname ?? savedName
  const bio = edit.bio ?? savedBio
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saved, setSaved] = useState(false)

  const [avatarUploading, setAvatarUploading] = useState(false)
  const [avatarError, setAvatarError] = useState('')

  const [loggingOut, setLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  // The account the switcher was opened over: it is gone once another one shows.
  const [switchingFrom, setSwitchingFrom] = useState<string | null>(null)
  const keepsAccounts = spaces.available()

  // Occupation uses the same private settings row as onboarding. A failed read cannot open the editor.
  const settingsRow = useReplica(ownSettings, user?.id ? ['user'] : null)
  const occupationReading = settingsRow.state === 'value' ? { ...settingsRow, value: parseOccupation(settingsRow.value) } : settingsRow
  const updateDraft = (patch: AccountEdit) => { setEdit(patch); setSaved(false) }
  const savedOccupation = occupationReading.state === 'value' ? JSON.stringify(occupationReading.value) : null
  const editedOccupation = edit.occupation ? JSON.stringify(edit.occupation.draft) : null
  useEffect(() => {
    const same = {
      nickname: edit.nickname === savedName,
      bio: edit.bio === savedBio,
      occupation: editedOccupation !== null && editedOccupation === savedOccupation,
    }
    if (same.nickname || same.bio || same.occupation) setEdit({ ...(same.nickname ? { nickname: undefined } : {}), ...(same.bio ? { bio: undefined } : {}), ...(same.occupation ? { occupation: undefined } : {}) })
  }, [edit.nickname, edit.bio, editedOccupation, savedOccupation, savedName, savedBio, setEdit])
  const occupation = (() => {
    if (occupationReading.state === 'value') return { kind: 'ready' as const, saved: occupationReading.value, draft: edit.occupation ? edit.occupation.draft : occupationReading.value }
    if (occupationReading.state === 'error') return { kind: 'error' as const, message: t('account.occupationReadFailed') }
    return { kind: 'unknown' as const }
  })()
  const occupationDirty = occupation.kind === 'ready' && JSON.stringify(occupation.draft) !== JSON.stringify(occupation.saved)
  const occupationInvalid = occupationDirty && !occupationComplete(occupation.draft)

  const dirty = nickname.trim() !== savedName || bio !== savedBio || occupationDirty

  const saveFailed = (message: string) => { setSaving(false); setSaveError(message) }
  async function handleSave() {
    if (!user || !dirty) return
    const trimmedName = nickname.trim()
    // fail loud: 名称必填，空名称不静默跳过(否则会假报「已保存」却没写库)
    if (!trimmedName) { setSaveError(t('account.nameRequired')); return }
    setSaving(true); setSaveError(''); setSaved(false)
    const saved: Partial<AuthUser> = {}
    if (trimmedName !== user.nickname) {
      const res = await authService.updateNickname(user.id, trimmedName)
      if (!res.success) { saveFailed(res.error ?? t('account.saveFailed')); return }
      saved.nickname = trimmedName
    }
    if (bio !== savedBio) {
      const res = await authService.updateBio(user.id, bio)
      if (!res.success) { saveFailed(res.error ?? t('account.saveFailed')); return }
      saved.bio = bio.trim() || null
    }
    if (occupationDirty) {
      if (!occupationComplete(occupation.draft)) { saveFailed(t('account.occupationRequired')); return }
      try {
        await writeOccupation(user.id, occupation.draft)
      } catch (e) {
        log.error({ error: e }, 'write occupation failed')
        saveFailed(messageForUser(e)); return
      }
    }
    updateUser(user.id, saved)
    // 存好了:没存的那一份不要了 → 显示持久值(去空白)、dirty 归零、显示「已保存」
    clearViewState(ACCOUNT_EDIT)
    setSaving(false)
    setSaved(true)
  }

  async function handleAvatarChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file || !user) return
    setAvatarUploading(true); setAvatarError('')
    const res = await authService.updateAvatar(user.id, file)
    setAvatarUploading(false)
    if (!res.success) { setAvatarError(res.error ?? t('account.uploadFailed')); return }
    updateUser(user.id, { avatarUrl: res.avatarUrl })
    e.target.value = ''
  }

  async function handleLogout() {
    setLoggingOut(true)
    setLogoutError('')
    try {
      await logout()
    } catch (error) {
      log.error({ error }, 'logout failed')
      setLogoutError(messageForUser(error))
      setLoggingOut(false)
    }
  }

  const saveOnEnter = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && !isImeComposing(event)) void handleSave()
  }
  const requestLogout = () => { void handleLogout() }
  // Where only one account can be signed in, taking another means signing this one out.
  const switchAccount = () => { if (!keepsAccounts) requestLogout(); else if (user) setSwitchingFrom(user.id) }
  const occupationField = () => <SettingsRow
    className="gg-phone-account-occupation"
    stack={!mobile}
    layout={mobile ? 'row' : 'field'}
    title={<label htmlFor="settings-account-occupation">{t('account.occupation')}</label>}
    description={occupation.kind === 'ready' && refreshFailure(settingsRow) ? <RefreshFailed reading={settingsRow} /> : undefined}
    control={occupation.kind !== 'ready' ? (
      occupation.kind === 'unknown' ? <Unknown className="h-8 w-full max-w-xs" /> : (
        <ReadFailed kind="item" className="min-h-9 items-center" message={t('account.occupationUnread')} onRetry={retryOf(settingsRow)} />
      )
    ) : (
      <span className="flex w-full flex-col gap-2">
        <SettingsChoice
          id="settings-account-occupation"
          testId="settings-account-occupation"
          label={t('account.occupation')}
          mobile={mobile}
          value={occupation.draft?.key ?? ''}
          options={[
            ...(occupation.saved ? [] : [{ value: '' as const, label: t('account.occupationUnset') }]),
            ...[...OCCUPATION_KEYS, 'other' as const].map(value => ({ value, label: tMain(`firstRun.occupation.${value}`) })),
          ]}
          onChange={key => {
            const draft: Occupation | null = !key ? null : key === 'other'
              ? { key: 'other', text: occupation.draft?.key === 'other' ? occupation.draft.text : '' }
              : { key }
            updateDraft({ occupation: { draft } })
          }}
        />
        {occupation.draft?.key === 'other' ? (
          <input
            className="gg-settings-input window-no-drag-region"
            data-field="wide"
            data-testid="settings-account-occupation-other"
            maxLength={OCCUPATION_OTHER_MAX}
            aria-invalid={occupationInvalid || undefined}
            value={occupation.draft.text}
            placeholder={tMain('firstRun.otherPlaceholder')}
            onChange={e => updateDraft({ occupation: { draft: { key: 'other', text: e.target.value } } })}
            onKeyDown={saveOnEnter}
          />
        ) : null}
      </span>
    )}
  />
  const avatarField = () => <SettingsGroup className="gg-account-profile-photo" presentation="summary">
    <SettingsRow
      title={user?.nickname ?? t('account.avatar')}
      description={avatarError ? <span style={{ color: 'var(--danger-fg)' }}>{avatarError}</span>
        : region ? <span data-testid="settings-account-ip-region">{region.label} {region.value}</span> : undefined}
      leading={(
        // 头像即按钮:ui/Button 的 ghost(键盘可达、读屏读得出),盒子与侧栏头像按钮同一组数。
        <Button
          variant="ghost"
          size="icon"
          className="size-[var(--control-h-touch)] shrink-0 rounded-[var(--radius-xl)] p-0"
          onClick={() => fileInputRef.current?.click()}
          disabled={avatarUploading}
          aria-label={t('account.uploadAvatar')}
          title={t('account.uploadAvatar')}
        >
          <span className="gg-avatar-upload-frame">
            <Avatar name={resolveOrLoud(user?.nickname, `account nickname ${user?.id}`)} avatarUrl={user?.avatarUrl} seed={user?.id} isAgent={false} size={mobile ? 44 : 'md'} />
            {avatarUploading && (
              <span className="gg-avatar-upload-busy">
                <LoadingIndicator size="inline" />
              </span>
            )}
          </span>
        </Button>
      )}
    />
    <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp" style={{ display: 'none' }} onChange={handleAvatarChange} />
  </SettingsGroup>
  const page = () => <SettingsPage data-testid="settings-account">
    <edition.account.Membership />
    <SettingsNote>{t('account.intro')}</SettingsNote>

    {/* Identity summary and labelled editors retain the original save/upload paths. */}
    {avatarField()}
    <SettingsGroup presentation="editor">
      <SettingsRow
        stack
        layout="field"
        title={<label htmlFor="settings-account-name">{t('account.name')}</label>}
        control={(
          <input
            id="settings-account-name"
            className="gg-settings-input window-no-drag-region"
            data-field="wide"
            value={nickname}
            onChange={e => updateDraft({ nickname: e.target.value })}
            onKeyDown={saveOnEnter}
          />
        )}
      />
      {occupationField()}
      <SettingsRow
        stack
        layout="field"
        data-settings-span="full"
        title={<label htmlFor="settings-account-bio">{t('account.bio')}</label>}
        control={<AccountBioField mobile={mobile} value={bio} placeholder={t('account.bioPlaceholder')}
          onChange={value => updateDraft({ bio: value })} onKeyDown={saveOnEnter} />}
      />
      {/* 保存:表单的最后一行,靠右;状态(失败 / 已保存)在按钮左边。 */}
      <div className="gg-settings-actions">
        {saveError && <span role="alert" className="gg-settings-actions-note" data-tone="danger">{saveError}</span>}
        {saved && !dirty && <span className="gg-settings-actions-note">{t('account.saved')}</span>}
        <Button variant="primary" size="md" onClick={() => { void handleSave() }} disabled={saving || !dirty}>
          {saving ? t('account.saving') : t('account.save')}
        </Button>
      </div>
    </SettingsGroup>

    <edition.account.SignInSection>
      {user && <AccountLoginMethods key={user.id} userId={user.id} mobile={mobile} onEmailChanged={email => updateUser(user.id, { email })} />}
      {user && <PasswordRecoveryGroup />}
      <ReferralAccountPreview />
    </edition.account.SignInSection>

    {mobile && !managed && billing && <GuguSubscriptionRow />}

    {user && <BlockedSettings key={user.id} ownerId={user.id} />}


    {/* Account-wide action stays below the editor and its save feedback. */}
    <SettingsGroup
      presentation="danger"
      footer={logoutError ? <SettingsNote tone="danger" role="alert">{logoutError}</SettingsNote> : undefined}
    >
      <SettingsRow
        title={t('account.logout')}
        description={t('account.logoutNote')}
        control={(
          <Button variant="ghost" size="sm" onClick={requestLogout} disabled={loggingOut} style={{ color: 'var(--danger-fg)' }}>
            <LogOut size={15} />
            {loggingOut ? t('account.loggingOut') : t('account.logout')}
          </Button>
        )}
      />
      <SettingsRow title={t('account.switch')} description={t(keepsAccounts ? 'account.switchKeptNote' : 'account.switchNote')}
        control={<Button variant="ghost" size="sm" onClick={switchAccount} disabled={loggingOut}>{t('account.switch')}</Button>} />
      {user && <AccountDeletionSettings key={user.id} ownerId={user.id} />}
    </SettingsGroup>
    {switchingFrom && switchingFrom === user?.id && <SwitchAccountSheet shownId={switchingFrom} onClose={() => setSwitchingFrom(null)} />}
  </SettingsPage>
  return page()
}
