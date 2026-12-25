import { replica, useReplica } from '@/lib/replica'
import { keepLibraryHost, libraryHostOf, useLibraryHost } from '@renderer/features/library/library-host'
import type { LibraryMcpProjectServer } from '@shared/mcp-library'
import type { AppSkill, LibrarySkill, ProjectFolderReading, ProjectSkill } from '@shared/skill-library'

/** #1800 The skill library of a library host (@@@client-state-model). No push: `refresh` reads it again. */
export const librarySkills = replica({
  name: 'librarySkills',
  scope: 'device',
  read: (_owner: string, hostKey: string): Promise<LibrarySkill[]> => libraryHostOf(hostKey).skillLibrary.list(),
})

/** The skills that machine's enabled Apps bring (#1800: shown beside the library, managed on each App's page). */
export const libraryAppSkills = replica({
  name: 'libraryAppSkills',
  scope: 'device',
  read: (_owner: string, hostKey: string): Promise<AppSkill[]> => libraryHostOf(hostKey).skillLibrary.appSkills(),
})

/** The folder owners registered on the selected device, used to discover its existing installations. */
export const libraryProjects = replica({
  name: 'libraryProjects',
  scope: 'device',
  read: (_owner: string, hostKey: string): Promise<{ id: string; name: string }[]> => libraryHostOf(hostKey).skillLibrary.projects(),
})

export const projectSkills = replica({
  name: 'projectSkills',
  scope: 'device',
  read: (_owner: string, hostKey: string, projectId: string): Promise<ProjectFolderReading<ProjectSkill>[]> => libraryHostOf(hostKey).skillLibrary.projectSkills(projectId),
})

/** One listed skill's SKILL.md (`projectId` '' = a library or App skill), read only: the Skills page shows it in place. */
export const skillFile = replica({
  name: 'skillFile',
  scope: 'device',
  read: (_owner: string, hostKey: string, dir: string, projectId: string): Promise<string> =>
    libraryHostOf(hostKey).skillLibrary.readSkill(dir, projectId || undefined),
})

export const projectMcp = replica({
  name: 'projectMcp',
  scope: 'device',
  read: (_owner: string, hostKey: string, projectId: string): Promise<ProjectFolderReading<LibraryMcpProjectServer>[]> => libraryHostOf(hostKey).skillLibrary.projectMcp(projectId),
})

export function useSkillLibrary() {
  const host = keepLibraryHost(useLibraryHost())
  const reachable = host.remote?.online !== false
  const list = useReplica(librarySkills, [host.key], { read: reachable })
  const refresh = () => void librarySkills.refresh(host.key)
  return {
    list,
    setEnabled: async (id: string, enabled: boolean) => { try { await host.skillLibrary.setEnabled(id, enabled) } finally { refresh() } },
    /** An Imported source's switch: every agent, or only its own. */
    setShared: async (group: string, shared: boolean) => { try { await host.skillLibrary.setShared(group, shared) } finally { refresh() } },
    addFolder: async (path: string) => { try { return await host.skillLibrary.addFolder(path) } finally { refresh() } },
    remove: async (id: string) => { try { await host.skillLibrary.remove(id) } finally { refresh() } },
  }
}
