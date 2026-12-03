import { useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { Device } from '@gugu/core/shared/types/chat'
import { PaneBackButton } from '@/components/contacts/ContactDetail'
import { RemoteFolderPicker } from '@/components/RemoteFolderPicker'
import { Button } from '@/components/ui/Button'
import { DropdownMenu, MenuItem } from '@/components/ui/Menu'
import { Pane, PaneHeader } from '@/components/ui/Pane'
import { ChevronRight, Folder, FolderPlus, Monitor } from '@/lib/icons'
import { rendererLogger } from '@/lib/log'
import { navigateMobile } from '@/mobile/navigateMobile'
import { PhoneComposerSheet } from '@/mobile/composer/PhoneComposerControls'
import { useMachineLabel } from '@/components/session-watch/useMachineLabel'
import { visibleMachines, workspaceDevices } from '@/components/session-watch/machine-list'
import { shortHome } from '@/session/shared/path-name'
import { useDevicesStore } from '@/store/devicesContext'
import { newProjectPath, projectNameProblem } from './partnersModel'
import { Avatar } from '@/components/Avatar'
import { projectRpcOn } from './projectRpc'
import { Unknown } from '@/components/ui/Unknown'
import { RefreshFailed } from '@/components/ui/RefreshFailed'
import { useReplica } from '@/lib/replica'
import { LOCAL_SETTINGS_HOST_KEY, appSettingsModel } from '@/session/renderer/features/settings/app-settings-client'
import { readInterface, takeLegacyInterface, writeInterface } from '@/lib/viewStateTable'
import { isImeComposing } from '@/lib/ime'

type CreatedProject = { chatId: string | null; deviceId: string; localProjectId: string; name: string; createdAt: string }

const LAST_MACHINE_KEY = 'gugu.partners.newProjectMachine'
const log = rendererLogger('partners/new-project')

// 上次选的那台是本机的视图状态(lib/viewStateTable);以前存在 localStorage 里的搬一次。
takeLegacyInterface(LAST_MACHINE_KEY, LAST_MACHINE_KEY, (raw) => raw || undefined)

/** Choose a machine and use its default project directory or an existing folder. */
// Owner 10-26「新建项目我们不存在空文件夹的情况」. Resolve a folder on the selected machine before creating the project.
export function PhoneNewProjectPage({ active, onBack, onCreated }: {
  active: boolean
  onBack: () => void
  onCreated: (project: CreatedProject) => void
}) {
  const { t } = useTranslation('main')
  const { devices, refresh } = useDevicesStore()
  const { label: machineLabel, isHome } = useMachineLabel()
  const machines = useMemo(() => visibleMachines(workspaceDevices(devices), isHome), [devices, isHome])
  // 头像按这个 id 取色,建出来的项目也用它:建好前后是同一张封面。
  const [projectId] = useState(() => crypto.randomUUID())
  const [name, setName] = useState('')
  const [pickedMachineId, setPickedMachineId] = useState(() => readInterface<string>(LAST_MACHINE_KEY) ?? null)
  const [existingFolder, setExistingFolder] = useState<{ deviceId: string; path: string } | null>(null)
  const [picking, setPicking] = useState(false)
  const [folderMenu, setFolderMenu] = useState(false)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nameInput = useRef<HTMLInputElement>(null)

  const { device, folderPath, host } = selectProjectLocation(machines, pickedMachineId, existingFolder)
  // Settings are read from the project machine.
  const settings = useReplica(appSettingsModel, host ? ['localProject', host] : null)
  const shownDirectory = settings.state === 'value'
    ? { path: (settings.value.value as { defaultProjectsDirectory?: string }).defaultProjectsDirectory?.trim() || null } : null

  const trimmed = name.trim()
  const placeholder = t('partners.newProject.title')
  const folderValue = projectFolderValue(folderPath, shownDirectory, trimmed, placeholder, Boolean(device && settings.state !== 'error'), t)

  async function create() {
    if (!device || creating) return
    const problem = projectNameProblem(trimmed)
    if (problem === 'empty') { nameInput.current?.focus(); return }
    if (problem === 'invalid') { setError(t('partners.newProject.invalidName')); return }
    const path = folderPath ?? (shownDirectory?.path ? newProjectPath(shownDirectory.path, trimmed) : null)
    if (!path) { setError(t('partners.newProject.noDefaultDirectory')); return }
    setCreating(true)
    setError(null)
    try {
      const rpc = projectRpcOn(device)
      const inspection = await rpc.projects.inspectProjectPath({ type: 'local', path })
      let created: { id: string; name: string } = { id: projectId, name: trimmed }
      if (inspection.existingProject) {
        // 那个文件夹已经是一个项目:就是它(同电脑「新建项目」)。
        created = { id: inspection.existingProject.id, name: inspection.existingProject.name }
        if (inspection.existingProject.rootFolderDetached) {
          const attached = await rpc.projects.attachProjectFolder(created.id, path)
          if (!attached.success) throw new Error(attached.error.message)
        }
      } else if (inspection.pathConflict) {
        setError(t('partners.newProject.pathTaken', { name: inspection.pathConflict.name }))
        setCreating(false)
        return
      } else {
        const result = await rpc.projects.createProject({ type: 'local', id: projectId, path, name: trimmed, createDirectory: !folderPath, allowNonGit: true })
        if (!result.success) throw new Error('message' in result.error ? result.error.message : result.error.type)
      }
      const group = await rpc.projects.ensureProjectGroup(created.id)
      if (!group.success) throw new Error(group.error.message)
      writeInterface(LAST_MACHINE_KEY, device.device_id)
      void refresh()
      onCreated({ chatId: group.data.chatId, deviceId: device.device_id, localProjectId: created.id, name: created.name, createdAt: new Date().toISOString() })
    } catch (cause) {
      // 原因进日志;页面上只说没建成(#4891 同一条)。
      log.warn({ err: String(cause) }, 'create project failed')
      setError(t('partners.newProject.failed'))
      setCreating(false)
    }
  }

  function renderLocation() {
    const chooseNewFolder = () => { setFolderMenu(false); setExistingFolder(null); setError(null) }
    const chooseExistingFolder = () => navigateMobile(() => { setFolderMenu(false); setPicking(true) }, 'push')
    return <div className="gg-partners-navrows">
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger render={
          <Button variant="ghost" size="option" className="gg-partners-navrow" disabled={!machines.length} data-testid="phone-new-project-machine">
            <span className="gg-partners-navrow-icon"><Monitor size={20} /></span>
            <span className="gg-partners-navrow-label">{t('partners.newProject.machine')}</span>
            <span className="gg-partners-row-value">{device ? machineLabel(device) : t('partners.newProject.noMachine')}</span>
            {machines.length ? <ChevronRight size={16} aria-hidden className="gg-partners-navrow-chevron" /> : null}
          </Button>
        } />
        <DropdownMenu.Content className="min-w-[160px]">
          {machines.map((row) => (
            <MenuItem key={row.device_id} icon={<Monitor size={15} />} disabled={!row.is_online}
              onClick={() => { setPickedMachineId(row.device_id); setError(null) }}>
              {machineLabel(row)}
              {row.is_online ? null : <span className="gg-partners-menu-note">{t('partners.newProject.offline')}</span>}
            </MenuItem>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      <Button variant="ghost" size="option" className="gg-partners-navrow" disabled={!device} data-testid="phone-new-project-folder-row"
        aria-haspopup="dialog" aria-expanded={folderMenu && !!device} onClick={() => setFolderMenu(true)}>
        <span className="gg-partners-navrow-icon">{folderPath ? <Folder size={20} /> : <FolderPlus size={20} />}</span>
        <span className="gg-partners-navrow-label">{t('partners.newProject.folder')}</span>
        <span className="gg-partners-row-value" title={folderPath ?? undefined}>{folderValue}</span>
        {device ? <ChevronRight size={16} aria-hidden className="gg-partners-navrow-chevron" /> : null}
      </Button>
      <PhoneComposerSheet open={folderMenu && !!device} onClose={() => setFolderMenu(false)}
        title={t('partners.newProject.folder')} testId="phone-new-project-folder-sheet">
        <Button variant="ghost" size="option" className="gg-phone-composer-choice" onClick={chooseNewFolder}><FolderPlus aria-hidden />{t('partners.newProject.newFolder')}</Button>
        <Button variant="ghost" size="option" className="gg-phone-composer-choice" onClick={chooseExistingFolder}><Folder aria-hidden />{t('partners.newProject.existingFolder')}</Button>
      </PhoneComposerSheet>
    </div>
  }

  if (picking && device) {
    const closePicker = () => navigateMobile(() => setPicking(false), 'pop')
    const selectFolder = (path: string) => navigateMobile(() => {
      setExistingFolder({ deviceId: device.device_id, path })
      setPicking(false)
    }, 'pop')
    return <Pane paneRole="detail" mobile className="gg-partners" data-testid="phone-new-project-folder">
      <PaneHeader mobile leading={<PaneBackButton label={t('shell.back')} onBack={closePicker} />} title={t('partners.newProject.pickFolder')} />
      <div className="gg-partners-picker">
        {/* The picker owns its home starting point; an unread project setting supplies no starting path. */}
        <RemoteFolderPicker deviceId={device.device_id} initialPath={shownDirectory?.path ?? undefined} onSelect={selectFolder} onCancel={closePicker} />
      </div>
    </Pane>
  }

  return <Pane paneRole="detail" mobile className="gg-partners" data-testid="phone-new-project">
    <PaneHeader
      mobile
      leading={<PaneBackButton label={t('shell.back')} onBack={onBack} />}
      title={t('partners.newProject.title')}
      actions={
        <Button variant="primary" size="sm" disabled={!device || !trimmed || creating} onClick={() => void create()} data-testid="phone-new-project-create">
          {t('partners.newProject.create')}
        </Button>
      }
    />
    <div className="gg-partners-scroll">
      <div className="gg-partners-new-hero">
        <Avatar variant="group" name={trimmed} seed={projectId} size={64} />
        <input
          ref={nameInput}
          className="gg-partners-name-input"
          aria-label={t('partners.newProject.name')}
          placeholder={placeholder}
          value={name}
          autoFocus={active}
          onChange={(event) => { setName(event.target.value); setError(null) }}
          onKeyDown={(event) => { if (event.key === 'Enter' && !isImeComposing(event)) void create() }}
        />
      </div>
      {renderLocation()}
      {host && !folderPath ? <RefreshFailed reading={settings} /> : null}
      {error ? <p className="gg-partners-error" role="alert">{error}</p> : null}
    </div>
  </Pane>
}

type ProjectDirectory = { path: string | null } | null

function selectProjectLocation(machines: readonly Device[], pickedMachineId: string | null, existingFolder: { deviceId: string; path: string } | null) {
  const device = machines.find((row) => row.device_id === pickedMachineId && row.is_online)
    ?? machines.find((row) => row.is_online)
    ?? null
  const folderPath = existingFolder && existingFolder.deviceId === device?.device_id ? existingFolder.path : null
  const host = device ? (device.is_current_device ? LOCAL_SETTINGS_HOST_KEY : device.device_id) : null
  return { device, folderPath, host }
}


function projectFolderValue(folderPath: string | null, shownDirectory: ProjectDirectory, trimmed: string, placeholder: string, showLoading: boolean, t: TFunction<'main'>): ReactNode {
  return folderPath
    ? shortHome(folderPath)
    : shownDirectory?.path
      ? shortHome(newProjectPath(shownDirectory.path, trimmed || placeholder))
      : shownDirectory
        ? t('partners.newProject.noDefaultDirectory')
        : showLoading ? <Unknown className="w-32" /> : ''
}
