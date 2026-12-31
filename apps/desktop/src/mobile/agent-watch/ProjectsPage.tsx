import { observer } from 'mobx-react-lite'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { Device } from '@gugu/core/shared/types/chat'
import { isAgentHostDevice, isPhoneDevice } from '@gugu/core/cloud/devices'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { SectionLabel } from '@/components/ui/SectionLabel'
import { ChevronDown, ChevronRight, Plus } from '@/lib/icons'
import { useCloudComputerName } from '@/hooks/useCloudComputerName'
import { useDevicesStore } from '@/store/devicesContext'
import { useNetworkOnline } from '@/hooks/useNetworkOnline'
import { usePhoneAgentsCreatable, usePhoneAgentsOffered } from '@/lib/devices/phoneAgentsOffered'
import { deviceSessionsOf, directoryRows, retryPublishedDeviceSessions, useLiveDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'
import { AgentWatchEmpty, AgentWatchLoading, AgentWatchScreen } from '../../components/session-watch/AgentWatchChrome'
import { describeIssues, offlinePage } from '@/components/connection/describeIssues'
import { MachineConnectionNotice } from '@/components/connection/MachineConnectionNotice'
import { ConnectionStatus } from '@/components/connection/ConnectionStatus'
import { DropdownMenu } from '@/components/ui/Menu'
import { type SessionMenuTarget, SessionActions, SessionRow } from '../../components/session-watch/SessionsPage'
import { cloudComputerGroupIds, locateSession, projectSectionKey, sessionSections, type SessionNode, type SessionSection } from './session-sections'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { directoryMachines, visibleMachines } from '../../components/session-watch/machine-list'
import { ReadFailed } from '@/components/ui/ReadFailed'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { PhoneHostSetupEntry } from '../../components/session-watch/PhoneHostSetupEntry'
import { platform } from '@/platform'
import '../../components/session-watch/session-flow-catalog'
import { takeLegacyInterface } from '@/lib/viewStateTable'
import { useInterface } from '@/lib/workspace/workspace'
import { folderName } from '@/lib/groups/groupFolderView'
import { sameFolder } from '@renderer/features/sessions/agent-folder-default'

// 折叠与「展开显示」只是本机的阅读偏好。键是格(`机器|项目`)与父会话 id,全局唯一,所以一份就够。
const COLLAPSED_KEY = 'gugu.agent-watch.collapsed.projects'
const MORE_KEY = 'gugu.agent-watch.more.projects'

// 存在工作区的界面设置里(lib/workspace);以前存在 localStorage 里的搬一次。
for (const key of [COLLAPSED_KEY, MORE_KEY]) {
  takeLegacyInterface(key, key, (raw) => {
    const parsed: unknown = JSON.parse(raw)
    const ids = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
    return ids.length ? ids : undefined
  })
}

const NO_IDS: string[] = []

function useStoredSet(key: string): [ReadonlySet<string>, (id: string) => void] {
  const [ids, setIds] = useInterface<string[]>(key, NO_IDS)
  const value = useMemo(() => new Set(ids), [ids])
  const update = useCallback((change: (next: Set<string>) => void): void => {
    const next = new Set(value)
    change(next)
    setIds([...next])
  }, [value, setIds])
  const toggle = useCallback((id: string): void => update((next) => { if (!next.delete(id)) next.add(id) }), [update])
  return [value, toggle]
}

const ALL_OPEN = { has: () => true }

function MachineState({ device, error }: { device: Device; error?: string | null }): ReactNode {
  if (device.cloud_computer === 'asleep' || device.cloud_computer === 'waking') return null
  if (device.is_online && !error) return null
  return <ConnectionStatus state={device.is_online ? 'connecting' : 'device_offline'} word="" testId="agent-watch-machine-state" />
}

/**
 * 「项目」tab 的根页(#7199,owner 10-16):账号名下**所有机器**上的项目与会话,一页滚到底 ——
 * 与桌面侧栏同一种按项目的结构,机器是项目分区页头上的属性(「项目 · 机器」),不再是上一层。
 *
 * 个人助理的云端宿主不列(它的项目名 / 机器名都不出现),它派出的会话是一组、组名就是它;它自己那条也不列。
 * 机器离线时不读它的 RPC；画目录摘要和状态点，页首统一说明。
 */
export const ProjectsPage = observer(function ProjectsPage({
  onOpenSession,
  onCreate,
  onBack,
  reveal,
  scrollMemo,
}: {
  /** 交出行所在的机器,❌ 当成别的。 */
  onOpenSession: (deviceId: string, session: SessionpageSessionSummary) => void
  /** 页头右上角的 +:进新建页(项目、机器两行带默认值)。 */
  onCreate?: () => void
  /** 页头的返回键:与系统返回同一个动作,回到推它的那一页(这页在手机上总是推上来的一层,没有底栏)。 */
  onBack?: () => void
  /** 点名定位只滚到可见的行或所属分区,不改变手动折叠状态。 */
  reveal?: { deviceId: string; sessionId: string } | { deviceId: string; folder: string }
  /** 滚动位置的存放处:进时间线再回来要还在原处,页面自己在返回时是重新挂的。 */
  scrollMemo: MutableRefObject<number>
}) {
  const { t } = useTranslation('main')
  const { t: tFlow } = useTranslation('mobileTaskFlow')
  const { t: tCommon, i18n } = useTranslation('common')
  const { devices: allDevices, phones, loading: devicesLoading, error: devicesError, refresh: refreshDevices } = useDevicesStore()
  const phoneAgents = usePhoneAgentsOffered()
  const phoneCreatable = usePhoneAgentsCreatable()
  const phoneOnline = useNetworkOnline()
  const devices = useMemo(() => [...new Map([...(phoneAgents ? phones ?? [] : []), ...allDevices].map((device) => [device.device_id, device])).values()], [allDevices, phones, phoneAgents])
  const live = useLiveDeviceSessions()
  const cloudName = useCloudComputerName()
  const { label: machineLabel, isHome } = useMachineLabel()

  const machines = useMemo(() => directoryMachines(devices, isHome), [devices, isHome])
  // The empty state offers creation only where an agent can run; an action-only phone keeps its directory row but is not a target.
  const hostCount = useMemo(() => visibleMachines(devices, isHome).length, [devices, isHome])
  const homeIds = useMemo(() => new Set(devices.filter((device) => isHome(device)).map((device) => device.device_id)), [devices, isHome])
  const deviceOf = useMemo(() => new Map(devices.map((device) => [device.device_id, device])), [devices])
  const rows = useMemo(() => directoryRows(devices, live), [devices, live])
  const groupIds = useMemo(() => cloudComputerGroupIds(rows, homeIds), [rows, homeIds])
  const sectionMachines = useMemo(
    () => machines.map((device) => ({ deviceId: device.device_id, projects: deviceSessionsOf(device, live).projects })),
    [machines, live],
  )
  const online = useCallback((deviceId: string) => {
    const device = deviceOf.get(deviceId)
    if (!device?.is_online) return false
    if (!isPhoneDevice(device)) return true
    const here = deviceSessionsOf(device, live)
    return isAgentHostDevice(device) && !here.cached && !here.error
  }, [deviceOf, live])

  /**
   * 分区与父会话只由手动操作切换;定位、消息和运行状态都不改写已保存的选择。
   */
  const [collapsed, toggleCollapsed] = useStoredSet(COLLAPSED_KEY)
  /** 点了「展开显示」的分区(收起的闲置家族全露)。 */
  const [moreOpen, toggleMore] = useStoredSet(MORE_KEY)
  /** 会话的管理菜单:一页一个,每行的 ⋯ 是它的 Trigger。 */
  const [sessionMenu] = useState(() => DropdownMenu.createHandle<SessionMenuTarget>())

  // Read during every observer render: React's useMemo cannot track MobX presence dependencies.
  const sections = sessionSections(sectionMachines, rows, homeIds, { expanded: moreOpen, online })

  // 定位到已显示的行;目标被手动收起时,滚到可见的祖先或分区头。
  const bodyRef = useRef<HTMLDivElement>(null)
  const located = useMemo(() => {
    if (!reveal) return null
    const all = sessionSections(sectionMachines, rows, homeIds, { expanded: ALL_OPEN, online })
    if ('folder' in reveal) {
      const section = all.find((item) => item.deviceId && sameFolder({ deviceId: item.deviceId, path: item.project?.path }, { deviceId: reveal.deviceId, path: reveal.folder }))
      return section ? { section, ancestors: [] } : null
    }
    return locateSession(all, reveal.sessionId)
  }, [reveal, sectionMachines, rows, homeIds, online])
  // @@@reveal-empty-folder - 从「设备与文件夹」点进一个还没有智能体的文件夹:只为这次点名画它的空分区(月魁 12-16:别的入口不留痕)。
  // 等那台机器的会话读完再画,免得读到一半先落空分区、真分区来了却不再滚。
  const revealDevice = reveal ? deviceOf.get(reveal.deviceId) : undefined
  // 与别的分区同一种画法(页头、折叠、计数),只是没有行;它还没有项目 id。
  const emptyFolder: SessionSection | null = reveal && 'folder' in reveal && !located && revealDevice && !deviceSessionsOf(revealDevice, live).loading
    ? {
        pinned: false, cloudComputer: false, project: { id: '', name: folderName(reveal.folder), path: reveal.folder }, projectIds: [],
        deviceId: reveal.deviceId, key: `folder|${reveal.deviceId}|${reveal.folder}`, roots: [], folded: 0, count: 0,
      }
    : null
  const shownSections = emptyFolder ? [...sections, emptyFolder] : sections
  const revealed = useRef<typeof reveal>(undefined)
  const [scrollTarget, setScrollTarget] = useState<{ attribute: string; id: string } | null>(null)
  useEffect(() => {
    if (!reveal || revealed.current === reveal) return
    if ('folder' in reveal) {
      const key = located?.section.key ?? emptyFolder?.key
      if (!key) return
      revealed.current = reveal
      setScrollTarget({ attribute: 'data-section-key', id: key })
      return
    }
    if (!located) return
    revealed.current = reveal
    const ancestor = located.ancestors.find((id) => collapsed.has(id))
    if (collapsed.has(located.section.key) || !locateSession(sections, reveal.sessionId)) {
      setScrollTarget({ attribute: 'data-section-key', id: located.section.key })
    } else setScrollTarget({ attribute: 'data-session-id', id: ancestor ?? reveal.sessionId })
  }, [reveal, located, emptyFolder?.key, sections, collapsed])
  useEffect(() => {
    if (!scrollTarget) return
    const row = [...(bodyRef.current?.querySelectorAll(`[${scrollTarget.attribute}]`) ?? [])]
      .find((el) => el.getAttribute(scrollTarget.attribute) === scrollTarget.id)
    if (!row) return
    if (typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'center' })
    setScrollTarget(null)
  }, [scrollTarget, sections, collapsed])

  // 进时间线再回来,页面是重新挂的:滚回离开时的位置(被点名定位的那一次不还原,它自己滚)。
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body) return
    if (!reveal) body.scrollTop = scrollMemo.current
    const remember = (): void => { scrollMemo.current = body.scrollTop }
    body.addEventListener('scroll', remember, { passive: true })
    return () => body.removeEventListener('scroll', remember)
  }, [scrollMemo, reveal])

  // ── 行与标记 ────────────────────────────────────────────────────────
  const projectOf = (deviceId: string, projectId: string) =>
    sectionMachines.find((machine) => machine.deviceId === deviceId)?.projects.find((project) => project.id === projectId && project.kind !== 'workspace')
  // 个人助理住的那台(云端宿主)上的项目不标名(它的会话归「它派出的任务」那一组),与改之前同一条。
  const projectName = (deviceId: string, projectId: string): string | undefined => {
    const device = deviceOf.get(deviceId)
    return device && !isHome(device) ? projectOf(deviceId, projectId)?.name : undefined
  }
  const launchedBy = translateSessionMessage('sidebar.launchedByAssistant', { name: cloudName })
  // 同名的项目格(两台机器上各有一个「Repo」):页头带上路径区分;不同名不带。
  const sectionNames = sections.flatMap((section) => (section.project ? [section.project.name] : []))
  const twin = (name: string) => sectionNames.indexOf(name) !== sectionNames.lastIndexOf(name)
  /**
   * 行上的标记。一台机器的项目格不标机器(owner 10-28)。
   * 分区页头已经说了项目的格里不重复;置顶那格标自己的项目;挂在父会话下的行与父会话不在同一个项目里时标项目。
   */
  const tagsOf = (node: SessionNode, section: SessionSection, parent?: { deviceId: string; projectId: string }): string[] => {
    const { deviceId } = node.item
    const { projectId, conversationId } = node.item.session
    if (parent) {
      const project = projectSectionKey(deviceId, projectId) !== projectSectionKey(parent.deviceId, parent.projectId) ? projectName(deviceId, projectId) : undefined
      return project ? [project] : []
    }
    const tags: string[] = []
    if (groupIds.has(conversationId)) tags.push(launchedBy)
    if (section.pinned) {
      const project = projectName(deviceId, projectId)
      if (project) tags.push(project)
    }
    return tags
  }
  const renderTree = (
    section: SessionSection,
    nodes: readonly SessionNode[],
    depth = 0,
    parent?: { deviceId: string; projectId: string },
  ): ReactNode[] =>
    nodes.flatMap((node) => {
      const open = !collapsed.has(node.item.id)
      const { deviceId } = node.item
      const { projectId } = node.item.session
      const rowDevice = deviceOf.get(deviceId)
      const phone = !!rowDevice && isPhoneDevice(rowDevice)
      const hostAvailable = online(deviceId)
      const cancellable = node.item.session.agentStatus === 'working' || node.item.session.agentStatus === 'needs_user'
      return [
        <SessionRow
          key={node.item.id}
          session={node.item.session}
          tags={tagsOf(node, section, parent)}
          depth={depth}
          rootAvatarSize={36}
          childCount={node.children.length}
          childrenOpen={open}
          onToggleChildren={() => toggleCollapsed(node.item.id)}
          statusAvailable={phone ? hostAvailable : undefined}
          phoneHost={phone}
          onOpen={(session) => onOpenSession(deviceId, session)}
          menu={(phone ? hostAvailable && cancellable : rowDevice?.is_online) ? { handle: sessionMenu, target: { deviceId, session: node.item.session, phoneHost: phone } } : undefined}
        />,
        ...(open ? renderTree(section, node.children, depth + 1, { deviceId, projectId }) : []),
      ]
    })

  // ── 空 / 载入 / 出错 ────────────────────────────────────────────────
  const listed = machines.map((device) => ({ device, here: deviceSessionsOf(device, live) }))
  // 读不到时下面照样有上报过的那份:❌ 每一轮重试都闪一下「正在读取」,❌ 压一块红(owner 09-08:红框留给「什么都没有、也读不出来」)。
  const refreshing = listed.some(({ device, here }) => device.is_online && here.loading && !here.error)
  const failures = listed.filter(({ device, here }) => device.cloud_computer !== 'asleep' && device.cloud_computer !== 'waking'
    && (device.is_online === false || Boolean(here.error)))
  const issues = failures.map(({ device, here }) => ({
    id: device.device_id, name: machineLabel(device), offline: device.is_online === false, cached: here.sessions.length > 0,
  }))
  const errorOf = new Map(listed.map(({ device, here }) => [device.device_id, here.error]))
  const nothingYet = sections.length === 0 && !emptyFolder
  const result = nothingYet && failures.length > 0 && failures.length === listed.length
  // 手机自己没网时 ❌ 怪电脑;电脑全是关着机:直接说谁离线、怎么办;其余是读着出错,说「读取失败」和原因。
  const failed = (reason: string) => ({ title: t('agentWatch.sessions.loadFailed'), reason, hint: undefined })
  const off = result && phoneOnline ? offlinePage(issues, i18n.language, tCommon) : undefined
  const failure = !result ? undefined
    : !phoneOnline ? failed(tCommon('link.phoneDown'))
      : off ? { ...off, reason: undefined } : failed(describeIssues(issues, 'sessions', i18n.language, tCommon).subject)
  const retrySessions = async (ids: readonly string[]) => {
    await refreshDevices()
    return (await Promise.all(ids.map(retryPublishedDeviceSessions))).every(Boolean)
  }
  const waitingForMachines = devicesLoading && machines.length === 0
  // 助理那一组的页头上说宿主真的离线 —— 只在这一组里确有住在它上面的会话时说。收回着 / 正在起来的云端宿主 ❌ 说(MachineState)。
  const homeDevice = devices.find((device) => isHome(device) && device.cloud_computer !== 'asleep' && device.cloud_computer !== 'waking' && !device.is_online)
  const onHome = (nodes: readonly SessionNode[]): boolean =>
    nodes.some((node) => homeIds.has(node.item.deviceId) || onHome(node.children))

  return (
    <div className="contents gg-phone-projects"><AgentWatchScreen
      title={<>
        {t('agentWatch.projects.title')}
        {/* 有东西可看(本地那份或上一次的)就❌ 再塞一块占位把列表往下顶(owner 2026-09-15 真机:「加载态造成位置偏移」):
            转圈跟在页名后面,一行都不动。真的一行都没有时才用整页的加载。 */}
        {refreshing && !nothingYet ? <span className="gg-aw-refreshing" role="status" data-testid="agent-watch-projects-refreshing">
          <LoadingIndicator size="inline" ariaLabel={t('agentWatch.projects.loading')} />
        </span> : null}
      </>}
      onBack={onBack}
      phoneHeaderRow
      testId="agent-watch-projects"
      bodyRef={bodyRef}
      actions={
        onCreate ? (
          <IconButton
            size="md"
            aria-label={t('shell.newAgent')}
            className="gg-phone-project-create" data-phone-header-round="" data-testid="agent-watch-create-session"
            onClick={onCreate}
          >
            <Plus />
          </IconButton>
        ) : undefined
      }
    >
      {/*
        * 手里已经有上次那份 ⇒ ❌ 不画红。owner 2026-09-08 定的标准:「不应该是先报一个红色的报错、等我刷新之后才显示出来」——
        * 屏幕上那份仍然是真的,只是没更新;红框该留给「什么都没有、也读不出来」。
        */}
      {devicesError && machines.length === 0 ? (
        <ReadFailed kind="page" data-testid="agent-watch-machines-error" message={t('agentWatch.machines.loadFailed')} onRetry={refreshDevices} />
      ) : null}
      {failure && <ReadFailed kind="page" data-testid="machine-connection-empty" message={failure.title} reason={failure.reason} advice={failure.hint}
        onRetry={() => retrySessions(issues.map(issue => issue.id))} />}
      <MachineConnectionNotice hidden={result} issues={issues} content="sessions" onRetry={retrySessions}
        cause={phoneOnline ? undefined : tCommon('machineNotice.phoneDown')} />

      {!result && nothingYet && (waitingForMachines || refreshing) ? (
        <AgentWatchLoading label={waitingForMachines ? t('agentWatch.machines.loading') : t('agentWatch.projects.loading')} />
      ) : null}
      {nothingYet && !waitingForMachines && !refreshing && !devicesError && failures.length === 0 ? (
        <AgentWatchEmpty testId="agent-watch-projects-empty" title={t('agentWatch.projects.empty')}
          hint={hostCount > 0 ? undefined : platform.capabilities?.phoneAgentHost && phoneCreatable ? tFlow('noHost') : t('agentWatch.projects.noMachines')}
          action={hostCount === 0 ? <PhoneHostSetupEntry /> : onCreate ? (
            <Button variant="secondary" size="lg" onClick={onCreate} data-testid="agent-watch-empty-create">{tFlow('createSession')}</Button>
          ) : undefined} />
      ) : null}

      {shownSections.map((section) => {
        const { key } = section
        const twinPath = section.project && twin(section.project.name) ? section.project.path : null
        const isCollapsed = collapsed.has(key)
        const machine = section.deviceId ? deviceOf.get(section.deviceId) : undefined
        const heading = section.pinned
          ? t('agentWatch.sessions.pinned')
          : section.cloudComputer
            ? cloudName
            : section.project?.name ?? t('agentWatch.sessions.tasks')
        const noteDevice = section.cloudComputer ? (onHome(section.roots) ? homeDevice : undefined) : machine
        return (
          <div
            key={key}
            className="gg-aw-list"
            data-testid={section.pinned ? 'agent-watch-pinned-section' : 'agent-watch-session-group'}
            data-project-id={section.project?.id || undefined}
            data-empty-folder={section === emptyFolder ? 'true' : undefined}
            data-section-key={key}
            data-collapsed={isCollapsed ? 'true' : 'false'}
            data-cloud-computer={section.cloudComputer ? 'true' : undefined}
          >
            <SectionLabel
              interactive
              role="button"
              tabIndex={0}
              aria-expanded={!isCollapsed}
              data-testid="agent-watch-session-group-toggle"
              leading={<span className="gg-aw-group-fold">{isCollapsed ? <ChevronRight /> : <ChevronDown />}</span>}
              trailing={<>
                {!isCollapsed && noteDevice && <MachineState device={noteDevice} error={errorOf.get(noteDevice.device_id)} />}
                <span className="gg-aw-group-count">{section.count}</span>
              </>}
              onClick={() => toggleCollapsed(key)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleCollapsed(key) } }}
            >
              {heading}
              {twinPath ? <span className="gg-aw-group-path" title={twinPath}>{` ${twinPath}`}</span> : null}
            </SectionLabel>
            {isCollapsed ? null : section === emptyFolder
              ? <div className="gg-aw-folder-empty">{translateSessionMessage('agentsPage.emptyAll')}</div>
              : renderTree(section, section.roots)}
            {!isCollapsed && section.folded > 0 ? (
              <Button
                variant="ghost"
                size="option"
                className="gg-aw-more"
                aria-expanded={moreOpen.has(key)}
                data-testid="agent-watch-session-more"
                onClick={() => toggleMore(key)}
              >
                {moreOpen.has(key) ? t('agentWatch.sessions.showLess') : t('agentWatch.sessions.showMore', { count: section.folded })}
              </Button>
            ) : null}
          </div>
        )
      })}

      <SessionActions menu={sessionMenu} />
    </AgentWatchScreen></div>
  )
})
