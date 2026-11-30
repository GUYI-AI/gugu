import { deviceMachines } from '@gugu/core/shared/deviceMachines'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import type { CloudComputerSnapshot } from '@gugu/core/cloud/cloudComputer'
import type { Device } from '@gugu/core/shared/types/chat'
import { useAssistantDm } from './useAssistantDm'
import { MeetingReminder } from './MeetingReminder'
import { QuickChatHost } from './QuickChatHost'
import { ASSISTANT_PROMOTED } from '@/session/shared/extensions/assistant-entry'
import { AgentSettingsModal } from '../agentsettings/AgentSettingsModal'
import { Button } from '../ui/Button'
import { SettingsGroup, SettingsNote, SettingsRow } from '../settings/SettingsPrimitives'
import { CloudComputerDot, CloudComputerRowStatus } from '../settings/CloudComputerSection'
import {
  installAssistantShellBridge,
  publishAssistantShell,
  readAssistantShellBridge,
  type AssistantSetupStep,
} from '../../lib/assistantShellBridge'
import { canSetUpCloudAssistant, cloudComputer, cloudFailureOf, cloudSnapshotOf, useCloudComputer } from '../../lib/cloudComputer'
import { assistantIdentityState, myAssistant, useMyAssistantContact } from '../../lib/myAssistant'
import { assistantHomePlace, withoutAssistantHome } from '../../lib/assistantHome'
import { readSetupStep, subscribeSetupStep, writeSetupStep } from '../../lib/assistantSetupState'
import { assistantResumeStore } from '../../lib/assistantSetup'
import { ASSISTANT_HOME_CHANNELS } from '../../lib/assistantHomeIpc'
import { desktopIpc } from '../../platform/desktopIpc'
import { confirmOwnedAgentArchive } from '../../lib/archiveOwnedAgent'
import { notify } from '../../lib/notices'
import { messageForUser } from '../../lib/userFacingError'
import { i18n } from '../../i18n'
import { isMember, useSpendingPower } from '../../lib/billing/useSpendingPower'
import { membershipSettingsSection } from '../../lib/billing/settingsDestination'
import { rendererLogger } from '../../lib/log'
import { installShellSlots } from '../../lib/shellSlots'
import { platform } from '../../platform'
import { assistantRulesState, useAssistantRulesStuckNotice } from '../../lib/assistantRulesState'
import { useReplica } from '../../lib/replica'
import { AssistantOnboarding } from './AssistantOnboarding'
import { QuickChatSettingsGroup } from './ComputerHomeSettings'
import { AssistantMoveGroup, type AssistantMoveGroupProps } from './AssistantMoveGroup'
import { AssistantMoveDialog } from './AssistantMoveDialog'
import { UI_EVENTS } from '../../lib/uiEvents'
import { openAssistantPageInApp } from '../../lib/assistantEntry'
import { useAuth } from '../../store/auth'
import { hasTeamAccountMarker } from '@/features/team/accountKind'
import { useContactsStore } from '../../store/contactsContext'
import { useDevicesStore } from '../../store/devicesContext'
import type { ActiveSection } from '@gugu/core/shared/enums/settingsSectionModels'
import '../../i18n/registerAssistantCatalog'

const log = rendererLogger('assistant/shell')

installAssistantShellBridge()
installShellSlots()

function openSettings(section: ActiveSection) {
  window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section } }))
}

/**
 * 还没有咕咕:给它安家的流程(欢迎 → 起名选色 → 称呼 → 安家),会员一键住云上、非会员装在这台电脑上。
 * 画在咕咕 App 面板上的开通那一层(AssistantSetupPage)与它的设置页(没有它时)画的是同一份,数据都从壳的 store 读。
 */
export function OnboardingSlot({ snapshot: given, device: givenDevice }: { snapshot?: CloudComputerSnapshot | null; device?: Device | null } = {}) {
  const { t } = useTranslation('assistant')
  const { user } = useAuth()
  const { devices } = useDevicesStore()
  const cloud = useCloudComputer()
  const snapshot = given !== undefined ? given : cloudSnapshotOf(cloud)
  const cloudDeviceId = snapshot?.deviceId ?? null
  const device = givenDevice !== undefined ? givenDevice : cloudDeviceId ? devices.find((d) => d.device_id === cloudDeviceId) ?? null : null
  const localDeviceId = platform.capabilities.agentRuntime ? devices.find((d) => d.is_current_device)?.device_id ?? null : null
  if (!user?.id) return null
  // Retired (assistant-entry.ts): an installed copy of its App still asks for its setup; it says so instead.
  if (!ASSISTANT_PROMOTED) return <SettingsNote>{t('retired.setup')}</SettingsNote>
  return (
    <AssistantOnboarding
      ownerUserId={user.id}
      ownerName={user.nickname ?? null}
      snapshot={snapshot}
      device={device}
      cloudAvailable={!hasTeamAccountMarker(user) && canSetUpCloudAssistant(cloud)}
      localDeviceId={localDeviceId}
    />
  )
}

