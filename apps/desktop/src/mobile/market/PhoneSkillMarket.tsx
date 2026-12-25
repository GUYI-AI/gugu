// #skill-market The phone's Skills: the market (search, categories, a skill's page, 「选择要安装的电脑」) and, under
// 「已安装」, one computer's skills with their switches. The phone installs nothing on itself: every row is a computer.
import { useMemo, useState } from 'react'
import { observer } from 'mobx-react-lite'
import { useTranslation } from 'react-i18next'
import type { Device } from '@gugu/core/shared/types/chat'
import { retryOf, useReplica, useReplicas, type Reading } from '@/lib/replica'
import { useTheme } from '@/store/theme'
import { Button } from '@/components/ui/Button'
import { SearchField } from '@/components/ui/SearchField'
import { Sheet } from '@/components/ui/Sheet'
import { Switch } from '@/components/ui/Switch'
import { SettingsNote } from '@/components/settings/SettingsPrimitives'
import { MachineConnectionEmpty } from '@/components/connection/MachineConnectionNotice'
import { sessionSkinClassName } from '@/components/sessionpage/sessionSkin'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { notify } from '@/lib/notices'
import { devicesModel } from '@/store/devicesCache'
import { messageForUser } from '@/lib/userFacingError'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { MarketDetailConfirmations, useMarketDetailConfirmation } from '@renderer/features/apps/panel/market-detail-dialog'
import { AppProductBack, AppProductHeader } from '@renderer/features/apps/panel/app-product-header'
import { AppMonogram } from '@renderer/features/apps/panel/app-monogram'
import { ShelfSkeleton } from '@renderer/features/apps/panel/app-skeletons'
import { librarySkills, skillFile } from '@renderer/features/apps/installed/use-skill-library'
import { skillIcon } from '@renderer/features/apps/installed/InstalledSkills'
import {
  catalogFailure, checkAndInstall, HeaderLink, InstallCount, SkillFace, SkillMd, SkillPage, skillCategoryChoices,
} from '@renderer/features/apps/skill-market/SkillMarket'
import {
  installedAs, lastSkillComputer, marketSkillDetail, removeLibrarySkill, skillFace, useMoreOnScroll, useSkillCatalog, type MarketSkill,
} from '@renderer/features/apps/skill-market/skill-market'
import type { LibrarySkill } from '@shared/skill-library'
import { PhoneMarketAction, PhoneMarketFilters, PhoneMarketRow } from './PhoneMarketList'
import { PhoneMarketInstallSheet, PhoneMarketInstallSummary, type PhoneMarketInstallRow } from './PhoneMarketInstallSheet'
import { marketDeviceHost } from './marketDeviceHost'

/** Each computer's library, read for the rows that say where a skill is. */
function useLibraries(devices: readonly Device[]) {
  const hosts = useMemo(() => devices.map((device) => marketDeviceHost(device)), [devices])
  const online = hosts.filter((_, index) => devices[index]!.is_online !== false)
  const readings = useReplicas(librarySkills, online.map((host) => [host.key] as [string]))
  return devices.map((device, index) => {
    const reading = readings[online.indexOf(hosts[index]!)]
    return { device, host: hosts[index]!, library: reading?.state === 'value' ? reading.value : undefined }
  })
}

export const PhoneSkillMarket = observer(function PhoneSkillMarket({ devices }: { devices: readonly Device[] }) {
  const { t } = useTranslation('main')
  const { translate } = useSessionMessages()
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')
  const [open, setOpen] = useState<string | null>(null)
  const catalog = useSkillCatalog(query, category)
  const reading = catalog.reading
  const page = reading.state === 'value' ? reading.value : null
  const moreRef = useMoreOnScroll(catalog.more, catalog.rest === 'more')
  const libraries = useLibraries(devices)
  const failed = (what: Reading<unknown>) => {
    const failure = catalogFailure(what, translate)
    return failure && <SettingsNote role="alert">{failure} <Button onClick={retryOf(what)}>{t('phoneMarket.retry')}</Button></SettingsNote>
  }
  const installedSomewhere = (skill: MarketSkill) => libraries.some(({ library }) => installedAs(library, skill) === 'same')
  return <div className="phone-market" data-testid="phone-skill-market">
    <PhoneMarketFilters search={translate('apps.searchSkills')} query={query} onQueryChange={(value) => { setQuery(value); if (value) setCategory('all') }}
      choices={skillCategoryChoices(translate)} category={category} onCategoryChange={(value) => { setCategory(value); setQuery('') }} />
    {reading.state === 'unknown' && <ShelfSkeleton label="" />}
    {failed(reading)}
    {page && <div>
      {page.items.map((skill) => <PhoneMarketRow key={skill.id} testId={`phone-skill-${skill.id}`} name={skill.name}
        description={<span className="skill-row-sub"><span>{skill.source}</span><InstallCount n={skill.installs} /></span>}
        icon={<SkillFace skill={skill} />} onOpen={() => setOpen(skill.id)}
        action={installedSomewhere(skill) ? <span className="phone-market-status">{t('phoneMarket.installed')}</span>
          : <PhoneMarketAction label={t('phoneMarket.install')} name={skill.name} onClick={() => setOpen(skill.id)} />} />)}
      {!page.items.length && <SettingsNote role="status">{t('phoneMarket.noResults')}</SettingsNote>}
      {catalog.rest && (typeof catalog.rest === 'object' ? failed(catalog.rest) : <div ref={moreRef}><ShelfSkeleton more label="" /></div>)}
    </div>}
    {open && <PhoneSkillDetail id={open} devices={devices} onClose={() => setOpen(null)} onOpen={setOpen} />}
  </div>
})

