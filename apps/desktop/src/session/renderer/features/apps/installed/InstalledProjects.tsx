import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Folder, Plug } from '@/lib/icons'
import { Chip } from '@/components/ui/Chip'
import { MachineList } from '@/components/ui/MachineList'
import { useReplica } from '@/lib/replica'
import { keepLibraryHost, useLibraryHost } from '@renderer/features/library/library-host'
import { InstalledItems, type InventoryView } from './InstalledItems'
import type { InstalledItem } from './installed-item'
import { SkillFileView, skillIcon, useAgentNames } from './InstalledSkills'
import { libraryProjects, projectMcp, projectSkills } from './use-skill-library'

type ProjectSection = 'skills' | 'connectors'

/**
 * #1800 The 「项目」 group under 「设备」: the projects on the selected machine. Shown whenever there are projects, whatever the
 * list beside it holds; picking one shows that project's own files, read only.
 */
export function ProjectNav({ selected, onSelect }: { selected: string | null; onSelect: (id: string) => void }) {
  const { t } = useTranslation('main')
  const host = keepLibraryHost(useLibraryHost())
  const projects = useReplica(libraryProjects, [host.key], { read: host.remote?.online !== false })
  if (projects.state !== 'value' || projects.value.length === 0) return null
  return (
    <MachineList label={t('installedManager.projects')} icon={Folder} selected={selected ?? ''} onSelect={onSelect}
      machines={projects.value.map((project) => ({ id: project.id, label: project.name, isLocal: true, isOnline: true }))}
      onlineLabel={t('installedManager.online')} offlineLabel={t('installedManager.offlineStatus')} />
  )
}

const mcpIcon = (size: number) =>
  <span className="gg-installed-connector-icon" style={{ width: size, height: size }}><Plug size={Math.round(size * .55)} /></span>

/** A project's own skills or MCP servers: each agent loads them itself in that project; never toggled, never shared. */
export function ProjectReadOnly({ section, projectId, deviceLabel, layout, setLayout }: {
  section: ProjectSection
  projectId: string
  deviceLabel: string
  layout: InventoryView
  setLayout: (next: InventoryView) => void
}) {
  const { t } = useTranslation('main')
  const host = keepLibraryHost(useLibraryHost())
  const names = useAgentNames()
  const [query, setQuery] = useState('')
  const [opened, setOpened] = useState<{ dir: string; name: string; meta: string } | null>(null)
  const reachable = host.remote?.online !== false
  const projects = useReplica(libraryProjects, [host.key], { read: reachable })
  const skills = useReplica(projectSkills, section === 'skills' ? [host.key, projectId] : null, { read: reachable })
  const servers = useReplica(projectMcp, section === 'connectors' ? [host.key, projectId] : null, { read: reachable })
  const reading = section === 'skills' ? skills : servers
  // Until the projects are read, the id stands for the name.
  const project = projects.state === 'value' ? projects.value.find((one) => one.id === projectId)?.name ?? projectId : projectId
  const phrase = t(`installedManager.names.${section}`)
  // Rows only from a value; until then the list draws its loading or failure line (`loading` / `error` below), not rows.
  const items: InstalledItem[] = []
  const groupOf = (folder: { kind: 'root' | 'attached'; path: string }) =>
    t(folder.kind === 'root' ? 'installedManager.projectRootFolder' : 'installedManager.projectAttachedFolder', { path: folder.path })
  if (section === 'skills' && skills.state === 'value') for (const { folder, items: found } of skills.value) for (const skill of found) items.push({
    id: skill.dir, name: skill.name, icon: skillIcon, group: groupOf(folder),
    version: t('installedManager.projectReaders', { names: names(skill.readers), root: skill.root }),
    open: () => setOpened({ dir: skill.dir, name: skill.name,
      meta: t('installedManager.skillFrom.project', { project, names: names(skill.readers), root: skill.root }) }),
  })
  if (section === 'connectors' && servers.state === 'value') for (const { folder, items: found } of servers.value) for (const { server, readers } of found) items.push({
    id: `${folder.path}:${readers.join(',')}:${server.name}`, name: server.name, icon: mcpIcon, group: groupOf(folder),
    version: t('installedManager.projectMcpReaders', {
      names: names(readers), target: server.url ?? [server.command, ...(server.args ?? [])].filter(Boolean).join(' '),
    }),
  })
  if (opened) return <SkillFileView dir={opened.dir} projectId={projectId} name={opened.name} meta={opened.meta} onBack={() => setOpened(null)} />
  return (
    <div className="gg-installed-project">
      <p className="gg-installed-project-note">
        <Chip appearance="filled">{t('installedManager.readOnly')}</Chip>
        {t('installedManager.projectNote', { project, section: phrase, device: deviceLabel })}
      </p>
      <InstalledItems items={items} section={section} layout={layout} setLayout={setLayout} query={query} setQuery={setQuery}
        loading={reading.state === 'unknown'} error={reading.state === 'error'} readOnly
        searchLabel={t('installedManager.searchProject', { project, section: phrase })} />
    </div>
  )
}