/**
 * 咕咕设置页(画在它 App 的面板上,AssistantSettingsPage)里的状态 / 快速聊天 / 关闭三组。
 * 连接状态(只取真实读数)、它花了多少积分、关闭;背后是它住的那台云端宿主,但说的一律是它
 * (owner 10-15:用户看不到它住在哪;❌「云电脑」「运行中 / 休眠中」)。owner 10-17:Agent 没有休息这回事 ——
 * ❌「休息中」「这次醒着」「现在叫醒」「休息」那几行;宿主闲时收回、有事自己醒,那是后台资源的事。
 * App 的齿轮打开那一页;全局设置里没有咕咕(owner 11-12)。
 */
export function AssistantStatusGroups({
  snapshot,
  device,
  assistantName,
  move = null,
}: {
  snapshot: CloudComputerSnapshot
  device: Device | null
  assistantName: string
  /** 搬家那一组(桌面传;手机没有「这台电脑」可搬回,不传)。 */
  move?: AssistantMoveGroupProps | null
}) {
  const { t } = useTranslation('assistant')
  return (
    <>
      <SettingsGroup title={t('settings.machine')}>
        <SettingsRow
          title={t('settings.cloudName', { name: assistantName })}
          leading={device ? <CloudComputerDot device={device} /> : undefined}
          description={device ? <CloudComputerRowStatus device={device} snapshot={snapshot} onUpgrade={() => openSettings(membershipSettingsSection())} /> : null}
          data-testid="assistant-settings-status"
        />
        <SettingsRow title={t('settings.billing', { name: assistantName })} description={t('settings.billingNote')} control={<Button size="sm" onClick={() => openSettings('usage')}>{t('settings.usage')}</Button>} />
      </SettingsGroup>
      {move ? <AssistantMoveGroup {...move} /> : null}
      <QuickChatSettingsGroup assistantName={assistantName} />
    </>
  )
}


/**
 * #7199 「助理」App 在壳这一侧的那一半(见 lib/assistantShellBridge.ts):把云电脑、个人助理是谁发布给会话页,
 * 并把壳自己的组件画进 App 留的格子。挂在 MainLayout 里(通讯录、设备、登录态都在它外面)。
 */
