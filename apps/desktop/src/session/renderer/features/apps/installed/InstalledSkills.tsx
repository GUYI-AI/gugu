import { useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, ChevronLeft, Ellipsis, FileText, Plus } from '@/lib/icons'
import { platform } from '@/platform'
import { Button as MarketButton } from '@renderer/lib/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@renderer/lib/ui/dropdown-menu'
import { keepLibraryHost, useLibraryHost } from '@renderer/features/library/library-host'
import { onAccountChange, replicaAccount, retryOf, useReplica } from '@/lib/replica'
import { rendererLogger } from '@/lib/log'
import { useConfirm } from '@renderer/lib/modal/modal-surface'
import { notify } from '@/lib/notices'
import { Markdown } from '@/components/markdown/Markdown'
import { useFileZoom } from '@/components/preview/file-content-zoom'
import { useOpenWebLink } from '@/hooks/useOpenWebLink'
import { usePinchZoom } from '@/hooks/usePinchZoom'
import { pinchZoom, DOCUMENT_MIN_ZOOM, DOCUMENT_MAX_ZOOM } from '@/session/shared/preview/pinch-zoom'
import { MarketShellSlot } from '@renderer/features/apps/panel/market-rail'
import { hasMarket, openAppsLocation } from '@renderer/features/apps/apps-location'
import { SkillFace } from '@renderer/features/apps/skill-market/SkillMarket'
import { useManagementAgents } from '@renderer/lib/stores/use-agents'
import { SHARED_SKILLS_GROUP, SKILL_FRONTMATTER, type LibrarySkill } from '@shared/skill-library'
import type { InstalledItem } from './installed-item'
import type { InstalledGroupHead } from './InstalledItems'
import { libraryAppSkills, skillFile, useSkillLibrary } from './use-skill-library'
import { pickShare, rememberShareAllConfirmed, useShareAllConfirmed } from './share-all-confirm'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { usePromptLibraryActions, type PromptLibraryActions } from '@renderer/features/library/prompts/use-prompt-library-actions'

type Render = (items: readonly InstalledItem[], state: { loading?: boolean; error?: boolean; groupHeads?: ReadonlyMap<string, InstalledGroupHead> }) => ReactNode

export const skillIcon = (size: number) =>
  <span className="gg-installed-connector-icon" style={{ width: size, height: size }}><BookOpen size={Math.round(size * .5)} /></span>
/** A prompt the person or an App wrote (`prompt-library.ts`): picking it in `/` inserts its text; agents are not given it. */
const promptIcon = (size: number) =>
  <span className="gg-installed-connector-icon" style={{ width: size, height: size }}><FileText size={Math.round(size * .5)} /></span>

/** A market skill's row icon: its publisher's picture, like the market's rows. */
const marketFace = (name: string, repo: string) => () => <SkillFace skill={{ name, source: repo }} />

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
      case 'market': return t('installedManager.source.market', { repo: source.repo })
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

type Opened = { skill: Pick<LibrarySkill, 'dir' | 'name' | 'description'>; meta: ReactNode }

/** Open a listed skill in place, leaving navigation and closing to the existing Settings shell. */
export function SkillFileView({ skill, projectId, meta, onBack }: Opened & { projectId?: string; onBack: () => void }) {
  const { t } = useTranslation('messaging')
  const host = keepLibraryHost(useLibraryHost())
  const reading = useReplica(skillFile, [host.key, skill.dir, projectId ?? ''], { read: host.remote?.online !== false })
  const openWebLink = useOpenWebLink('newTab')
  const body = useRef<HTMLDivElement>(null)
  const { zoom, setZoom } = useFileZoom('markdown', body)
  usePinchZoom(body, delta => setZoom(value => pinchZoom(value, delta, DOCUMENT_MIN_ZOOM, DOCUMENT_MAX_ZOOM)))
  return (
    <article className="gg-installed-skill-file" data-testid="skill-file-view">
      <MarketShellSlot slot="search">
        <button type="button" className="mk-back" onClick={onBack}><ChevronLeft className="size-3.5" aria-hidden />{t('common.back')}</button>
      </MarketShellSlot>
      <header>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-lg font-semibold">{skill.name}</h1>
          <div className="text-xs text-foreground-muted">{meta}</div>
        </div>
        <p className="mt-2 text-foreground-muted">{skill.description}</p>
      </header>
      <div ref={body} style={{ zoom }}>
        {reading.state === 'value' ? (
          <Markdown trust="chat" density="comfortable" content={reading.value.replace(SKILL_FRONTMATTER, '')} onOpenLink={openWebLink} />
        ) : reading.state === 'error' ? (
          <div role="alert" className="gg-installed-error">
            {t('installedManager.skillReadFailed', { ns: 'main' })}
            <MarketButton variant="link" size="sm" onClick={retryOf(reading)}>{t('chatArea.filePreview.readAgain')}</MarketButton>
          </div>
        ) : <p role="status">{t('chatArea.filePreview.loading')}</p>}
      </div>
    </article>
  )
}

