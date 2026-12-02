import { messageForUser } from '@/lib/userFacingError';
import { useEffect, useRef, useState } from 'react'
import { authService } from '../../lib/auth'
import type { AuthUser } from '../../store/auth'
import { Avatar } from '../Avatar'
import { SettingsGroup, SettingsNote, SettingsPage, SettingsRow } from './SettingsPrimitives'
import { SettingsChoice } from './SettingsChoice'
import { Button } from '../ui/Button'
import { LogOut } from '@/lib/icons'
import { resolveOrLoud } from '@gugu/core/shared/resolveOrLoud'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { OCCUPATION_KEYS, OCCUPATION_OTHER_MAX, occupationComplete, parseOccupation, type Occupation } from '@gugu/core/shared/firstRun'
import { writeOccupation } from '../../lib/firstRun'
import { ownSettings } from '../../lib/ownSettings'
import { useReplica, retryOf, refreshFailure, type Reading } from '../../lib/replica'
import { clearViewState, useViewState } from '../../lib/viewStateTable'
import { Unknown } from '../ui/Unknown'
import { RefreshFailed } from '../ui/RefreshFailed'
import '../../i18n/registerMainCatalog'
import { rendererLogger } from '../../lib/log'
import { officialServicesEnabled } from '@gugu/core/cloud/optionalServices'
import { GuguSubscriptionRow } from '../../session/renderer/features/settings/subscriptions/GuguSubscriptionRow'
import { AccountLoginMethods } from './AccountLoginMethods'
import { PasswordRecoveryGroup } from '../password/PasswordRecovery'
import { AccountDeletionSettings } from './accountDeletion/AccountDeletionSettings'

import { ReferralAccountPreview } from '../referralPreview/ReferralPreview'
import { TeamAccountMembership, TeamAccountMethods } from '@/features/team/TeamAccount'
import { hasTeamAccountMarker } from '@/features/team/accountKind'
import { AccountIdentityMigration } from '@/features/team/AccountIdentityMigration'
import { isImeComposing } from '@/lib/ime'

const log = rendererLogger('settings/account')

interface AccountSectionProps {
  mobile?: boolean
  user: AuthUser | null
  updateUser: (user: AuthUser) => void
  logout: () => Promise<{ success: boolean }>
}

type AccountEdit = { nickname?: string; bio?: string; occupation?: { draft: Occupation | null } }
const ACCOUNT_EDIT = { conversation: '', panel: 'settings/account', persist: false }

