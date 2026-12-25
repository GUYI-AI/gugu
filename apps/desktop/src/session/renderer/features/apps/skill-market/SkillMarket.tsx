// #skill-market Skills → Market on the desktop: the same two-column browse as Apps (categories in the rail, one list,
// a skill's page beside it), from the skill-market function; installs land in the chosen computer's skill library.
import { action, observable } from 'mobx'
import { observer } from 'mobx-react-lite'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Check, CircleAlert, Download, ExternalLink } from '@/lib/icons'
import { Markdown } from '@/components/markdown/Markdown'
import { retryOf, useReplica, type Reading } from '@/lib/replica'
import { notify } from '@/lib/notices'
import { messageForUser } from '@/lib/userFacingError'
import { Button } from '@renderer/lib/ui/button'
import { useConfirm } from '@renderer/lib/modal/modal-surface'
import { openWebLink } from '@renderer/lib/open-web-link'
import { useSessionMessages, type SessionTranslate } from '@renderer/localization/use-session-messages'
import { LOCAL_LIBRARY_HOST } from '@renderer/features/library/library-host'
import { librarySkills } from '@renderer/features/apps/installed/use-skill-library'
import { AppMonogram } from '@renderer/features/apps/panel/app-monogram'
import { AppProductBack, AppProductHeader } from '@renderer/features/apps/panel/app-product-header'
import { AppLifecycleButton, type AppLifecycle } from '@renderer/features/apps/panel/app-lifecycle-button'
import { MarketAppIcon } from '@renderer/features/apps/panel/market-app-icon'
import { ShelfSkeleton } from '@renderer/features/apps/panel/app-skeletons'
import { MarketCategoryBar, MarketList, MarketRow } from '@renderer/features/apps/panel/desktop-market-list'
import { MarketDevicePicker, useMarketDevicePicker } from '@renderer/features/apps/panel/market-detail-devices'
import { SKILL_FRONTMATTER, type LibrarySkill } from '@shared/skill-library'
import {
  blocksInstall, checksPassed, highRisk, installedAs, installedRow, installFailure, installMarketSkill, marketSkillDetail,
  removeLibrarySkill, SKILL_CATEGORIES, SkillMarketError, skillFace, useMoreOnScroll, useSkillCatalog,
  type MarketSkill, type MarketSkillDetail,
} from './skill-market'
import './skill-market.css'

type Translate = SessionTranslate

export const SkillFace = ({ skill }: { skill: Pick<MarketSkill, 'name' | 'source'> }) => <MarketAppIcon name={skill.name} iconUrl={skillFace(skill.source)} />
const HeroFace = ({ skill }: { skill: Pick<MarketSkill, 'name' | 'source'> }) =>
  <span className="mk-icon is-hero"><AppMonogram name={skill.name} iconDataUrl={skillFace(skill.source)} /></span>

const compact = (n: number, language: string) => new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 }).format(n)
/** `atLeast`: `n` is the count rounded down. */
export function InstallCount({ n, atLeast }: { n: number; atLeast?: boolean }) {
  const { translate, locale: language } = useSessionMessages()
  return <span className="mk-market-count" title={translate('skillMarket.installs', { count: `${n.toLocaleString(language)}${atLeast ? '+' : ''}` })}>
    <Download className="size-3" aria-hidden />{compact(n, language)}{atLeast && '+'}
  </span>
}

export const skillCategoryChoices = (translate: Translate) =>
  SKILL_CATEGORIES.map((value) => ({ value, label: translate(`skillMarket.category.${value}`) }))

/** What a catalog read failed with, said with its retry. */
export function catalogFailure(reading: Reading<unknown>, translate: Translate): string | null {
  if (reading.state !== 'error') return null
  return translate(reading.error instanceof SkillMarketError && reading.error.kind === 'busy' ? 'skillMarket.busy' : 'skillMarket.offline')
}

