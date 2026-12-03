import { useCallback, useEffect } from 'react'
import type { SidebarTab } from '@gugu/core/shared/enums/sidebarTabModels'
import { isAssistantSettingsSection, type ActiveSection } from '@gugu/core/shared/enums/settingsSectionModels'
import { navigateMobile } from '@/mobile/navigateMobile'
import { deviceRecoveryTarget } from '../../lib/deviceActionsIntent'
import { openRetiredAssistantPage } from '../../lib/retiredAssistantRoutes'
import { UI_EVENTS } from '../../lib/uiEvents'
import { settingsDeviceStore, LOCAL_DEVICE_SCOPE } from '@renderer/features/remote-hosts/device-scope-store'
import { requestSettingsFocus } from '../../components/settings/settings-focus'

/** Opening settings at a section, and the window event other surfaces (the session page, menus) use to ask for it. */
export function useOpenSettingsSection({ mobile, setActiveTab, setSettingsModalOpen, setSettingsSection, setSettingsPane, setAddCustomModel, settingsLinkedRef }: {
  mobile: boolean
  setActiveTab: (tab: SidebarTab) => void
  setSettingsModalOpen: (open: boolean) => void
  setSettingsSection: (section: ActiveSection) => void
  setSettingsPane: (pane: 'nav' | 'detail') => void
  setAddCustomModel: (on: boolean) => void
  settingsLinkedRef: { current: boolean }
}) {
  // @@@1507 直达指定设置 section(侧栏「额度」→ quota)。移动端无设置弹窗:直达「我的」tab 对应 detail 面。
  const openSettingsSection = useCallback((section: ActiveSection) => {
    if (!mobile && isAssistantSettingsSection(section)) {
      setSettingsModalOpen(false)
      openRetiredAssistantPage(section === 'assistant' ? 'settings' : 'connected-apps')
      return
    }
    if (mobile && section === 'assistant') return
    setSettingsSection(section)
    if (mobile) {
      settingsLinkedRef.current = true
      navigateMobile(() => { setSettingsPane('detail'); setActiveTab('settings') }, 'push')
      return
    }
    setSettingsModalOpen(true)
  }, [setActiveTab, mobile, setSettingsModalOpen, setSettingsSection, setSettingsPane, settingsLinkedRef])

  // 会话页要打开设置(⌘, / 应用菜单 / 命令面板 / 浏览器工具栏「管理配置」):设置只有这一个弹窗(product spec)。
  // 指了格就落到那一格;没指就照原样打开(上次停在哪一格就是哪一格)。
  useEffect(() => {
    const open = (event: Event) => {
      const { section, action, deviceId, machine } = (event as CustomEvent<{
        machine?: string | null
        deviceId?: string
        section?: ActiveSection
        action?: 'add-custom-model' | 'review-model'
      }>).detail ?? {}
      if (section === 'model' && machine !== undefined) settingsDeviceStore.select(machine ?? LOCAL_DEVICE_SCOPE)
      if (section === 'devices' && typeof deviceId === 'string') deviceRecoveryTarget.set(deviceId)
      setAddCustomModel(section === 'model' && action === 'add-custom-model')
      requestSettingsFocus(section === 'model' && action === 'review-model' ? 'review-model' : null)
      if (section) openSettingsSection(section)
      else setSettingsModalOpen(true)
    }
    // Feedback replaces the settings modal; sibling modal focus layers otherwise block its form.
    const closeForFeedback = () => setSettingsModalOpen(false)
    window.addEventListener(UI_EVENTS.openSettings, open)
    window.addEventListener(UI_EVENTS.sessionpageOpenFeedback, closeForFeedback)
    window.addEventListener(UI_EVENTS.closeSettings, closeForFeedback)
    return () => {
      window.removeEventListener(UI_EVENTS.openSettings, open)
      window.removeEventListener(UI_EVENTS.sessionpageOpenFeedback, closeForFeedback)
      window.removeEventListener(UI_EVENTS.closeSettings, closeForFeedback)
    }
  }, [openSettingsSection, setAddCustomModel, setSettingsModalOpen])
  return openSettingsSection
}