/**
 * The 技能 section on this device (#1800, owner msg:2eed1d6f): My prompts — the person's own, kept with the account
 * (the former Prompts page, owner msg:bdfed5e1) —; the skills added in Gugu, which every agent here gets; the skills Apps
 * bring, with the Apps' prompts; and Imported — each harness's own skills and Data import copies, by source, one switch per
 * source (every agent, or only its own). Every group is one folded line with its count. Opening a skill shows its
 * SKILL.md in place; opening a prompt edits it.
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
  const texts = usePromptLibraryActions()
  const { translate } = useSessionMessages()
  if (opened) return <SkillFileView {...opened} onBack={() => setOpened(null)} />
  const groupHeads = new Map<string, InstalledGroupHead>()
  const items: InstalledItem[] = []
  // My prompts: the same on every device, so whichever is picked, and also while that device is away or not read yet; the
  // heading's + writes a new one, also before there is any.
  groupHeads.set(MINE, { title: t('installedManager.myPrompts'), keep: true, countLabel: (count) => t('installedManager.promptCount', { count }), aside: <MarketButton variant="ghost" size="icon-sm"
    aria-label={translate('prompts.new')} title={translate('prompts.new')} disabled={texts.isBusy} onClick={texts.createPrompt}><Plus aria-hidden /></MarketButton> })
  if (texts.error && !texts.hasData) items.push({ id: 'mine:error', name: translate('prompts.loadFailed'), icon: promptIcon, group: MINE })
  for (const prompt of texts.prompts) items.push({
    id: `mine:${prompt.id}`, name: prompt.title, version: prompt.prompt.split(/\r?\n/, 1)[0], searchText: prompt.prompt, icon: promptIcon, group: MINE,
    open: () => texts.editPrompt(prompt), remove: () => texts.deletePrompt(prompt), busy: texts.isBusy,
  })
  if (host.remote?.online === false) return render(items, { groupHeads })
  const reading = library.list
  if (reading.state !== 'value' || apps.state === 'unknown') {
    return render(items, { groupHeads, loading: reading.state === 'unknown' || apps.state === 'unknown', error: reading.state === 'error' })
  }
  const open = (skill: Opened['skill'], meta: ReactNode) => () => setOpened({ skill, meta })
  const added = reading.value.filter((skill) => skill.group === undefined)
  const imported = reading.value.filter((skill) => skill.group !== undefined)
  // The skills added in Gugu, each with its own switch.
  const libraryGroup = t('installedManager.librarySkills')
  groupHeads.set(libraryGroup, { title: libraryGroup })
  items.push(...added.map((skill): InstalledItem => {
    const market = skill.source.kind === 'market' ? skill.source : null
    return {
      id: skill.id,
      name: skill.name,
      version: sourceOf(skill),
      icon: market ? marketFace(skill.name, market.repo) : skillIcon,
      // One from the market says so and leads back to its page there.
      open: open(skill, market ? <span className="gg-installed-skill-meta">{t('installedManager.skillFrom.library')}
        {hasMarket('skills') && <MarketButton size="xs" variant="link" onClick={() => openAppsLocation({ tab: 'skills', detail: { page: 'skill', extensionId: market.id } })}>
          {t('installedManager.viewInMarket')}</MarketButton>}</span> : t('installedManager.skillFrom.library')),
      enabled: skill.enabled,
      setEnabled: async (value) => {
        try { await library.setEnabled(skill.id, value) }
        catch { notify({ tier: 'error', title: t('installedManager.skillEditFailed') }) }
      },
      remove: () => library.remove(skill.id),
      group: libraryGroup,
    }
  }))
  // An App's skills come and go with the App: listed under their own heading, no switch here; its page is one click away.
  // Before the App skills are read there are none to show; a failed read is said as that group's only row.
  const appGroup = t('installedManager.appSkills')
  groupHeads.set(appGroup, { title: appGroup })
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
  // The Apps' texts are this computer's Apps' (the `/` menu reads the same ones): another device's page leaves them out.
  if (!host.remote) {
    if (texts.appPromptsFailed) {
      const retry = texts.appPromptsRetry
      items.push({ id: 'app-text:error', name: t('installedManager.appSkillsFailed'), icon: promptIcon, group: appGroup,
        ...(retry && { version: t('staleRead.retry', { ns: 'common' }), open: () => { void retry() } }) })
    } else {
      items.push(...appTexts(texts, appGroup, translate))
    }
  }
  // Imported, one folded heading per source with its switch. A group's own agents: the harness it is, or the harnesses
  // that read the shared folder themselves.
  const ownOf = new Map<string, string>()
  for (const skill of imported) {
    const group = `imported:${skill.group!}`
    if (!groupHeads.has(group)) {
      const first = !items.some((item) => item.group?.startsWith('imported:'))
      const rows = imported.filter((one) => one.group === skill.group)
      const shared = skill.group === SHARED_SKILLS_GROUP && skill.source.kind === 'harness'
      const title = shared ? t('installedManager.importedShared', { root: skill.source.kind === 'harness' ? skill.source.root : '' })
        : skill.source.kind === 'imported' && skill.group !== 'codex' ? t(`installedManager.importedFrom.${skill.group!}`, { defaultValue: skill.group! })
        : names([skill.group!])
      const own = shared ? names([...new Set(rows.flatMap((one) => one.source.kind === 'harness' ? one.source.readers : []))]) : title
      ownOf.set(group, own)
      groupHeads.set(group, {
        title,
        lead: first ? t('installedManager.importedSkills') : undefined,
        aside: <SourceShareMenu source={title} own={own} shared={skill.enabled} onPick={(value) => pickShare(value, {
            shared: skill.enabled,
            confirmed: confirmedReading.state === 'value' && confirmedReading.value,
            ask: (go) => confirm({
              title: t('installedManager.shareAllConfirmTitle'),
              description: t('installedManager.shareAllConfirmBody', { source: title, count: rows.length }),
              confirmLabel: t('installedManager.shareAllConfirm'), variant: 'default', onSuccess: go,
            }),
            remember: () => (userId ? rememberShareAllConfirmed(userId) : Promise.resolve()).then(() => undefined, (error: unknown) => {
              rendererLogger('installed/skills').error({ error: String(error) }, 'remember share-all confirmation failed')
            }),
            share: (all) => void library.setShared(skill.group!, all).catch(() => notify({ tier: 'error', title: t('installedManager.shareSaveFailed') })),
          })} />,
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

const MINE = 'mine'

/**
 * The enabled Apps' texts, under the App skills: the switch hides one from `/` (the switch back is the App's text again,
 * as 「恢复默认」 was); opening one edits the person's own version of it.
 */