export function AccountSection({ user, updateUser, logout, mobile = false }: AccountSectionProps) {
  const { t } = useTranslation('settings')
  const { t: tMain } = useTranslation('main')
  const { t: tTeam } = useTranslation('team')
  const teamAccount = hasTeamAccountMarker(user)
  const profile = useAccountProfileDraft(user, teamAccount, t)
  const save = useAccountProfileSave(user, updateUser, t, profile)
  const avatar = useAccountAvatarUpload(user, updateUser, t)
  const [loggingOut, setLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState('')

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

  return (
    <SettingsPage data-testid="settings-account">
      {teamAccount && <TeamAccountMembership />}
      <SettingsNote>{t('account.intro')}</SettingsNote>

      {/* Identity summary and labelled editors retain the original save/upload paths. */}
      {renderAccountAvatar(t, user, avatar)}
      {renderAccountProfileEditor(mobile, teamAccount, t, tMain, profile, save)}

      {teamAccount ? <TeamAccountMethods /> : <>
        {user && <AccountLoginMethods key={user.id} userId={user.id} onEmailChanged={email => updateUser({ ...user, email })} />}
        {user && <PasswordRecoveryGroup />}
        <ReferralAccountPreview />
      </>}

      {mobile && !teamAccount && officialServicesEnabled() && (
        <GuguSubscriptionRow />
      )}

      {user && officialServicesEnabled() && <AccountIdentityMigration key={`${user.id}:${user.accountKind}`} user={user} />}

      {/* Account-wide action stays below the editor and its save feedback. */}
      <SettingsGroup
        presentation="danger"
        footer={logoutError ? <SettingsNote tone="danger" role="alert">{logoutError}</SettingsNote> : undefined}
      >
        <SettingsRow
          title={t('account.logout')}
          description={t('account.logoutNote')}
          control={(
            <Button variant="ghost" size="sm" onClick={() => { void handleLogout() }} disabled={loggingOut} style={{ color: 'var(--danger-fg)' }}>
              <LogOut size={15} />
              {loggingOut ? t('account.loggingOut') : t('account.logout')}
            </Button>
          )}
        />
        <SettingsRow title={tTeam('accountSwitch')} description={tTeam('accountSwitchNote')}
          control={<Button variant="ghost" size="sm" onClick={() => { void handleLogout() }} disabled={loggingOut}>{tTeam('accountSwitch')}</Button>} />
        {user && <AccountDeletionSettings key={user.id} ownerId={user.id} />}
      </SettingsGroup>
    </SettingsPage>
  )
}

function useAccountProfileDraft(user: AuthUser | null, teamAccount: boolean, t: TFunction<'settings'>) {
  // Edits not saved yet live in the view-state table (memory only): closing Settings and opening it again keeps them;
  // a restart does not (by design). A field equal to the saved value again is no edit (another device may have saved it).
  const [edit, setEdit] = useViewState<AccountEdit>(ACCOUNT_EDIT, {})
  const nickname = edit.nickname ?? user?.nickname ?? ''
  const bio = edit.bio ?? user?.bio ?? ''
  const setNickname = (value: string) => setEdit({ nickname: value })
  const setBio = (value: string) => setEdit({ bio: value })
  const { settingsRow, occupation, occupationDirty, occupationInvalid, setOccupationEdit } =
    useAccountOccupationDraft(user, teamAccount, t, edit, setEdit)
  const dirty = nickname.trim() !== (user?.nickname ?? '') || (bio ?? '') !== (user?.bio ?? '') || occupationDirty
  return { nickname, bio, setNickname, setBio, dirty, settingsRow, occupation, occupationDirty, occupationInvalid, setOccupationEdit }
}

type AccountProfileDraft = ReturnType<typeof useAccountProfileDraft>

function useAccountOccupationDraft(
  user: AuthUser | null,
  teamAccount: boolean,
  t: TFunction<'settings'>,
  edit: AccountEdit,
  setEdit: (patch: Partial<AccountEdit>) => void,
) {
  // 身份(product spec:新账号在「认识你」里填,这里能改)。存在账号设置里、只有本人读得到,不进名片。
  // 读不到 = 这一行如实说读不到、不给改,❌ 当成没填让人覆盖掉原值。
  // 身份是自己那一行设置里的一个键:和首次引导、文件存储等读同一份(lib/ownSettings)。
  const settingsRow = useReplica(ownSettings, user?.id && !teamAccount ? ['user'] : null)
  const occupationReading = settingsRow.state === 'value' ? { ...settingsRow, value: parseOccupation(settingsRow.value) } : settingsRow
  // 改了但还没存的那一份;没有 = 没动过,显示存着的。
  const occupationEdit = edit.occupation ?? null
  const setOccupationEdit = (next: { draft: Occupation | null } | null) => setEdit({ occupation: next ?? undefined })
  useAccountDraftCleanup(edit, setEdit, user, occupationReading)
  const occupation = occupationReading.state === 'value'
    ? { kind: 'ready' as const, saved: occupationReading.value, draft: occupationEdit ? occupationEdit.draft : occupationReading.value }
    : occupationReading.state === 'error'
      // Said in words with a retry (the reason goes to the log): ❌ a raw「TypeError: Failed to fetch」.
      ? { kind: 'error' as const, message: t('account.occupationReadFailed') }
      : { kind: 'unknown' as const }
  const occupationDirty = !teamAccount && occupation.kind === 'ready' && JSON.stringify(occupation.draft) !== JSON.stringify(occupation.saved)
  const occupationInvalid = occupation.kind === 'ready' && occupationDirty && !occupationComplete(occupation.draft)
  return { settingsRow, occupation, occupationDirty, occupationInvalid, setOccupationEdit }
}

function useAccountDraftCleanup(
  edit: AccountEdit,
  setEdit: (patch: Partial<AccountEdit>) => void,
  user: AuthUser | null,
  occupationReading: Reading<Occupation | null>,
) {
  const savedOccupation = occupationReading.state === 'value' ? JSON.stringify(occupationReading.value) : null
  const editedOccupation = edit.occupation ? JSON.stringify(edit.occupation.draft) : null
  useEffect(() => {
    const same = {
      nickname: edit.nickname !== undefined && edit.nickname === (user?.nickname ?? ''),
      bio: edit.bio !== undefined && edit.bio === (user?.bio ?? ''),
      occupation: editedOccupation !== null && editedOccupation === savedOccupation,
    }
    if (same.nickname || same.bio || same.occupation) setEdit({ ...(same.nickname ? { nickname: undefined } : {}), ...(same.bio ? { bio: undefined } : {}), ...(same.occupation ? { occupation: undefined } : {}) })
  }, [edit.nickname, edit.bio, editedOccupation, savedOccupation, user?.nickname, user?.bio, setEdit])
}

function useAccountProfileSave(
  user: AuthUser | null,
  updateUser: AccountSectionProps['updateUser'],
  t: TFunction<'settings'>,
  { dirty, nickname, bio, occupation, occupationDirty }: AccountProfileDraft,
) {
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saved, setSaved] = useState(false)

  async function handleSave() {
    if (!user || !dirty) return
    const trimmedName = nickname.trim()
    // fail loud: 名称必填，空名称不静默跳过(否则会假报「已保存」却没写库)
    if (!trimmedName) { setSaveError(t('account.nameRequired')); return }
    setSaving(true); setSaveError(''); setSaved(false)
    const next = { ...user }
    // 名称
    if (trimmedName !== user.nickname) {
      const res = await authService.updateNickname(user.id, trimmedName)
      if (!res.success) { setSaving(false); setSaveError(res.error ?? t('account.saveFailed')); return }
      next.nickname = trimmedName
    }
    // 简介
    if ((bio ?? '') !== (user.bio ?? '')) {
      const res = await authService.updateBio(user.id, bio)
      if (!res.success) { setSaving(false); setSaveError(res.error ?? t('account.saveFailed')); return }
      next.bio = bio.trim() || null
    }
    // 身份
    if (occupation.kind === 'ready' && occupationDirty) {
      if (!occupationComplete(occupation.draft)) { setSaving(false); setSaveError(t('account.occupationRequired')); return }
      try {
        await writeOccupation(user.id, occupation.draft)
      } catch (e) {
        log.error({ error: e }, 'write occupation failed')
        setSaving(false); setSaveError(messageForUser(e)); return
      }
    }
    updateUser(next)
    // 存好了:没存的那一份不要了 → 显示持久值(去空白)、dirty 归零、显示「已保存」
    clearViewState(ACCOUNT_EDIT)
    setSaving(false)
    setSaved(true)
  }
  return { saving, saveError, saved, setSaved, handleSave }
}