export const SkillMarket = observer(function SkillMarket({ query, category, onCategory, selected, onOpen, onBack }: {
  query: string; category: string; onCategory: (category: string) => void; selected?: string; onOpen: (id: string) => void; onBack: () => void
}) {
  const { translate } = useSessionMessages()
  const catalog = useSkillCatalog(query, category)
  const library = useReplica(librarySkills, [LOCAL_LIBRARY_HOST.key])
  const mine = library.state === 'value' ? library.value : undefined
  const reading = catalog.reading
  const page = reading.state === 'value' ? reading.value : null
  const moreRef = useMoreOnScroll(catalog.more, catalog.rest === 'more')
  const choices = skillCategoryChoices(translate)
  const title = catalog.query ? translate('apps.searchResults') : choices.find((choice) => choice.value === category)?.label ?? ''
  const failed = (what: Reading<unknown>, first = false) => {
    const failure = catalogFailure(what, translate)
    return failure && <div className="mk-status" role="alert" style={first ? { marginTop: 0 } : undefined}>
      <CircleAlert className="size-4 shrink-0" /><span className="min-w-0">{failure}</span>
      <Button type="button" variant="ghost" size="sm" onClick={retryOf(what)}>{translate('apps.retry')}</Button>
    </div>
  }
  return (
    <div className="pb-14 mk-browse" data-testid="skill-market-panel" data-browsing={selected ? '' : undefined}>
      <div className="mk-browse-list">
        <MarketCategoryBar choices={choices} selected={category} onChange={onCategory} testIdPrefix="skill-market-chip" />
        {reading.state === 'unknown' && <ShelfSkeleton label={translate('apps.loading')} />}
        {failed(reading, true)}
        {page && (page.items.length ? (
          <MarketList title={title} heading={!!catalog.query} testId="skill-market-list">
            {page.items.map((skill) => <MarketRow key={skill.id} testId={`skill-card-${skill.id}`} name={skill.name} detail={skill.id}
              description={skill.source} icon={<SkillFace skill={skill} />} trailing={<InstallCount n={skill.installs} />}
              status={installedAs(mine, skill) === 'same' ? translate('apps.installedMark') : undefined}
              selected={skill.id === selected} onOpen={() => onOpen(skill.id)} />)}
          </MarketList>
        ) : <div className="mk-empty">{translate('skillMarket.noMatch', { query: catalog.query })}</div>)}
        {catalog.rest && (typeof catalog.rest === 'object' ? failed(catalog.rest) : <div className="mk-foot" ref={moreRef} data-testid="skill-market-more">
          <ShelfSkeleton more label={translate('apps.loading')} />
        </div>)}
      </div>
      {selected && <div className="mk-browse-page" data-testid="skill-product">
        <SkillPage key={selected} id={selected} hostKey={LOCAL_LIBRARY_HOST.key} onBack={onBack} onOpen={onOpen} aside={(detail) => <OtherDevices detail={detail} />} />
      </div>}
    </div>
  )
})

// ── What is being done to a skill on a computer, shared by every surface showing it (desktop and phone pages). ──
type Stop = 'risk' | 'missing' | 'offline' | 'too_large' | 'name_taken'
type Operation = { phase?: 'checking' | 'installing' | 'removing'; stop?: Stop; done?: boolean }
const operations = observable.map<string, Operation>({}, { deep: false })
const operationKey = (hostKey: string, id: string) => `${hostKey}\n${id}`
const setOperation = action((key: string, next?: Operation) => { if (next) operations.set(key, next); else operations.delete(key) })

/**
 * Check, then install on one computer: read the skill again (its current commit and checks), stop when it is gone or two
 * or more checks rate it high risk (unless `force`: the person saw that and still wants it), then install. `checkOnly`
 * (the phone, which picks computers next): stop after the check, `done` meaning it passed.
 */
export async function checkAndInstall(hostKey: string, id: string, options: { force?: boolean; replace?: boolean; checkOnly?: boolean } = {}): Promise<boolean> {
  const key = operationKey(hostKey, id)
  setOperation(key, { phase: 'checking' })
  let detail: MarketSkillDetail
  try {
    detail = await marketSkillDetail.reread(id)
  } catch (error) {
    setOperation(key, { stop: error instanceof SkillMarketError && error.kind === 'missing' ? 'missing' : 'offline' })
    return false
  }
  if (!options.force && blocksInstall(detail)) { setOperation(key, { stop: 'risk' }); return false }
  if (options.checkOnly) { setOperation(key, { done: true }); return true }
  setOperation(key, { phase: 'installing' })
  try {
    await installMarketSkill(hostKey, detail, options.replace)
  } catch (error) {
    setOperation(key, { stop: installFailure(error) })
    return false
  }
  setOperation(key, { done: true })
  return true
}

/** Shut, and leaves on the page what it said about the last try. */
export function useSkillOperation(hostKey: string, id: string): Operation {
  const key = operationKey(hostKey, id)
  useEffect(() => () => { const now = operations.get(key); if (now && !now.phase) setOperation(key) }, [key])
  return operations.get(key) ?? {}
}

