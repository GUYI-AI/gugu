import { useCallback, useMemo } from 'react'
import { otherBuildAgent } from '@gugu/core/shared/deviceMachines'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { useDevicesStore } from '../store/devicesContext'

// #1925 两个版本(正式版 / Beta)装在同一台电脑、登同一个号:各自只列自己的 agent(和别的电脑上的),
// ❌ 列另一个版本的 —— 那是另一个 App 的任务,连接、归档都要那个版本来做。云端身份与它所在的群不动(群里照样是成员)。

/** Whether an agent belongs to the other build on this computer (core `otherBuildAgent`). */
export function useOtherBuildAgent(): (agent: { device_id?: string | null } | null | undefined) => boolean {
  const { devices } = useDevicesStore()
  return useCallback((agent) => otherBuildAgent(agent, devices), [devices])
}

/** Contacts as this build lists them: people, and agents other than the other build's. */
export function useThisBuildContacts(contacts: ContactUser[]): ContactUser[] {
  const otherBuild = useOtherBuildAgent()
  return useMemo(() => contacts.filter((contact) => contact.type !== 'agent' || !otherBuild(contact)), [contacts, otherBuild])
}
