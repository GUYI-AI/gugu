import { edition } from '@gugu/edition/renderer'
import { useEffect, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { useMobileShell } from '@/hooks/useMobileShell'
import type { GroupChatSettings, UpdateGroupChatSettingsInput } from '@gugu/core/shared/types/chat'
import { GroupAgentFloodSettings } from './GroupAgentFloodSettings'
import { joinModeDescription } from './chatPresentation'
import { SettingsNavRow, SettingsSelectRow, SettingsToggleRow } from './groupSettingsUi'
import { Unknown } from '../ui/Unknown'
import { ResourceUsage } from '../usage/ResourceUsage'
import { SectionLabel } from '../ui/SectionLabel'
import { GroupCapacity } from './GroupCapacity'
import { resourceUsage } from '../../lib/usage/resources'
import {
  settingsCenteredRowStyle,
  settingsInputStyle,
  settingsMutedTextStyle,
  settingsRowLabelStyle,
  settingsSectionLabelStyle,
} from './groupSettingsStyles'

const { RoomLink } = edition.directory
const firstSectionLabelStyle: CSSProperties = { ...settingsSectionLabelStyle, marginTop: 0 }
const limitErrorStyle: CSSProperties = { fontSize: 'var(--font-caption)', color: 'var(--danger-fg)', marginTop: -8, paddingBottom: 8 }
const limitStyle: CSSProperties = { ...settingsMutedTextStyle, display: 'flex', alignItems: 'center', gap: 4 }

/**
 * @@@6418 「群管理」二级页 —— 只有群主/管理员进得来(入口在一级页按角色渲染)。
 * 原来这些开关对普通成员以禁用态铺在一级页上;现在整页只对管理者存在。
 * 所有项即时落库(useGroupChatSettings.update);成员上限是数字,回车或失焦才写。
 */
export function GroupSettingsManagePage({ chatId, settings, totalMembers, onUpdate, webhookCount, onOpenWebhooks }: {
  chatId: string
  settings: GroupChatSettings
  /** null until the roster is read. */
  totalMembers: number | null
  onUpdate: (input: UpdateGroupChatSettingsInput) => Promise<boolean>
  /** #3934 null until the group's webhooks are read. */
  webhookCount: number | null
  onOpenWebhooks: () => void
}) {
  const { t } = useTranslation('messaging')
  const { t: settingsText } = useTranslation('settings')
  const mobile = useMobileShell()
  // The non-null group settings column represents an unset cap with int4 max.
  const memberLimit = settings.max_members === 2_147_483_647 ? '' : String(settings.max_members)
  const [maxMembersDraft, setMaxMembersDraft] = useState(memberLimit)
  const [limitInvalid, setLimitInvalid] = useState(false)
  useEffect(() => { setMaxMembersDraft(memberLimit); setLimitInvalid(false) }, [chatId, memberLimit])

  const commitMaxMembers = () => {
    const next = Number(maxMembersDraft.trim())
    if (maxMembersDraft === memberLimit || next === settings.max_members) { setLimitInvalid(false); return }
    // 空 / 小数 / <1:不发请求、不把非法值乐观写进本地(否则输入框会闪出 NaN),留着草稿并说明原因。
    if (!maxMembersDraft.trim() || !Number.isInteger(next) || next < 1) { setLimitInvalid(true); return }
    setLimitInvalid(false)
    void onUpdate({ max_members: next }).then((ok) => {
      if (ok) void resourceUsage.refresh(chatId)
      else setMaxMembersDraft(memberLimit)
    })
  }

  const joinModes = [
    ['open', t('group.settings.joinModeOptions.open')],
    ['approval', t('group.settings.joinModeOptions.approval')],
    ['invite_only', t('group.settings.joinModeOptions.inviteOnly')],
  ] as const
  const content = (
    <>
      <div className="gg-room-manage-section" style={firstSectionLabelStyle}>{t('group.settings.sectionJoin')}</div>
      <SettingsSelectRow title={t('group.settings.joinMode')} description={joinModeDescription(settings.join_mode, t)}
        value={settings.join_mode} options={joinModes} onChange={(next) => { void onUpdate({ join_mode: next }) }} />
      <SettingsToggleRow
        title={t('group.settings.allowMemberInvite')}
        description={t('group.settings.allowMemberInviteDescription')}
        ariaLabel={t('group.settings.allowMemberInviteAria')}
        checked={settings.allow_member_invite}
        onChange={(next) => { void onUpdate({ allow_member_invite: next }) }}
      />
      <SettingsToggleRow
        title={t('group.settings.agentApproval')}
        description={t('group.settings.agentApprovalDescription')}
        ariaLabel={t('group.settings.agentApprovalAria')}
        checked={settings.agent_join_approval}
        onChange={(next) => { void onUpdate({ agent_join_approval: next }) }}
      />

      <div className="gg-room-manage-section" style={settingsSectionLabelStyle}>{t('group.settings.sectionInvite')}</div>
      <SettingsToggleRow
        title={t('group.settings.inviteLink')}
        description={t('group.settings.inviteLinkDescription')}
        ariaLabel={t('group.settings.inviteLinkAria')}
        checked={settings.invite_link_enabled}
        onChange={(next) => { void onUpdate({ invite_link_enabled: next }) }}
      />
      {settings.invite_link_enabled && RoomLink ? <RoomLink chatId={chatId} Choice={SettingsSelectRow} /> : null}

      <div className="gg-room-manage-section" style={settingsSectionLabelStyle}>{t('group.settings.sectionAgents')}</div>
      {/* @@@5856 / #5999 agent 数量线(含话题阈值)统一在群设置里管,❌ 回到成员面板。 */}
      <GroupAgentFloodSettings key={chatId} chatId={chatId} scope="group" />

      <div className="gg-room-manage-section" style={settingsSectionLabelStyle}>{t('group.settings.sectionExternal')}</div>
      <SettingsNavRow title={t('group.webhooks.title')} testId="group-settings-webhooks" onClick={onOpenWebhooks}
        value={webhookCount === null ? <Unknown className="w-[4ch]" /> : webhookCount ? t('group.webhooks.navCount', { count: webhookCount }) : t('group.webhooks.navNone')} />

      <div className="gg-room-manage-section" style={settingsSectionLabelStyle}>{t('group.settings.sectionMembers')}</div>
      <div style={settingsCenteredRowStyle}>
        <div className="gg-room-row-label" style={settingsRowLabelStyle}>{t('group.settings.memberLimit')}</div>
        <div style={limitStyle}>
          <span>{totalMembers ?? <Unknown className="w-[2ch]" />} /</span>
          <input
            type="number"
            min={1}
            aria-label={t('group.settings.memberLimit')}
            placeholder={memberLimit ? undefined : settingsText('usage.resources.unlimited')}
            value={maxMembersDraft}
            onChange={(event) => setMaxMembersDraft(event.target.value)}
            className="gg-room-number"
            aria-invalid={limitInvalid || undefined}
            onBlur={commitMaxMembers}
            onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }}
            style={settingsInputStyle}
          />
        </div>
      </div>
      {limitInvalid ? <div role="alert" style={limitErrorStyle}>{t('group.settings.memberLimitError')}</div> : null}
      <GroupCapacity chatId={chatId} management />
      <SectionLabel className="gg-room-usage-heading !mt-4 !px-0" trailing={settingsText('usage.resources.columns')}>{settingsText('usage.resources.group')}</SectionLabel>
      <ResourceUsage groupId={chatId} keys={['group_agents', 'group_bots']} />
    </>
  )
  return mobile ? <div className="gg-room-manage">{content}</div> : content
}
