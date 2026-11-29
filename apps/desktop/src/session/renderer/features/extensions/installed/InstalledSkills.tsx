import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, Plus } from '@/lib/icons'
import { platform } from '@/platform'
import { Button as MarketButton } from '@renderer/lib/ui/button'
import { useLibraryHost } from '@renderer/features/library/library-host'
import { notify } from '@/lib/notices'
import { rpc } from '@renderer/lib/ipc'
import { useManagementAgents } from '@renderer/lib/stores/use-agents'
import type { LibrarySkill } from '@shared/skill-library'
import type { InstalledItem } from './installed-item'
import { useSkillLibrary } from './use-skill-library'

type Render = (items: readonly InstalledItem[], state: { loading?: boolean; error?: boolean }) => ReactNode

export const skillIcon = (size: number) =>
  <span className="gg-installed-connector-icon" style={{ width: size, height: size }}><BookOpen size={Math.round(size * .5)} /></span>

/** Agent names by id, for "linked from Claude Code's skills folder" and "read by Codex, Kimi". */
export function useAgentNames(): (ids: readonly string[]) => string {
  const { i18n } = useTranslation()
  const agents = useManagementAgents()
  // Until the agents are read, an id stands for its name.
  const byId = new Map<string, string>()
  if (agents.state === 'value') for (const agent of agents.value) byId.set(agent.id, agent.name)
  const separator = i18n.language.startsWith('zh') ? '、' : ', '
  return (ids) => ids.map((id) => byId.get(id) ?? id).join(separator)
}

/** Where a library skill comes from, said so the person knows whether it is the original folder or a copy. */
export function useSkillSource(): (skill: LibrarySkill) => string {
  const { t } = useTranslation('main')
  const names = useAgentNames()
  return ({ source }) => {
    switch (source.kind) {
      case 'harness': return source.shared
        ? t('installedManager.source.shared', { root: source.root, names: names(source.readers) })
        : t('installedManager.source.harness', { names: names(source.readers) })
      case 'folder': return t('installedManager.source.folder', { path: source.path })
      case 'imported': return t('installedManager.source.imported', {
        from: t(`installedManager.importedFrom.${source.from === 'chatgpt' ? 'chatgpt' : 'unknown'}`),
      })
    }
  }
}

/** The 技能 section on this device: every enabled skill goes into every agent's sessions (#1800). */
export function InstalledSkills({ render }: { render: Render }) {
  const { t } = useTranslation('main')
  const host = useLibraryHost()
  const library = useSkillLibrary()
  const sourceOf = useSkillSource()
  const reading = library.list
  if (reading.state !== 'value') return render([], { loading: reading.state === 'unknown', error: reading.state === 'error' })
  const items = reading.value.map((skill): InstalledItem => ({
    id: skill.id,
    name: skill.name,
    version: sourceOf(skill),
    icon: skillIcon,
    // Opening one shows its SKILL.md in the file manager; another device's folders are not on this one.
    open: host.remote ? undefined : () => { void rpc.app.showItemInFolder(`${skill.dir}/SKILL.md`) },
    enabled: skill.enabled,
    setEnabled: async (value) => {
      try { await library.setEnabled(skill.id, value) }
      catch { notify({ tier: 'error', title: t('installedManager.skillEditFailed') }) }
    },
    // A harness's own skill stays its own: it can be turned off here, not deleted.
    remove: skill.source.kind === 'harness' ? undefined : () => library.remove(skill.id),
  }))
  return render(items, {})
}

/** 「添加技能」: a folder on this computer, linked where it is (it must hold a SKILL.md with a name and a description). */
export function AddSkillButton() {
  const { t } = useTranslation('main')
  const host = useLibraryHost()
  const library = useSkillLibrary()
  const add = async () => {
    const path = await platform.selectDirectory()
    if (!path) return
    await library.addFolder(path).catch(() => notify({ tier: 'error', title: t('installedManager.addSkillFailed') }))
  }
  // The folder picker is this computer's: another device's library takes folders on that device.
  return (
    <MarketButton size="sm" disabled={!!host.remote || library.list.state !== 'value'} onClick={() => void add()}>
      <Plus className="size-4" aria-hidden />
      {t('installedManager.addSkill')}
    </MarketButton>
  )
}
