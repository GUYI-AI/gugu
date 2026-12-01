import { useMemo, useState, useSyncExternalStore, type RefObject } from 'react'
import { reaction } from 'mobx'
import { useTranslation } from 'react-i18next'
import { useDevicesStore } from '@/store/devicesContext'
import { accountProjectsStore } from '@/session/renderer/features/projects/stores/account-projects-store'
import { takeGroupCreationFolder } from '@renderer/features/sessions/group-agent-folder'
import { ProjectFolderCard, type FolderCardHeader } from '@renderer/features/projects/components/main-panel/project-folder-card'
import type { ProjectFoldersState } from '@renderer/features/projects/components/main-panel/project-folders'
import type { CreateMachine } from '../../components/session-watch/create-target'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { PhoneComposerSheet } from '../composer/PhoneComposerControls'
import { projectRpcOn } from '../partners/projectRpc'
import { sessionFoldersOfChat, type ChatSessionFolders } from './phoneSessionFolders'
import { usePhoneFolderAttach } from './usePhoneFolderAttach'

const subscribeAccountStatus = (listener: () => void) => reaction(() => accountProjectsStore.status, listener)

/** The project group's selected folder determines the existing creation form's execution target. */
export function usePhoneProjectSessionFolder(chatId: string | undefined, options: {
  header?: FolderCardHeader & { name: string }
  onChosen?: (folder: import('@renderer/features/projects/components/main-panel/project-folders').ShownFolder) => void
  onAddMachine?: () => void
} = {}) {
  const { t } = useTranslation('mobileCreateControls')
  const { devices, refresh, loading: devicesLoading, error: devicesError } = useDevicesStore()
  const accountStatus = useSyncExternalStore(subscribeAccountStatus, () => accountProjectsStore.status)
  const ready = accountStatus === 'ready' && !devicesLoading
  const loadError = accountStatus === 'error' || !!devicesError
  const { label: machineLabel, isHome } = useMachineLabel()
  const accountList = useSyncExternalStore(accountProjectsStore.subscribe, () => accountProjectsStore.projects)
  const headerName = options.header?.name
  const accountProject = useMemo(
    () => (chatId ? sessionFoldersOfChat(accountList.find((one) => one.chatId === chatId), devices, { label: machineLabel, isHome }) ?? (headerName ? { chatId, rowId: chatId, name: headerName, memberIds: [], folders: [], homeOf: () => undefined } satisfies ChatSessionFolders : null) : null),
    [chatId, accountList, devices, machineLabel, isHome, headerName],
  )
  const attach = usePhoneFolderAttach(accountProject, devices, refresh)
  const project = useMemo(() => accountProject ? {
    ...accountProject,
    memberIds: [...new Set([...accountProject.memberIds, ...attach.added.map((item) => item.folder.projectId)])],
    folders: [...new Map([...accountProject.folders, ...attach.added.map((item) => item.folder)].map((folder) => [folder.workspaceId, folder])).values()],
    homeOf: (id: string) => attach.added.find((item) => item.folder.projectId === id)?.home ?? accountProject.homeOf(id),
  } : null, [accountProject, attach.added])
  const [chosenId, setChosenId] = useState<string | null>(() => !options.header && chatId ? takeGroupCreationFolder(chatId)?.workspaceId ?? null : null)
  const [anchor, setAnchor] = useState<RefObject<HTMLButtonElement | null> | null>(null)
  const chosen = project?.folders.find(folder => folder.workspaceId === chosenId) ?? null
  const home = chosen ? project?.homeOf(chosen.projectId) : undefined
  const device = devices.find(row => row.device_id === home?.deviceId)
  const machine: CreateMachine | undefined = device && home && chosen
    ? { device, localProjectId: home.localProjectId, path: chosen.path, available: home.machine.online }
    : undefined

  const folderState: ProjectFoldersState | null = project ? {
    folders: ready ? project.folders : null,
    loadError,
    unanswered: [],
    chosen,
    fresh: attach.fresh,
    choose: (workspaceId) => {
      const folder = project.folders.find((candidate) => candidate.workspaceId === workspaceId)
      if (folder) { setChosenId(folder.workspaceId); setAnchor(null); options.onChosen?.(folder) }
    },
    reload: () => { void accountProjectsStore.refresh(); void refresh() },
    // 挂文件夹由同一张卡的机器菜单进入 RemoteFolderPicker。
    attach: async (id, path) => {
      const device = devices.find((row) => row.device_id === project.homeOf(id)?.deviceId)
      if (!device) return { ok: false, error: { type: 'rpc-failed', message: 'project machine not found' } }
      const result = await projectRpcOn(device).projects.attachProjectFolder(id, path)
      if (!result.success) return { ok: false, error: result.error }
      await refresh()
      return { ok: true, folder: result.data }
    },
    detach: async (folder) => {
      const device = devices.find((row) => row.device_id === project.homeOf(folder.projectId)?.deviceId)
      if (!device) throw new Error('project machine not found')
      const result = await projectRpcOn(device).projects.detachProjectFolder(folder.projectId, folder.workspaceId)
      if (!result.success) throw new Error(result.error.message)
      attach.remove(folder.workspaceId)
      await refresh()
      return true
    },
  } : null

  const renderCard = (floating: boolean) => project && folderState ? <ProjectFolderCard
    projectId={project.rowId} projectName={project.name} folders={folderState}
    header={floating ? undefined : options.header} memberIds={project.memberIds}
    machines={[...new Set(project.memberIds.map((id) => project.homeOf(id)?.deviceId ?? null))]}
    machineOf={(deviceId) => project.memberIds.map((id) => project.homeOf(id)).find((home) => home?.deviceId === deviceId)?.machine ?? { label: '', online: false, kind: 'computer' }}
    attachMachines={ready ? attach.attachMachines : []} onAttach={attach.onAttach} onAddMachine={options.onAddMachine}
    onDropFolder={() => undefined} floating={floating} touch
  /> : null
  const folderPickerOpen = !!anchor && !!project && !!folderState
  const overlay = <>{attach.picker}{folderPickerOpen ? (
    <PhoneComposerSheet open anchor={anchor ?? undefined} title={t('project')} testId="phone-task-folder-card"
      onClose={() => setAnchor(null)}>{renderCard(true)}</PhoneComposerSheet>
  ) : null}</>

  return project ? {
    machine,
    inlineCard: <>{attach.picker}{renderCard(false)}</>,
    control: { open: folderPickerOpen, onFolder: setAnchor },
    overlay,
  } : null
}