/** A skill's page on the phone: the desktop page in a sheet; its button checks, then asks which computers. */
export const PhoneSkillDetail = observer(function PhoneSkillDetail({ id, devices, onClose, onOpen, backLabel }: {
  id: string; devices: readonly Device[]; onClose: () => void; onOpen?: (id: string) => void; backLabel?: string
}) {
  const { theme } = useTheme()
  const [choosing, setChoosing] = useState(false)
  const libraries = useLibraries(devices)
  const detail = useReplica(marketSkillDetail, [id])
  const skill = detail.state === 'value' ? detail.value : null
  const rows: (PhoneMarketInstallRow & { present: boolean })[] = libraries.map(({ device, host, library }) => {
    const online = device.is_online !== false
    const state = skill ? installedAs(library, skill) : null
    return {
      id: device.device_id, name: device.label || device.hostname, present: state === 'same',
      status: !online ? 'offline' : state === 'same' ? 'installed' : state === 'taken' || !library ? 'unavailable' : undefined,
      // The page already checked (or the person insisted): install as asked, replacing a market skill of the same name.
      install: online && library && skill && state !== 'same' && state !== 'taken' ? async () => {
        const ok = await checkAndInstall(host.key, id, { force: true, replace: state === 'other' })
        if (ok) lastSkillComputer.deviceId = device.device_id
        return ok
      } : undefined,
    }
  })
  return <Sheet fullScreenMobile onClose={onClose} testId="phone-skill-product" ariaLabel={skill?.name ?? id}>
    <div className={`${sessionSkinClassName(theme)} phone-app-product`} key={id}><SessionUiTheme theme={theme} skin>
      <SkillPage id={id} hostKey="phone" backLabel={backLabel} onBack={onClose} onOpen={onOpen} pick={() => setChoosing(true)}
        summary={<PhoneMarketInstallSummary rows={rows} />} />
    </SessionUiTheme></div>
    {choosing && <PhoneMarketInstallSheet rows={rows} onClose={() => setChoosing(false)} />}
  </Sheet>
})

/** 已安装 → 技能: the chosen computer's main-list skills, one switch each; a row opens its SKILL.md and 「卸载」. */
export const PhoneSkillInstalled = observer(function PhoneSkillInstalled({ device, devices }: { device: Device; devices: readonly Device[] }) {
  const { t } = useTranslation('main')
  const { translate } = useSessionMessages()
  const host = useMemo(() => marketDeviceHost(device), [device])
  const online = device.is_online !== false
  const list = useReplica(librarySkills, [host.key], { read: online })
  const [open, setOpen] = useState<LibrarySkill | null>(null)
  const [query, setQuery] = useState('')
  // Nothing of it can be shown: said in the page's place, as under 「智能体」, ❌ a strip that leaves a blank page once closed.
  if (!online) return <MachineConnectionEmpty reason={t('phoneMarket.deviceOffline')} onRetry={async () => {
    await devicesModel.refresh()
    const current = devicesModel.peek()
    return current.state === 'value' && !current.error && current.value.some(row => row.device_id === device.device_id && row.is_online)
  }} />
  if (list.state !== 'value') return <ShelfSkeleton label="" />
  const mine = list.value.filter((skill) => skill.group === undefined)
  const rows = mine.filter((skill) => skill.name.toLowerCase().includes(query.trim().toLowerCase()))
  const from = (skill: LibrarySkill) => skill.source.kind === 'market' ? skill.source.repo
    : skill.source.kind === 'folder' ? t('installedManager.source.folder', { path: skill.source.path }) : skill.description
  const setEnabled = async (skill: LibrarySkill, value: boolean) => {
    try { await host.skillLibrary.setEnabled(skill.id, value) }
    catch { notify({ tier: 'error', title: t('installedManager.skillEditFailed') }) }
    finally { await librarySkills.refresh(host.key) }
  }
  return <div className="phone-market">
    {mine.length > 0 && <SearchField className="phone-market-search" value={query} placeholder={translate('apps.searchSkills')} onValueChange={setQuery}
      clearLabel={t('phoneMarket.clearSearch')} onClear={() => setQuery('')} />}
    <div>
      {rows.map((skill) => <PhoneMarketRow key={skill.id} testId={`phone-installed-skill-${skill.name}`} name={skill.name} description={from(skill)}
        icon={skill.source.kind === 'market' ? <SkillFace skill={{ name: skill.name, source: skill.source.repo }} /> : skillIcon(40)} onOpen={() => setOpen(skill)}
        action={<Switch checked={skill.enabled} aria-label={skill.name} onCheckedChange={(value) => void setEnabled(skill, value)} />} />)}
      {!rows.length && <SettingsNote role="status">{t(mine.length ? 'phoneMarket.noResults' : 'phoneMarket.noInstalled')}</SettingsNote>}
    </div>
    {open && <InstalledSkillSheet skill={open} from={from(open)} device={device} devices={devices} onClose={() => setOpen(null)} />}
  </div>
})