/** 「展开」/「收起」 under folded text, as on an App page. */
function FoldToggle({ open, onToggle, testId }: { open: boolean; onToggle: () => void; testId?: string }) {
  const { translate } = useSessionMessages()
  return <button type="button" className="mk-link" aria-expanded={open} onClick={onToggle} data-testid={testId}>{translate(open ? 'apps.collapse' : 'apps.expand')}</button>
}

/** Long text folded, with 「展开」 only when it does not fit. */
function Fold({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [over, setOver] = useState(false)
  useLayoutEffect(() => {
    const element = box.current
    if (!element || open) return
    const measure = () => setOver(element.scrollHeight > element.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [children, open])
  return <>
    <div ref={box} className={`mk-about ${open ? '' : 'is-clamped'} ${over && !open ? 'is-over' : ''}`}>{children}</div>
    {(over || open) && <FoldToggle open={open} onToggle={() => setOpen(!open)} />}
  </>
}

/** SKILL.md folded by default: its heading and 「展开」, like an App page's 「新功能」. */
export function SkillMd({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="mk-dsec" data-testid="skill-md">
      <div className={open ? 'mk-sec-h' : 'mk-sec-h is-shut'}><h3>SKILL.md</h3>
        <FoldToggle open={open} onToggle={() => setOpen(!open)} testId="skill-md-toggle" />
      </div>
      {open && <Markdown trust="chat" density="comfortable" content={text.replace(SKILL_FRONTMATTER, '')} onOpenLink={(url: string) => { openWebLink(url, 'app'); return true }} />}
    </section>
  )
}

/** A link in a skill page's header row (GitHub, skills.sh, 「在市场查看」). */
export const HeaderLink = ({ title, onClick, children }: { title?: string; onClick: () => void; children: ReactNode }) =>
  <button type="button" className="mk-ext" title={title} onClick={onClick}>{children}</button>
const Out = ({ href, children }: { href: string; children: ReactNode }) =>
  <HeaderLink title={href} onClick={() => openWebLink(href, 'app')}>{children}<ExternalLink className="size-3" /></HeaderLink>
const providers = (names: string[], language: string) => new Intl.ListFormat(language, { type: 'conjunction' }).format(names)
const day = (iso: string, language: string) => new Intl.DateTimeFormat(language, {
  ...(new Date(iso).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }), month: 'short', day: 'numeric',
}).format(new Date(iso))

const PENDING = { checking: 'inspecting', installing: 'installing', removing: 'uninstalling' } as const

/** The main button's state: installed, gone at its source, refused (no button), else 「获取」. */
function lifecycleOf(had: ReturnType<typeof installedAs>, stop: Operation['stop'], translate: Translate): AppLifecycle {
  if (had === 'same') return { kind: 'word', text: translate('apps.installedMark') }
  if (stop === 'missing') return { kind: 'word', text: translate('skillMarket.removedAtSource') }
  return stop === 'too_large' || had === 'taken' ? null : { kind: 'get' }
}

function skillFacts(detail: MarketSkillDetail, language: string, translate: Translate) {
  const passed = checksPassed(detail)
  return [
    ...(detail.installs !== null ? [{ value: compact(detail.installs, language), caption: translate('skillMarket.factInstalls') }] : []),
    ...(detail.updatedAt ? [{ value: day(detail.updatedAt, language), caption: translate('apps.factUpdated') }] : []),
    ...(passed ? [{ value: passed, caption: translate('skillMarket.factChecks') }] : []),
  ]
}

/** Why the install stopped, one line: the risk line names the checks and links them; the others say what happened. */
function StopBanner({ detail, stop }: { detail: MarketSkillDetail; stop: Operation['stop'] }) {
  const { translate, locale: language } = useSessionMessages()
  if (!stop) return null
  const text = stop === 'risk' ? translate('skillMarket.risk', { providers: providers(highRisk(detail), language) })
    : stop === 'missing' ? translate('skillMarket.gone', { source: detail.source })
    : stop === 'offline' ? translate('skillMarket.offlineInstall')
    : stop === 'too_large' ? translate('skillMarket.tooLarge')
    : translate('skillMarket.nameTaken', { name: detail.name })
  return <div className="mk-banner is-warn" role="status" data-testid="skill-stop"><CircleAlert className="size-3.5 shrink-0" />
    <span className={stop === 'risk' ? 'min-w-0 flex-1' : 'min-w-0'}>{text}</span>
    {stop === 'risk' && <Out href={`https://skills.sh/${detail.id}`}>{translate('skillMarket.seeChecks')}</Out>}</div>
}

/** The page before the skill is read: loading, or one line (gone at its source; offline, with 「重试」). */
function UnreadSkillPage({ id, reading, backLabel, onBack }: { id: string; reading: Reading<MarketSkillDetail>; backLabel?: string; onBack: () => void }) {
  const { translate } = useSessionMessages()
  const gone = reading.state === 'error' && reading.error instanceof SkillMarketError && reading.error.kind === 'missing'
  return <div className="mk" data-testid="skill-page" data-skill={id}>
    <AppProductBack label={backLabel ?? translate('apps.tabSkills')} onBack={onBack} testId="skill-back" />
    {reading.state === 'unknown' ? <p className="mk-note">{translate('apps.loading')}</p>
      : <div className="mk-banner is-warn" role="alert" data-testid="skill-stop"><CircleAlert className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1">{gone ? translate('skillMarket.gone', { source: id.split('/').slice(0, 2).join('/') }) : translate('skillMarket.offline')}</span>
        {!gone && reading.state === 'error' && <Button type="button" variant="ghost" size="sm" onClick={() => void reading.retry?.()}>{translate('apps.retry')}</Button>}
      </div>}
  </div>
}

/** Below the header: the description, SKILL.md (not when the source is gone) and the repository's other skills. */
function SkillBody({ detail, gone, library, onOpen }: {
  detail: MarketSkillDetail; gone: boolean; library?: readonly LibrarySkill[]; onOpen?: (id: string) => void
}) {
  const { translate } = useSessionMessages()
  return <div className="mk-dbody">
    {detail.description && <section className="mk-dsec"><h3>{translate('skillMarket.about')}</h3><Fold>{detail.description}</Fold></section>}
    {!gone && detail.skillMd && <SkillMd text={detail.skillMd} />}
    {onOpen && <MoreFromRepo siblings={detail.siblings} library={library} onOpen={onOpen} />}
  </div>
}

/** 「同一仓库的其他技能」: up to six, marked where this computer has them (`library`; none on the phone). */
function MoreFromRepo({ siblings, library, onOpen }: { siblings: MarketSkill[]; library?: readonly LibrarySkill[]; onOpen: (id: string) => void }) {
  const { translate } = useSessionMessages()
  if (!siblings.length) return null
  return <section className="mk-dsec"><h3>{translate('skillMarket.more')}</h3>
    <ul className="mk-market-list">{siblings.slice(0, 6).map((other) =>
      <MarketRow key={other.id} testId={`skill-more-${other.id}`} name={other.name} description={other.source} icon={<SkillFace skill={other} />}
        trailing={<InstallCount n={other.installs} />} status={installedAs(library, other) === 'same' ? translate('apps.installedMark') : undefined}
        onOpen={() => onOpen(other.id)} />)}</ul></section>
}

/**
 * One skill's page, laid out as an App's (icon, name, source, facts, the action, the text). `hostKey`: the computer the
 * main button installs on; `pick` (the phone): the button asks which computers instead, after the same check.
 */
export const SkillPage = observer(function SkillPage({ id, hostKey, backLabel, onBack, onOpen, aside, summary, pick }: {
  id: string; hostKey: string; backLabel?: string; onBack: () => void; onOpen?: (id: string) => void
  aside?: (detail: MarketSkillDetail) => ReactNode; summary?: ReactNode; pick?: () => void
}) {
  const { translate, locale: language } = useSessionMessages()
  const confirm = useConfirm()
  const reading = useReplica(marketSkillDetail, [id])
  const library = useReplica(librarySkills, [hostKey], { read: !pick })
  const operation = useSkillOperation(hostKey, id)
  // The phone's 「选择要安装的电脑」 sheet opens once the check let it through.
  const checked = !!pick && !!operation.done
  useEffect(() => { if (checked) { setOperation(operationKey(hostKey, id)); pick() } }, [checked])
  if (reading.state !== 'value') return <UnreadSkillPage id={id} reading={reading} backLabel={backLabel} onBack={onBack} />
  const detail = reading.value
  const mine = library.state === 'value' ? library.value : undefined
  const had = pick ? null : installedAs(mine, detail)
  const row: LibrarySkill | undefined = installedRow(mine, id)
  const stop = operation.stop
  const go = (force = false) => {
    if (pick) { void checkAndInstall(hostKey, id, { force, checkOnly: true }); return }
    if (had !== 'other') { void checkAndInstall(hostKey, id, { force }); return }
    confirm({
      title: translate('skillMarket.replaceTitle', { name: detail.name }), description: translate('skillMarket.replaceBody'),
      confirmLabel: translate('skillMarket.replace'), variant: 'default', onSuccess: () => void checkAndInstall(hostKey, id, { force, replace: true }),
    })
  }
  const uninstall = () => row && confirm({
    title: translate('apps.uninstallConfirmTitle', { name: detail.name }), description: translate('skillMarket.uninstallBody'),
    confirmLabel: translate('apps.uninstallAction'), variant: 'destructive', onSuccess: () => {
      const key = operationKey(hostKey, id)
      setOperation(key, { phase: 'removing' })
      void removeLibrarySkill(hostKey, row)
        .catch((error: unknown) => notify({ tier: 'error', title: translate('apps.uninstallFailed'), description: messageForUser(error) }))
        .finally(() => setOperation(key))
    },
  })
  const gone = stop === 'missing'
  const life = lifecycleOf(had, stop, translate)
  const pending = operation.phase ? PENDING[operation.phase] : undefined
  const translateButton = ((key: string, values?: Record<string, unknown>) =>
    key === 'apps.inspecting' ? translate('skillMarket.checking') : translate(key as never, values as never)) as Translate
  return (
    <div className="mk" data-testid="skill-page" data-skill={id}>
      <AppProductBack label={backLabel ?? translate('apps.tabSkills')} onBack={onBack} testId="skill-back" />
      <header className="mk-dh">
        <AppProductHeader name={detail.name} publisher={detail.source} facts={skillFacts(detail, language, translate)} factsTestId="skill-facts" icon={<HeroFace skill={detail} />}
          links={<><Out href={`https://github.com/${detail.source}`}>GitHub</Out><Out href={`https://skills.sh/${detail.id}`}>skills.sh</Out></>}>
          <div className="mk-acts" aria-busy={pending ? 'true' : undefined}>
            {stop === 'risk' && !pending
              ? <Button type="button" size="lg" variant="outline" className="mk-primary-action" onClick={() => go(true)} data-testid="skill-force">{translate('skillMarket.installAnyway')}</Button>
              : <AppLifecycleButton primary state={life} pending={pending} retry={stop === 'offline'} translate={translateButton} onClick={() => go()} testId="skill-action" />}
            {had === 'same' && <Button type="button" variant="outline" size="lg" disabled={!!pending} onClick={uninstall} data-testid="skill-uninstall">{translate('apps.uninstallAction')}</Button>}
            {aside?.(detail)}
            {summary}
          </div>
        </AppProductHeader>
      </header>
      {operation.done && had === 'same' && <div className="mk-banner" role="status" data-testid="skill-done"><Check className="size-3.5 shrink-0" />{translate('skillMarket.done')}</div>}
      <StopBanner detail={detail} stop={had === 'taken' ? 'name_taken' : stop} />
      {detail.audits === null && <p className="mk-note" data-testid="skill-checks-unread">{translate('skillMarket.checksUnread')}</p>}
      <SkillBody detail={detail} gone={gone} library={pick ? undefined : mine} onOpen={onOpen} />
    </div>
  )
})

/** 「其他设备」: the Apps picker, one row per other computer of this account. */
const OtherDevices = observer(function OtherDevices({ detail }: { detail: MarketSkillDetail }) {
  const { translate } = useSessionMessages()
  const close = useRef(() => {})
  const picker = useMarketDevicePicker({
    itemKey: `skill:${detail.id}`,
    read: async ({ host }) => installedAs(await host.skillLibrary.list(), detail),
    describe: (state) => state === 'same' ? { state: 'current', detail: translate('marketDetail.deviceInstalled') }
      : state === 'taken' ? { state: 'blocked', detail: translate('skillMarket.nameTakenShort') }
      : { state: 'available', detail: state === 'other' ? translate('skillMarket.replacesOne') : '', plan: state === 'other' },
    // The same check as this computer's button: a skill two checks rate high risk stops here, on this page, first.
    install: async ({ host }, replace) => {
      const local = operations.get(operationKey(LOCAL_LIBRARY_HOST.key, detail.id))
      if (blocksInstall(detail) && local?.stop !== 'risk') {
        setOperation(operationKey(LOCAL_LIBRARY_HOST.key, detail.id), { stop: 'risk' })
        close.current()
        return false
      }
      if (!await checkAndInstall(host.key, detail.id, { force: true, replace })) throw new Error(operations.get(operationKey(host.key, detail.id))?.stop)
      setOperation(operationKey(host.key, detail.id))
      return true
    },
  })
  close.current = () => picker.onOpenChange(false)
  return <MarketDevicePicker {...picker} size="lg" />
})