function appTexts(texts: PromptLibraryActions, group: string, translate: ReturnType<typeof useSessionMessages>['translate']): InstalledItem[] {
  return (texts.appPrompts ?? []).map((prompt) => ({
    id: `app-text:${prompt.key}`, name: prompt.title, searchText: prompt.prompt, icon: promptIcon, group,
    version: prompt.state === 'modified' ? `${prompt.appName} · ${translate('prompts.modified')}` : prompt.appName,
    open: prompt.state === 'hidden' ? undefined : () => texts.editAppPrompt(prompt),
    enabled: prompt.state !== 'hidden', busy: texts.isBusy,
    setEnabled: (value: boolean) => value ? texts.restoreAppPrompt(prompt) : texts.hideAppPrompt(prompt),
  }))
}

/**
 * Who an Imported source's skills reach. Rarely changed, so the heading says it only once they reach every agent and the
 * switch sits in a menu (owner msg:0b87db44: an always-on segmented control per source outshouted the skills).
 */
function SourceShareMenu({ source, own, shared, onPick }: { source: string; own: string; shared: boolean; onPick: (value: string) => void }) {
  const { t } = useTranslation('main')
  return <>
    {shared && <span className="gg-installed-fold-count">{t('installedManager.sharedWithAll')}</span>}
    <DropdownMenu>
      <DropdownMenuTrigger render={<MarketButton variant="ghost" size="icon-sm" aria-label={t('installedManager.shareMenu', { source })} />}>
        <Ellipsis aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={shared ? 'all' : 'own'} onValueChange={(value) => onPick(value as string)}>
          <DropdownMenuRadioItem value="own">{t('installedManager.shareOwn', { names: own })}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="all">{t('installedManager.shareAll')}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  </>
}

/**
 * 「添加技能」: write a prompt here (kept with the account), or add a skill from a folder on this computer, linked where it
 * is (it must hold a SKILL.md with a name and a description). Each choice carries the icon of the rows it adds.
 */
export function AddSkillButton() {
  const { t } = useTranslation('main')
  const host = useLibraryHost()
  const library = useSkillLibrary()
  const texts = usePromptLibraryActions()
  const add = async () => {
    const path = await platform.selectDirectory()
    if (!path) return
    await library.addFolder(path).catch(() => notify({ tier: 'error', title: t('installedManager.addSkillFailed') }))
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<MarketButton size="sm" />}>
        <Plus className="size-4" aria-hidden />
        {t('installedManager.addSkill')}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem disabled={texts.isBusy} onClick={texts.createPrompt}>
          <FileText className="size-4" aria-hidden />
          {t('installedManager.addPrompt')}
        </DropdownMenuItem>
        {/* The folder picker is this computer's: another device's library takes folders on that device. */}
        <DropdownMenuItem disabled={!!host.remote || library.list.state !== 'value'} onClick={() => void add()}>
          <BookOpen className="size-4" aria-hidden />
          {t('installedManager.addSkillFolder')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