function useAccountAvatarUpload(user: AuthUser | null, updateUser: AccountSectionProps['updateUser'], t: TFunction<'settings'>) {
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [avatarUploading, setAvatarUploading] = useState(false)
  const [avatarError, setAvatarError] = useState('')

  async function handleAvatarChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file || !user) return
    setAvatarUploading(true); setAvatarError('')
    const res = await authService.updateAvatar(user.id, file)
    setAvatarUploading(false)
    if (!res.success) { setAvatarError(res.error ?? t('account.uploadFailed')); return }
    updateUser({ ...user, avatarUrl: res.avatarUrl })
    e.target.value = ''
  }
  return { fileInputRef, avatarUploading, avatarError, handleAvatarChange }
}

function renderAccountAvatar(
  t: TFunction<'settings'>,
  user: AuthUser | null,
  { fileInputRef, avatarUploading, avatarError, handleAvatarChange }: ReturnType<typeof useAccountAvatarUpload>,
) {
  return (
    <SettingsGroup presentation="summary">
      <SettingsRow
        title={user?.nickname ?? t('account.avatar')}
        description={avatarError ? <span style={{ color: 'var(--danger-fg)' }}>{avatarError}</span> : t('account.avatar')}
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
              <Avatar name={resolveOrLoud(user?.nickname, `account nickname ${user?.id}`)} avatarUrl={user?.avatarUrl} seed={user?.id} isAgent={false} size="md" />
              {avatarUploading && (
                <span className="gg-avatar-upload-busy">
                  <span className="gg-avatar-upload-spinner" />
                </span>
              )}
            </span>
          </Button>
        )}
      />
      <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp" style={{ display: 'none' }} onChange={handleAvatarChange} />
    </SettingsGroup>
  )
}

