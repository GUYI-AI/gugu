import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { ChevronLeft, Plug } from '@/lib/icons'
import { useReplica, useReplicas } from '@/lib/replica'
import { keepLibraryHost, useLibraryHost } from '@renderer/features/library/library-host'
import { SkillFileView, skillIcon, useAgentNames } from './InstalledSkills'
import { basenameFromAnyPath } from '@shared/path-name'
import type { InstalledGroupLabel, InstalledItemsState } from './InstalledItems'
import { connectorTarget, type InstalledItem } from './installed-item'
import { libraryProjects, projectMcp, projectSkills } from './use-skill-library'

type Render = (items: readonly InstalledItem[], state?: InstalledItemsState) => ReactNode

/** Each folder is read by its own device. Its files can be inspected alongside managed installs. */
type Props = {
  section: 'skills' | 'connectors'; children: (withFolders: Render) => ReactNode; render: Render
}

export function FolderInstallations(props: Props) {
  const host = keepLibraryHost(useLibraryHost())
  const projects = useReplica(libraryProjects, [host.key])
  if (projects.state !== 'value') {
    return props.children((items, state) => props.render(items, { ...state,
      loading: state?.loading || projects.state === 'unknown', error: state?.error || projects.state === 'error',
    }))
  }
  return <DeviceFolderRows {...props} owners={projects.value} hostKey={host.key} />
}

function DeviceFolderRows({ owners, hostKey, section, children, render }: Props & {
  owners: readonly { id: string; name: string }[]; hostKey: string
}) {
  const { t } = useTranslation('main')
  const names = useAgentNames()
  const [detail, setDetail] = useState<ReactNode>(null)
  const keys = owners.map(({ id }): [string, string] => [hostKey, id])
  const skills = useReplicas(projectSkills, section === 'skills' ? keys : [])
  const connectors = useReplicas(projectMcp, section === 'connectors' ? keys : [])
  if (detail) return detail

  const folderItems = new Map<string, InstalledItem>()
  // A folder's rows sit under its name (「Folder First」): a long path cut short would hide that very name. The path is
  // its hover text, and the group's key, so two folders of one name stay apart.
  const labels = new Map<string, InstalledGroupLabel>()
  const label = (path: string) => labels.set(path, { text: t('installedManager.folderGroup', { name: basenameFromAnyPath(path) || path }), title: path })
  for (const [index, reading] of skills.entries()) {
    if (reading.state !== 'value') continue
    const owner = owners[index]!
    for (const { folder, items } of reading.value) for (const skill of items) {
      if (folderItems.has(skill.dir)) continue
      label(folder.path)
      const meta = t('installedManager.skillFrom.project', { project: owner.name, names: names(skill.readers), root: skill.root })
      folderItems.set(skill.dir, { id: skill.dir, name: skill.name, group: folder.path, icon: skillIcon,
        version: t('installedManager.projectReaders', { names: names(skill.readers), root: skill.root }),
        open: () => setDetail(<SkillFileView dir={skill.dir} name={skill.name} meta={meta} projectId={owner.id} onBack={() => setDetail(null)} />),
      })
    }
  }
  for (const reading of connectors) {
    if (reading.state !== 'value') continue
    for (const { folder, items } of reading.value) for (const { server, readers } of items) {
      const id = JSON.stringify([folder.path, readers, server.name])
      label(folder.path)
      const version = t('installedManager.folderReaders', { names: names(readers) })
      folderItems.set(id, { id, name: server.name, group: folder.path, version,
        icon: size => <span className="gg-installed-connector-icon" style={{ width: size, height: size }}><Plug size={Math.round(size * .55)} /></span>,
        // Read only, like a folder skill: where it is, who reads it and what it runs. ❌ "Added by you": the folder's own
        // config file brought it, and its settings beyond the target (env values) stay in that file.
        open: () => setDetail(<div className="gg-installed-connector-detail" data-testid="folder-connector-detail">
          <Button variant="ghost" size="sm" onClick={() => setDetail(null)}><ChevronLeft size={16} />{t('installedManager.sectionsBack')}</Button>
          <h3>{server.name}</h3><p>{folder.path}</p><p>{version}</p><code>{connectorTarget(server)}</code>
        </div>),
      })
    }
  }
  const readings = [...skills, ...connectors]
  return children((managed, state) => render([...managed, ...folderItems.values()], {
    ...state,
    groupLabels: labels,
    loading: state?.loading || readings.some(reading => reading.state === 'unknown'),
    error: state?.error || readings.some(reading => reading.state === 'error'),
  }))
}
