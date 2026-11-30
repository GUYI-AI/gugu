import { messageForUser } from '@/lib/userFacingError';
import { confirmOwnedAgentArchive } from '@/lib/archiveOwnedAgent'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { rendererLogger } from '../../lib/log'
import { Palette } from '@/lib/icons'
import type { AgentSettingsPaneProps } from './types'
import { useContactsStore } from '../../store/contactsContext'
import { useAuth } from '../../store/auth'
import { useToast } from '../toastContext'
import { asClass, profileInputClass } from './agentSettingsStyles'
import { useIsAssistantAvatar } from '../../lib/avatarIdentity'
import { OwnedAgentAvatar } from '../contacts/OwnedAgentAvatar'
import { Button } from '../ui/Button'
import { AgentPauseRow } from './AgentPauseRow'
import './AgentProfilePane.css'

const profileLog = rendererLogger('agents/profile')

export function AgentProfilePane({ agent, onClose, onOpenTab }: AgentSettingsPaneProps) {
  const { t } = useTranslation('agents')
  const assistant = useIsAssistantAvatar(agent.id)
  const { updateAgentProfile, removeOwnedAgent } = useContactsStore()
  const { user } = useAuth()
  const { toast } = useToast()

  const isOwnedAgent = agent.type === 'agent' && !!agent.owner_user_id && agent.owner_user_id === user?.id

  const [name, setName] = useState(agent.display_name)
  // #1228: bio 受控 — 原先 textarea 是 defaultValue 非受控、保存只存 name、bio 静默丢。
  const [bio, setBio] = useState(agent.bio ?? '')
  // 头像不在这里另存一份:形象页、别的设备随时会改它,这一页只显示库里那份(选了新照片时显示预览)。
  const [nameError, setNameError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState(false)

  async function handleSave() {
    if (!isOwnedAgent) return
    const normalizedName = name.trim()
    if (!normalizedName) {
      setNameError(t('settings.profile.nameRequired'))
      return
    }
    setNameError(null)
    setSaving(true)
    try {
      // The face is changed by clicking it (OwnedAgentAvatar); ❌ carry the one seen on opening back — that would undo it.
      await updateAgentProfile(agent.id, { name: normalizedName, bio })
      setName(normalizedName)
      toast(t('settings.profile.saved'), 'success')
    } catch (err) {
      console.error('[AgentProfilePane] failed to save agent profile', err)
      toast(t('settings.profile.saveFailed'), 'error', messageForUser(err))
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete() {
    if (!isOwnedAgent) return
    setRemoving(true)
    try {
      if (!(await confirmOwnedAgentArchive(agent.id, agent.display_name, removeOwnedAgent))) { setRemoving(false); return }
      toast(t('toast.deletedAgent', { ns: 'contacts' }), 'success')
      onClose?.()
    } catch (err) {
      profileLog.error({ err: String((err as Error)?.message ?? err) }, 'delete agent failed')
      toast(t('settings.profile.deleteFailed'), 'error', messageForUser(err))
      setRemoving(false)
    }
  }

  return (
    <div className="gg-agent-profile">
      <div className="gg-agent-profile-content" data-testid="agent-profile-content">
      {/* 头像 + 名称 — verbatim layout from design line 973 */}
      <div className={asClass.profileRow}>
        {/* #1461: 走统一 <Avatar>（seed=agent.id）而非裸 <img>；canonical preset/upload URL
            与聊天列表 / 新建群聊 / 通讯录 等所有 surface 共享同一 projection。 */}
        <div className={asClass.profileAvatar}>
          <OwnedAgentAvatar agentId={agent.id} name={agent.display_name} avatar={agent.avatar} ownerUserId={agent.owner_user_id}
            size={52} openLook={onOpenTab ? () => onOpenTab('look') : undefined} />
        </div>
        <div className={asClass.profileAprField}>
          <div className={asClass.profileLabel}>{t('settings.profile.name')}</div>
          <div className={asClass.profileNameWrap}>
            <input
              className={profileInputClass()}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                if (nameError) setNameError(null)
              }}
              disabled={!isOwnedAgent || saving}
              aria-invalid={nameError ? 'true' : undefined}
              aria-describedby={nameError ? 'agent-profile-name-error' : undefined}
              // TODO(agent-bio-update): read-only for non-owned agents; rename only for owned
            />
            {/* chevron */}
            <svg
              className={asClass.profileNameChevron}
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="m6 9 6 6 6-6"/>
            </svg>
          </div>
          {nameError && (
            <div id="agent-profile-name-error" className={asClass.profileError} role="alert">
              {nameError}
            </div>
          )}
        </div>
      </div>

      {/* The face is changed by clicking it above (OwnedAgentAvatar), as a group's is; the assistant's 形象 also has its studio here. */}
      {assistant && onOpenTab ? (
        <div className={asClass.profileField}>
          <div className={asClass.profileLabel}>{t('settings.profile.avatar')}</div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="gg-as-profile-look"
              onClick={() => onOpenTab('look')}
            >
              <Palette aria-hidden="true" className="h-4 w-4" />
              {t('settings.profile.openStudio')}
            </Button>
          </div>
        </div>
      ) : null}

      {/* Agent ID */}
      <div className={asClass.profileField}>
        <div className={asClass.profileLabel}>{t('settings.profile.idLabel')}</div>
        <input
          className={profileInputClass('readonly')}
          readOnly
          value={agent.id}
        />
      </div>

      {/* 简介 */}
      <div className={asClass.profileField}>
        <div className={asClass.profileLabel}>{t('settings.profile.bio')}</div>
        <textarea
          className={profileInputClass('textarea')}
          placeholder={t('settings.profile.bioPlaceholder')}
          value={bio}
          onChange={(e) => setBio(e.target.value)}
          disabled={!isOwnedAgent || saving}
        />
      </div>

        <div className="gg-agent-profile-manage">
          <AgentPauseRow agent={agent} />
          <Button className="gg-as-profile-danger" variant="danger" onClick={handleDelete} disabled={!isOwnedAgent || saving || removing}>
            {removing ? t('settings.profile.deleting') : t('settings.profile.deleteAgent')}
          </Button>
        </div>
      </div>
      <div className="gg-agent-profile-actions" data-testid="agent-profile-actions">
        <div className="gg-agent-profile-save-row">
          <Button className="gg-as-profile-save" variant="primary" onClick={handleSave} disabled={!isOwnedAgent || saving || removing}>
            {saving ? t('common.saving') : t('common.save')}
          </Button>
        </div>
      </div>
    </div>
  )
}
