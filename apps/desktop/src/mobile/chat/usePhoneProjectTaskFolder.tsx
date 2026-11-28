import { useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { deviceAcceptsWork } from '@gugu/core/cloud/cloudComputer'
import { useDevicesStore } from '@/store/devicesContext'
import { useChatStore } from '@/store/chatContext'
import { folderKey, ProjectFolderCard } from '@renderer/features/projects/components/main-panel/project-folder-card'
import type { CreateMachine } from '../../components/session-watch/create-target'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { PhoneComposerSheet } from '../composer/PhoneComposerControls'
import { folderCardMachine, usePhoneChatDirectories } from './phoneTaskFolders'

/**
 * A chat's folder card in the phone's new-task form: the working directories of my agents there. The chosen folder is
 * where the task starts (its machine, and that path as the directory). No directory of mine there = null.
 */
export function usePhoneProjectTaskFolder(chatId: string | undefined) {
  const { t } = useTranslation('mobileCreateControls')
  const { devices, phones } = useDevicesStore()
  const { chats } = useChatStore('chats')
  const { label: machineLabel } = useMachineLabel()
  const folders = usePhoneChatDirectories(chatId)
  const [chosenKey, setChosenKey] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<RefObject<HTMLButtonElement | null> | null>(null)
  if (!chatId || folders.length === 0) return null
  const deviceOf = (deviceId: string) => devices.find((row) => row.device_id === deviceId) ?? phones?.find((row) => row.device_id === deviceId)
  const chosen = folders.find((folder) => folderKey(folder) === chosenKey) ?? null
  const device = chosen ? deviceOf(chosen.deviceId) : undefined
  const machine: CreateMachine | undefined = device && chosen
    ? { device, localProjectId: null, path: chosen.path, available: deviceAcceptsWork(device) }
    : undefined
  const open = !!anchor
  const overlay = open ? (
    <PhoneComposerSheet open anchor={anchor ?? undefined} title={t('project')} testId="phone-task-folder-card" onClose={() => setAnchor(null)}>
      <ProjectFolderCard
        coverId={chatId}
        name={chats.find((one) => one.id === chatId)?.name ?? ''}
        folders={folders}
        chosenKey={chosenKey}
        onChoose={(folder) => { setChosenKey(folderKey(folder)); setAnchor(null) }}
        machineOf={(deviceId) => {
          const row = deviceOf(deviceId)
          return row ? folderCardMachine(row, machineLabel) : { id: deviceId, label: deviceId, online: false, kind: 'computer' }
        }}
        floating
        touch
      />
    </PhoneComposerSheet>
  ) : null
  return { machine, control: { open, onFolder: setAnchor }, overlay }
}
