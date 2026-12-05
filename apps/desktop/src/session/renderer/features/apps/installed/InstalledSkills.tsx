import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, Plus } from '@/lib/icons'
import { platform } from '@/platform'
import { Button as MarketButton } from '@renderer/lib/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@renderer/lib/ui/toggle-group'
import { keepLibraryHost, useLibraryHost } from '@renderer/features/library/library-host'
import { onAccountChange, replicaAccount, retryOf, useReplica } from '@/lib/replica'
import { rendererLogger } from '@/lib/log'
import { useConfirm } from '@renderer/lib/modal/modal-surface'
import { notify } from '@/lib/notices'
import { MessageFilePreviewPanel } from '@/components/chat/MessageFilePreviewPanel'
import { useManagementAgents } from '@renderer/lib/stores/use-agents'
import { SHARED_SKILLS_GROUP, type LibrarySkill } from '@shared/skill-library'
import type { InstalledItem } from './installed-item'
import type { InstalledGroupHead } from './InstalledItems'
import { libraryAppSkills, skillFile, useSkillLibrary } from './use-skill-library'
import { pickShare, rememberShareAllConfirmed, useShareAllConfirmed } from './share-all-confirm'

type Render = (items: readonly InstalledItem[], state: { loading?: boolean; error?: boolean; groupHeads?: ReadonlyMap<string, InstalledGroupHead> }) => ReactNode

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
/** Data import sources that have a name in the library (`installedManager.importedFrom`). */
const IMPORTED_FROM = ['chatgpt', 'grok-bot', 'workbuddy'] as const

function useSkillSource(): (skill: LibrarySkill) => string {
  const { t } = useTranslation('main')
  const names = useAgentNames()
  return ({ source }) => {
    switch (source.kind) {
      case 'harness': return source.shared
        ? t('installedManager.source.shared', { root: source.root, names: names(source.readers) })
        : t('installedManager.source.harness', { names: names(source.readers) })
      case 'folder': return t('installedManager.source.folder', { path: source.path })
      case 'imported': return t('installedManager.source.imported', {
        from: t(`installedManager.importedFrom.${IMPORTED_FROM.find((one) => one === source.from) ?? 'unknown'}`),
      })
    }
  }
}

/**
 * One listed skill opened in place (owner msg:d64582b7): its SKILL.md, read only, in the panel a chat attachment opens in.
 * Its header is the only frame: back, the skill's name, and who it belongs to (`meta`) — ❌ a box around it (msg:7a8551fa).
 */
export function SkillFileView({ dir, projectId, name, meta, onBack }: {
  dir: string; projectId?: string; name: string; meta: ReactNode; onBack: () => void
}) {
  const { t } = useTranslation('main')
  const host = keepLibraryHost(useLibraryHost())
  const reading = useReplica(skillFile, [host.key, dir, projectId ?? ''], { read: host.remote?.online !== false })
  return (
    <div className="gg-installed-skill-file" data-testid="skill-file-view">
      {reading.state === 'value' ? (
        <MessageFilePreviewPanel fill kind="markdown" content={reading.value} loading={false}
          file={{ fileName: name, mimeType: 'text/markdown', sizeBytes: new TextEncoder().encode(reading.value).length }}
          connection={meta} onBack={onBack} onClose={onBack} />
      ) : (
        // Not read yet, or unreadable: the panel says which; size 0 is the panel's own "no size yet" (no size line while loading or failed).
        <MessageFilePreviewPanel fill kind="markdown" content={null} loading={reading.state === 'unknown'}
          file={{ fileName: name, mimeType: 'text/markdown', sizeBytes: 0 }}
          error={reading.state === 'error' ? t('installedManager.skillReadFailed') : undefined}
          onReadAgain={reading.state === 'error' ? retryOf(reading) : undefined}
          connection={meta} onBack={onBack} onClose={onBack} />
      )}
    </div>
  )
}

type Opened = { dir: string; name: string; meta: ReactNode }

/**
 * The 技能 section on this device (#1800, owner msg:2eed1d6f): the skills added in Gugu, which every agent here gets; the
 * skills Apps bring; and Imported — each harness's own skills and Data import copies, folded by source, one switch per
 * source (every agent, or only its own). Opening any row shows its SKILL.md in place.
 */