function InstalledSkillSheet({ skill, from, device, devices, onClose }: {
  skill: LibrarySkill; from: string; device: Device; devices: readonly Device[]; onClose: () => void
}) {
  const { theme } = useTheme()
  const [market, setMarket] = useState(false)
  const marketId = skill.source.kind === 'market' ? skill.source.id : null
  if (market && marketId) return <PhoneSkillDetail id={marketId} devices={devices} onClose={() => setMarket(false)} backLabel={skill.name} />
  return <Sheet fullScreenMobile onClose={onClose} testId="phone-skill-installed" ariaLabel={skill.name}>
    <div className={`${sessionSkinClassName(theme)} phone-app-product`}><SessionUiTheme theme={theme} skin><MarketDetailConfirmations>
      <InstalledSkillBody skill={skill} from={from} device={device} onClose={onClose} onMarket={marketId ? () => setMarket(true) : undefined} />
    </MarketDetailConfirmations></SessionUiTheme></div>
  </Sheet>
}

function InstalledSkillBody({ skill, from, device, onClose, onMarket }: {
  skill: LibrarySkill; from: string; device: Device; onClose: () => void; onMarket?: () => void
}) {
  const { t } = useTranslation('main')
  const { translate } = useSessionMessages()
  const confirm = useMarketDetailConfirmation()
  const host = useMemo(() => marketDeviceHost(device), [device])
  const file = useReplica(skillFile, [host.key, skill.dir, ''])
  const machine = device.label || device.hostname
  // Only what Gugu put there can go: a folder the person added, or one from the market.
  const removable = skill.source.kind === 'market' || skill.source.kind === 'folder'
  const remove = async () => {
    if (!await confirm({ title: translate('apps.uninstallConfirmTitle', { name: skill.name }), description: translate('skillMarket.uninstallBodyOn', { machine }),
      confirmLabel: t('installedManager.remove'), variant: 'destructive' })) return
    try {
      await removeLibrarySkill(host.key, skill)
      onClose()
    } catch (error) {
      notify({ tier: 'error', title: translate('apps.uninstallFailed'), description: messageForUser(error) })
    }
  }
  return <div className="mk">
    <AppProductBack label={t('phoneMarket.installed')} onBack={onClose} testId="phone-skill-back" />
    <header className="mk-dh">
      <AppProductHeader name={skill.name} publisher={from} facts={[{ value: machine, caption: translate('skillMarket.installedOn') }]}
        links={onMarket && <HeaderLink onClick={onMarket}>{translate('skillMarket.viewInMarket')}</HeaderLink>}
        icon={<span className="mk-icon is-hero"><AppMonogram name={skill.name} iconDataUrl={skill.source.kind === 'market' ? skillFace(skill.source.repo) : undefined} /></span>}>
        {removable && <div className="mk-acts"><Button variant="secondary" className="skill-wide" onClick={() => void remove()} data-testid="phone-skill-remove">{t('installedManager.remove')}</Button></div>}
      </AppProductHeader>
    </header>
    <div className="mk-dbody">
      <section className="mk-dsec"><h3>{translate('skillMarket.about')}</h3><p className="mk-about">{skill.description}</p></section>
      {file.state === 'value' && <SkillMd text={file.value} />}
    </div>
  </div>
}