export function AssistantShellHost() {
  const { user } = useAuth()
  const teamAccount = hasTeamAccountMarker(user)
  const { contacts, contactsStatus, updateAgentProfile, removeOwnedAgent } = useContactsStore()
  const { devices, phones } = useDevicesStore()
  const cloud = useCloudComputer()
  const snapshot = cloudSnapshotOf(cloud)
  const cloudDeviceId = snapshot?.deviceId ?? null
  // 按库里的标记认(lib/myAssistant.ts),❌ 按名字、❌ 按住在哪台:会员住云上、非会员住自己的电脑,它会搬家。
  const mine = useMyAssistantContact(contacts)
  const contact = mine.contact
  // 和它的那条私聊:聊天格子画它,「今天」页读它的文件夹 —— 同一条,在这里认一次。
  const dm = useAssistantDm(contact?.id ?? null)
  // 它的 agent 设置只有形象(形象工坊)一页(owner 11-12);null = 没开。
  const [settingsTab, setSettingsTab] = useState<'look' | null>(null)
  const ownerUserId = user?.id ?? null
  const readyCloudDeviceId = snapshot?.state === 'awake' ? snapshot.deviceId : null
  useEffect(() => {
    // A retry completes the same provision and identity: the contacts key can
    // remain unchanged. Re-read its marker when the host reports completion.
    if (ownerUserId && readyCloudDeviceId) void myAssistant.refresh()
  }, [ownerUserId, readyCloudDeviceId])
  useEffect(() => {
    const bridge = readAssistantShellBridge()
    if (!bridge) return
    bridge.setActions({
      renameAssistant: async (name) => {
        if (!contact) throw new Error('personal assistant is not in contacts')
        await updateAgentProfile(contact.id, { name })
      },
      openLook: () => setSettingsTab('look'),
      archive: async () => {
        if (!contact) throw new Error('personal assistant is not in contacts')
        try {
          if (await confirmOwnedAgentArchive(contact.id, contact.display_name, removeOwnedAgent)) notify({ title: i18n.t('toast.deletedAgent', { ns: 'contacts' }), tier: 'success' })
        } catch (error) {
          log.error({ error: String(error) }, 'archive assistant failed')
          notify({ title: i18n.t('toast.deleteAgentFailed', { ns: 'contacts' }), description: messageForUser(error), tier: 'error' })
        }
      },
      // #1925 App 打开的「模型」:它在 App 资料页(画在 App 面板上),直接开到模型那一屏。
      openModel: () => {
        openAssistantPageInApp('settings', 'aimodel')
      },
      refreshCloud: () => void cloudComputer.refresh(),
      advanceSetup: (next) => {
        if (ownerUserId) writeSetupStep(ownerUserId, next === 'shell' ? null : next)
      },
    })
    return () => bridge.setActions(null)
  }, [contact, updateAgentProfile, removeOwnedAgent, ownerUserId])
  // 这台电脑能不能当它的家:桌面版(有本机运行时)才行,网页 / 手机装不了它。
  const localDeviceId = platform.capabilities.agentRuntime ? devices.find((d) => d.is_current_device)?.device_id ?? null : null
  const home = useMemo(() => (contact ? assistantHomePlace(mine.homeDeviceId, devices, cloudDeviceId) : null), [contact, mine.homeDeviceId, devices, cloudDeviceId])

  const assistantState = assistantIdentityState(contact !== null, mine.reading, contactsStatus)
  // 会员档:最左栏入口在「还没有咕咕」时按它写提示;没读到、读不到 = null(不当成非会员)。
  const spending = useSpendingPower(user)
  const member = teamAccount ? null : isMember(spending)
  // 云上正在开 = 管家说 provisioning。
  const preparing = !contact && snapshot?.state === 'provisioning'
  const rules = useReplica(assistantRulesState, [])
  useAssistantRulesStuckNotice(rules.state === 'value' && rules.value.stuck)
  // gugu-dev#1708 Retired: a setup an earlier version left on this computer (the database refused it) is dropped, never resumed.
  // With no assistant, the fresh home that setup prepared here goes too; an existing assistant's home and memory stay.
  useEffect(() => {
    if (!ownerUserId || (assistantState !== 'none' && assistantState !== 'found')) return
    for (const record of assistantResumeStore.list(ownerUserId)) {
      assistantResumeStore.forget(ownerUserId, record.operationId)
      if (assistantState !== 'none' || !localDeviceId || record.deviceId !== localDeviceId) continue
      void desktopIpc()?.invoke(ASSISTANT_HOME_CHANNELS.wipe)
        .catch((error: unknown) => log.warn({ error: String(error) }, 'abandoned assistant home could not be removed'))
    }
  }, [ownerUserId, assistantState, localDeviceId])
  // 引导走到哪一步(记在这台电脑上):还没有它 = 前半(欢迎 → 起名 → 称呼 → 安家);安好之后接着连应用 → 一切就绪。
  const storedStep = useSyncExternalStore(
    subscribeSetupStep,
    () => readSetupStep(ownerUserId),
  )
  const setup: AssistantSetupStep | null = contact ? storedStep : assistantState === 'none' ? 'shell' : null
  const deviceCount = deviceMachines(withoutAssistantHome([...devices, ...(phones ?? [])], cloudDeviceId)).length
  useEffect(() => {
    publishAssistantShell({
      deviceCount,
      cloudAvailable: !teamAccount && cloud.state === 'value' && cloud.value.available,
      canHostHere: !!localDeviceId,
      cloud: snapshot,
      loadError: cloudFailureOf(cloud),
      assistant: contact ? { id: contact.id, display_name: contact.display_name, avatar: contact.avatar, created_at: contact.created_at ?? null, agent_type: contact.agent_type } : null,
      assistantState,
      ownerName: user?.nickname ?? null,
      ownerId: user?.id ?? null,
      ownerAvatar: user?.avatarUrl ?? null,
      chatId: dm.chatId,
      chatReadFailed: !!dm.failed,
      home,
      setup,
      member: teamAccount ? true : member,
      preparing,
      rulesPending: rules.state === 'value' && rules.value.pending,
    })
  }, [deviceCount, cloud, localDeviceId, snapshot, contact, assistantState, user?.nickname, user?.id, user?.avatarUrl, dm.chatId, dm.failed, home, setup, member, teamAccount, preparing, rules])

  return (
    <>
      {settingsTab && contact ? <AgentSettingsModal key={settingsTab} agent={contact} initialTab={settingsTab} onClose={() => setSettingsTab(null)} /> : null}
      {/* 搬家的弹窗:搬着时设置页上的搬家那一组会换位置、重挂,弹窗不跟着丢(状态在 assistant-move-controller)。 */}
      <AssistantMoveDialog />
      {/* 会议提醒(语音笔记):有个人助理才看日历 —— 录下的要交给它整理;下线后没有。 */}
      <MeetingReminder enabled={ASSISTANT_PROMOTED && !!contact} />
      {/* 快速聊天:全局快捷键叫出的那扇小窗(只在桌面版;下线后没有,assistant-entry.ts)。 */}
      {ASSISTANT_PROMOTED ? <QuickChatHost
        assistant={contact ? { id: contact.id, display_name: contact.display_name, avatar: contact.avatar } : null}
        assistantState={assistantState}
        chatId={dm.chatId}
        chatFailed={dm.failed}
        retryChat={dm.retry}
      /> : null}
    </>
  )
}