export function InstalledSkills({ render, onOpenApp }: { render: Render; onOpenApp: (appId: string) => void }) {
  const { t } = useTranslation('main')
  const host = useLibraryHost()
  const library = useSkillLibrary()
  const sourceOf = useSkillSource()
  const names = useAgentNames()
  const apps = useReplica(libraryAppSkills, [keepLibraryHost(host).key], { read: host.remote?.online !== false })
  const [opened, setOpened] = useState<Opened | null>(null)
  const confirm = useConfirm()
  const userId = useSyncExternalStore(onAccountChange, () => replicaAccount().id)
  const confirmedReading = useShareAllConfirmed(userId)
  if (opened) return <SkillFileView dir={opened.dir} name={opened.name} meta={opened.meta} onBack={() => setOpened(null)} />
  const reading = library.list
  if (reading.state !== 'value' || apps.state === 'unknown') {
    return render([], { loading: reading.state === 'unknown' || apps.state === 'unknown', error: reading.state === 'error' })
  }
  const open = (skill: { dir: string; name: string }, meta: ReactNode) => () => setOpened({ dir: skill.dir, name: skill.name, meta })
  const added = reading.value.filter((skill) => skill.group === undefined)
  const imported = reading.value.filter((skill) => skill.group !== undefined)
  // Main list: the skills added in Gugu, each with its own switch.
  const items: InstalledItem[] = added.map((skill) => ({
    id: skill.id,
    name: skill.name,
    version: sourceOf(skill),
    icon: skillIcon,
    open: open(skill, t('installedManager.skillFrom.library')),
    enabled: skill.enabled,
    setEnabled: async (value) => {
      try { await library.setEnabled(skill.id, value) }
      catch { notify({ tier: 'error', title: t('installedManager.skillEditFailed') }) }
    },
    remove: () => library.remove(skill.id),
  }))
  // An App's skills come and go with the App: listed under their own heading, no switch here; its page is one click away.
  // Before the App skills are read there are none to show; a failed read is said as that group's only row.
  const appGroup = t('installedManager.appSkills')
  const hasApps = apps.state === 'value' && apps.value.length > 0
  if (items.length > 0 && (hasApps || imported.length > 0)) for (const item of items) item.group = t('installedManager.librarySkills')
  if (apps.state === 'value') for (const skill of apps.value) items.push({
    id: `app:${skill.extensionId}:${skill.name}`, name: skill.name, icon: skillIcon, group: appGroup,
    // The group heading says how these are managed; a row says only which App it came with.
    version: skill.app,
    open: open(skill, <span className="gg-installed-skill-meta">
      {t('installedManager.skillFrom.app', { app: skill.app })}
      <MarketButton size="xs" variant="link" onClick={() => onOpenApp(skill.extensionId)}>{t('installedManager.manageInApp', { app: skill.app })}</MarketButton>
    </span>),
  })
  if (apps.state === 'error') items.push({ id: 'app:error', name: t('installedManager.appSkillsFailed'), icon: skillIcon, group: appGroup })
  // Imported, one folded heading per source with its switch. A group's own agents: the harness it is, or the harnesses
  // that read the shared folder themselves.
  const groupHeads = new Map<string, InstalledGroupHead>()
  const ownOf = new Map<string, string>()
  for (const skill of imported) {
    const group = `imported:${skill.group!}`
    if (!groupHeads.has(group)) {
      const rows = imported.filter((one) => one.group === skill.group)
      const shared = skill.group === SHARED_SKILLS_GROUP && skill.source.kind === 'harness'
      const title = shared ? t('installedManager.importedShared', { root: skill.source.kind === 'harness' ? skill.source.root : '' })
        : skill.source.kind === 'imported' && skill.group !== 'codex' ? t(`installedManager.importedFrom.${skill.group!}`, { defaultValue: skill.group! })
        : names([skill.group!])
      const own = shared ? names([...new Set(rows.flatMap((one) => one.source.kind === 'harness' ? one.source.readers : []))]) : title
      ownOf.set(group, own)
      groupHeads.set(group, {
        title,
        lead: groupHeads.size === 0 ? t('installedManager.importedSkills') : undefined,
        aside: <ToggleGroup className="mk-scope" size="sm" aria-label={title} value={[skill.enabled ? 'all' : 'own']}
          onValueChange={([value]) => pickShare(value, {
            shared: skill.enabled,
            confirmed: confirmedReading.state === 'value' && confirmedReading.value,
            ask: (go) => confirm({
              title: t('installedManager.shareAllConfirmTitle', { source: title }),
              description: t('installedManager.shareAllConfirmBody', { source: title, own, count: rows.length }),
              confirmLabel: t('installedManager.shareAllConfirm'), variant: 'default', onSuccess: go,
            }),
            remember: () => (userId ? rememberShareAllConfirmed(userId) : Promise.resolve()).then(() => undefined, (error: unknown) => {
              rendererLogger('installed/skills').error({ error: String(error) }, 'remember share-all confirmation failed')
            }),
            share: (all) => void library.setShared(skill.group!, all).catch(() => notify({ tier: 'error', title: t('installedManager.shareSaveFailed') })),
          })}>
          <ToggleGroupItem value="own">{t('installedManager.shareOwn', { names: own })}</ToggleGroupItem>
          <ToggleGroupItem value="all">{t('installedManager.shareAll')}</ToggleGroupItem>
        </ToggleGroup>,
      })
    }
    const head = groupHeads.get(group)!
    items.push({
      id: skill.id, name: skill.name, icon: skillIcon, group,
      // The heading names the source; a row says what the skill is for (a copy says it is one).
      version: skill.source.kind === 'imported' ? sourceOf(skill) : skill.description,
      open: open(skill, t('installedManager.skillFrom.imported', { source: head.title,
        audience: skill.enabled ? t('installedManager.skillAudienceAll') : t('installedManager.skillAudienceOwn', { names: ownOf.get(group) }) })),
      // A copy Gugu made can go; a harness's own folder stays its own.
      remove: skill.source.kind === 'imported' ? () => library.remove(skill.id) : undefined,
    })
  }
  return render(items, { groupHeads })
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
