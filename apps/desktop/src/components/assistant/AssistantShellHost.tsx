import { deviceMachines } from '@gugu/core/shared/deviceMachines'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import type { CloudComputerSnapshot } from '@gugu/core/cloud/cloudComputer'
import type { Device } from '@gugu/core/shared/types/chat'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { useAssistantDm } from './useAssistantDm'
import { Button } from '../ui/Button'
import { SettingsGroup, SettingsNote, SettingsRow } from '../settings/SettingsPrimitives'
import { CloudComputerDot, CloudComputerRowStatus } from '../settings/CloudComputerSection'
import {
  installAssistantShellBridge,
  publishAssistantShell,
  readAssistantShellBridge,
  type AssistantSetupStep,
  type AssistantShellSnapshot,
} from '../../lib/assistantShellBridge'
import { cloudComputer, cloudFailureOf, cloudSnapshotOf, useCloudComputer } from '../../lib/cloudComputer'
import { assistantIdentityState, myAssistant, useMyAssistantContact } from '../../lib/myAssistant'
import { assistantHomePlace, withoutAssistantHome } from '../../lib/assistantHome'
import { readSetupStep, subscribeSetupStep, writeSetupStep } from '../../lib/assistantSetupState'
import { confirmOwnedAgentArchive } from '../../lib/archiveOwnedAgent'
import { notify } from '../../lib/notices'
import { messageForUser } from '../../lib/userFacingError'
import { i18n } from '../../i18n'
import { isMember, useSpendingPower } from '../../lib/billing/useSpendingPower'
import { membershipSettingsSection } from '../../lib/billing/settingsDestination'
import { rendererLogger } from '../../lib/log'
import { installShellSlots } from '../../lib/shellSlots'
import { platform } from '../../platform'
import { UI_EVENTS } from '../../lib/uiEvents'
import { openAssistantPageInApp } from '../../lib/assistantEntry'
import { useAuth, type AuthUser } from '../../store/auth'
import { hasTeamAccountMarker } from '@/features/team/accountKind'
import { useContactsStore, type ContactsContextValue } from '../../store/contactsContext'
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
 * Where its setup used to be (the App's setup layer and its settings page without an assistant). The assistant is retired
 * (gugu-dev#1708): nobody can set one up, so an installed copy of its App gets the retired line here.
 */
export function OnboardingSlot() {
  const { t } = useTranslation('assistant')
  return <SettingsNote>{t('retired.setup')}</SettingsNote>
}

/**
 * 咕咕设置页(画在它 App 的面板上,AssistantSettingsPage)里的状态那一组。
 * 连接状态(只取真实读数)、它花了多少积分、关闭;背后是它住的那台云端宿主,但说的一律是它
 * (owner 10-15:用户看不到它住在哪;❌「云电脑」「运行中 / 休眠中」)。owner 10-17:Agent 没有休息这回事 ——
 * ❌「休息中」「这次醒着」「现在叫醒」「休息」那几行;宿主闲时收回、有事自己醒,那是后台资源的事。
 * App 的齿轮打开那一页;全局设置里没有咕咕(owner 11-12)。
 */
export function AssistantStatusGroups({
  snapshot,
  device,
  assistantName,
}: {
  snapshot: CloudComputerSnapshot
  device: Device | null
  assistantName: string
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
  const ownerUserId = user?.id ?? null
  useAssistantIdentityRefresh(ownerUserId, snapshot)
  useAssistantShellActions({ contact, updateAgentProfile, removeOwnedAgent, ownerUserId })
  // 这台电脑能不能当它的家:桌面版(有本机运行时)才行,网页 / 手机装不了它。
  const localDeviceId = platform.capabilities.agentRuntime ? devices.find((d) => d.is_current_device)?.device_id ?? null : null
  const home = useMemo(() => (contact ? assistantHomePlace(mine.homeDeviceId, devices, cloudDeviceId) : null), [contact, mine.homeDeviceId, devices, cloudDeviceId])

  const assistantState = assistantIdentityState(contact !== null, mine.reading, contactsStatus)
  // 会员档:最左栏入口在「还没有咕咕」时按它写提示;没读到、读不到 = null(不当成非会员)。
  const spending = useSpendingPower(user)
  const member = teamAccount ? null : isMember(spending)
  // 云上正在开 = 管家说 provisioning。
  const preparing = !contact && snapshot?.state === 'provisioning'
  // 引导走到哪一步(记在这台电脑上):还没有它 = 前半(欢迎 → 起名 → 称呼 → 安家);安好之后接着连应用 → 一切就绪。
  const storedStep = useSyncExternalStore(
    subscribeSetupStep,
    () => readSetupStep(ownerUserId),
  )
  const setup: AssistantSetupStep | null = contact ? storedStep : assistantState === 'none' ? 'shell' : null
  const deviceCount = deviceMachines(withoutAssistantHome([...devices, ...(phones ?? [])], cloudDeviceId)).length
  usePublishAssistantShell({
    deviceCount, cloud, localDeviceId, snapshot, contact, assistantState, user, dm, home, setup, member, teamAccount, preparing,
  })

  return null
}

function useAssistantIdentityRefresh(ownerUserId: string | null, snapshot: CloudComputerSnapshot | null) {
  const readyCloudDeviceId = snapshot?.state === 'awake' ? snapshot.deviceId : null
  useEffect(() => {
    // A retry completes the same provision and identity: the contacts key can
    // remain unchanged. Re-read its marker when the host reports completion.
    if (ownerUserId && readyCloudDeviceId) void myAssistant.refresh()
  }, [ownerUserId, readyCloudDeviceId])
}

function useAssistantShellActions({
  contact, updateAgentProfile, removeOwnedAgent, ownerUserId,
}: Pick<ContactsContextValue, 'updateAgentProfile' | 'removeOwnedAgent'> & {
  contact: ContactUser | null
  ownerUserId: string | null
}) {
  useEffect(() => {
    const bridge = readAssistantShellBridge()
    if (!bridge) return
    bridge.setActions({
      renameAssistant: async (name) => {
        if (!contact) throw new Error('personal assistant is not in contacts')
        await updateAgentProfile(contact.id, { name })
      },
      archive: async () => {
        if (!contact) throw new Error('personal assistant is not in contacts')
        try {
          if (await confirmOwnedAgentArchive(contact.id, contact.display_name, removeOwnedAgent)) notify({ title: i18n.t('toast.deletedAgent', { ns: 'contacts' }), tier: 'success' })
        } catch (error) {
          log.error({ error: String(error) }, 'archive assistant failed')
          notify({ title: i18n.t('toast.deleteAgentFailed', { ns: 'contacts' }), description: messageForUser(error), tier: 'error' })
        }
      },
      openModel: () => {
        openAssistantPageInApp('settings')
      },
      refreshCloud: () => void cloudComputer.refresh(),
      advanceSetup: (next) => {
        if (ownerUserId) writeSetupStep(ownerUserId, next === 'shell' ? null : next)
      },
    })
    return () => bridge.setActions(null)
  }, [contact, updateAgentProfile, removeOwnedAgent, ownerUserId])
}

function usePublishAssistantShell({
  deviceCount, cloud, localDeviceId, snapshot, contact, assistantState, user, dm, home, setup, member, teamAccount, preparing,
}: Pick<AssistantShellSnapshot, 'assistantState' | 'home' | 'setup' | 'member' | 'preparing'> & {
  deviceCount: number
  cloud: ReturnType<typeof useCloudComputer>
  localDeviceId: string | null
  snapshot: CloudComputerSnapshot | null
  contact: ContactUser | null
  user: AuthUser | null
  dm: ReturnType<typeof useAssistantDm>
  teamAccount: boolean
}) {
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
    })
  }, [deviceCount, cloud, localDeviceId, snapshot, contact, assistantState, user?.nickname, user?.id, user?.avatarUrl, dm.chatId, dm.failed, home, setup, member, teamAccount, preparing])
}