function renderAccountProfileEditor(
  mobile: boolean,
  teamAccount: boolean,
  t: TFunction<'settings'>,
  tMain: TFunction<'main'>,
  profile: AccountProfileDraft,
  save: ReturnType<typeof useAccountProfileSave>,
) {
  const { saving, saveError, saved, setSaved, handleSave } = save
  const { nickname, bio, setNickname, setBio, dirty } = profile
  return (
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
            onChange={e => { setNickname(e.target.value); setSaved(false) }}
            onKeyDown={e => { if (e.key === 'Enter' && !isImeComposing(e)) void handleSave() }}
          />
        )}
      />
      {!teamAccount && renderAccountOccupationField(mobile, t, tMain, profile, save)}
      <SettingsRow
        stack
        layout="field"
        data-settings-span="full"
        title={<label htmlFor="settings-account-bio">{t('account.bio')}</label>}
        control={(
          <input
            id="settings-account-bio"
            className="gg-settings-input window-no-drag-region"
            data-field="wide"
            value={bio ?? ''}
            onChange={e => { setBio(e.target.value); setSaved(false) }}
            onKeyDown={e => { if (e.key === 'Enter' && !isImeComposing(e)) void handleSave() }}
            placeholder={t('account.bioPlaceholder')}
          />
        )}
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
  )
}

function renderAccountOccupationField(
  mobile: boolean,
  t: TFunction<'settings'>,
  tMain: TFunction<'main'>,
  { settingsRow, occupation, occupationInvalid, setOccupationEdit }: AccountProfileDraft,
  save: ReturnType<typeof useAccountProfileSave>,
) {
  return (
    <SettingsRow
      stack
      layout="field"
      title={<label htmlFor="settings-account-occupation">{t('account.occupation')}</label>}
      description={occupation.kind === 'ready' && refreshFailure(settingsRow) ? <RefreshFailed reading={settingsRow} /> : undefined}
      control={occupation.kind !== 'ready' ? (
        occupation.kind === 'unknown' ? <Unknown className="h-8 w-full max-w-xs" /> : (
          <span className="gg-settings-row-value flex items-center gap-2" role="alert">{occupation.message}
            <Button variant="secondary" size="sm" onClick={retryOf(settingsRow)}>{t('staleRead.retry', { ns: 'common' })}</Button></span>
        )
      ) : renderAccountOccupationChoice(mobile, t, tMain, occupation, occupationInvalid, setOccupationEdit, save)}
    />
  )
}

function renderAccountOccupationChoice(
  mobile: boolean,
  t: TFunction<'settings'>,
  tMain: TFunction<'main'>,
  occupation: Extract<AccountProfileDraft['occupation'], { kind: 'ready' }>,
  occupationInvalid: boolean,
  setOccupationEdit: AccountProfileDraft['setOccupationEdit'],
  { setSaved, handleSave }: ReturnType<typeof useAccountProfileSave>,
) {
  return (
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
          setOccupationEdit({ draft }); setSaved(false)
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
          onChange={(e) => { setOccupationEdit({ draft: { key: 'other', text: e.target.value } }); setSaved(false) }}
          onKeyDown={e => { if (e.key === 'Enter' && !isImeComposing(e)) void handleSave() }}
        />
      ) : null}
    </span>
  )
}
