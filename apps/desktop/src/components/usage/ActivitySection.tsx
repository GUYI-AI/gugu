import { useMemo, useState, type ReactNode } from 'react'
import { Unknown } from '../ui/Unknown'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { UsageDay } from '@gugu/core/shared/usage/dailyUsage'
import { formatDate, useLocale } from '@/i18n'
import { useAuth } from '../../store/auth'
import { useDevicesStore } from '../../store/devicesContext'
import { useDisplayDevices } from '../../hooks/useCloudComputerName'
import { SegmentedTabs } from '../ui/SegmentedTabs'
import { SectionLabel } from '../ui/SectionLabel'
import { EngineIcon } from '../AgentHarnessIdentity'
import { Hint } from '../ui/Tooltip'
import { engineLabel } from '../../lib/usage/engineLabel'
import { cacheHitSeries, inputCacheHitRate, isInputCacheTracked } from '../../lib/usage/cacheHitRate'
import {
  activeDays,
  busiestDay,
  changeRatio,
  engineRows,
  heatSeries,
  hourHistogram,
  parseDay,
  peakHour,
  rangeFor,
  streaks,
  tokenComparison,
  totalsFor,
  type HeatMetric,
  type RangePreset,
  type DayRange,
} from '../../lib/usage/derive'
import { useUsageData, type Loadable } from './useUsageData'
import { HeatLegend, UsageHeatmap, UsageHeatmapBone } from './UsageHeatmap'
import { cachePercent, compact, duration, heightPx, plain } from './format'
import { tokenAmounts } from '../../lib/usage/charts'
import { Layers, MonitorSmartphone, Zap } from '@/lib/icons'
import { ModelBadge, SegSwitch, StatStrip } from './UsageParts'
import { ModelAnalysisCard, RhythmCard } from './UsageChartCards'
import { SettingsSelect } from '../settings/SettingsSelect'
import { useMobileShell } from '../../hooks/useMobileShell'
import { MachinePicker } from '@renderer/features/remote-hosts/machine-picker'
import { machineChoiceFromDevice, type MachineChoice } from '@renderer/features/remote-hosts/machine-choice'
import './usage.css'
import { ReadFailed } from '@/components/ui/ReadFailed'

/** The picker's first row: every device at once. No device has this id. */
const ALL_DEVICES = 'usage-all-devices'

/**
 * 用量里的活跃区块:总览 → 热力图 → 按引擎 → 节奏。时间段来自页面,设备筛选只管本区块。
 * 数据是云端的跨设备汇总;本机在打开这一页时先把最新数据送上去(见 lib/usage/sync.ts)。
 */

export function ActivitySection({ preset }: { preset: RangePreset }) {
  const { t } = useTranslation('settings')
  const { user } = useAuth()
  const knownDevices = useDisplayDevices(useDevicesStore().devices)
  const [deviceId, setDeviceId] = useState<string | null>(null)
  const [metric, setMetric] = useState<HeatMetric>('sessions')
  const data = useUsageData({ userId: user?.id ?? null, deviceId, wantPreviousYear: preset === '1y' })

  const { current, previous } = useMemo(() => rangeFor(preset, data.today), [preset, data.today])
  const usage = data.usage.status === 'ready' ? data.usage.value : null

  const mobile = useMobileShell()
  // Every device with usage on record, as the machine picker's rows: one no longer on the account is listed too (offline).
  const deviceOptions = useMemo(() => (data.devices ?? []).map((d): MachineChoice => {
    const known = knownDevices.find((k) => k.device_id === d.deviceId)
    return known
      ? { ...machineChoiceFromDevice(known), label: `${known.label}${known.is_current_device ? t('usage.thisDevice') : ''}` }
      : { id: d.deviceId, label: t('usage.unknownDevice'), isLocal: false, isOnline: false }
  }), [data.devices, knownDevices, t])

  return (
    <div className="gg-usage" data-testid="activity-section">
      <div className="gg-usage-toolbar">
        <SectionLabel id="usage-activity">{t('usage.activity')}</SectionLabel>
        {/* Before the device control: the control keeps the toolbar's end while the note comes and goes. */}
        {data.syncing && <span className="gg-usage-caption gg-loading-line mr-auto" data-testid="usage-syncing">{t('usage.syncing')}</span>}
        {data.devices === null ? <Unknown className="gg-usage-caption w-20" /> : !(deviceOptions.length > 1 || deviceId) ? (
          <span className="gg-usage-caption">{t('usage.allDevices')}</span>
        ) : mobile ? (
          // The phone picks a device as the Installed page does; a device that is offline still has its usage on record.
          <MachinePicker testId="usage-device-filter" align="end" offlineSelectable twoLineRows machines={deviceOptions}
            account={{ id: ALL_DEVICES, label: t('usage.allDevices'), icon: MonitorSmartphone }}
            selectedId={deviceId ?? ALL_DEVICES} onSelect={(id) => setDeviceId(id === ALL_DEVICES ? null : id)} />
        ) : (
          <SettingsSelect
            aria-label={t('usage.deviceFilter')}
            value={deviceId ?? ''}
            onChange={(e) => setDeviceId(e.target.value || null)}
            data-testid="usage-device-filter"
          >
            <option value="">{t('usage.allDevices')}</option>
            {deviceOptions.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </SettingsSelect>
        )}
      </div>
      {data.syncError && <span className="gg-usage-caption" data-testid="usage-sync-error" title={data.syncError}>{t('usage.syncError')}</span>}

      {mobile && data.usage.status === 'error' ? (
        <ReadFailed kind="block" data-testid="usage-error" message={t('usage.unread')} onRetry={data.usage.retry} />
      ) : <>
        <Summary data={data} usage={usage} current={current} previous={previous} preset={preset} />

        <section className="gg-usage-section" aria-labelledby="usage-activity">
          <Activity usageState={data.usage} today={data.today} metric={metric} onMetric={setMetric} range={current} />
        </section>

        <section className="gg-usage-section" aria-labelledby="usage-engines">
          <SectionLabel id="usage-engines">{t('usage.engines')}</SectionLabel>
          <Guarded state={data.usage} height={120}>
            {usage && <Engines usage={usage} range={current} />}
          </Guarded>
        </section>

        <section className="gg-usage-section" aria-labelledby="usage-rhythm">
          <SectionLabel id="usage-rhythm">{t('usage.rhythm')}</SectionLabel>
          <Guarded state={data.usage} height={120}>
            {usage && <Rhythm usage={usage} range={current} />}
          </Guarded>
        </section>
      </>}
    </div>
  )
}

/**
 * 一段数据的三种状态统一在这里落地:加载是占位块,失败是一句明说,❌ 失败时不画一张全灰的图冒充「没用过」。
 * 版面与数据无关的一段(热力图)给自己的 `placeholder`,首开不跳;其余按 `height` 画一块。
 */
function Guarded<T>({ state, height = 120, placeholder, children }: { state: Loadable<T>; height?: number; placeholder?: ReactNode; children: ReactNode }) {
  const { t } = useTranslation('settings')
  if (state.status === 'loading') return placeholder ?? <div className="gg-usage-skeleton" style={heightPx(height)} data-testid="usage-loading" />
  // 失败原因只进 title(悬停可见、方便截图报障),❌ 不拼进句子:对用户不可操作(user-copy-leak-check)。
  if (state.status === 'error') return <div data-testid="usage-error" title={state.error}><ReadFailed kind="block" message={t('usage.unread')} onRetry={state.retry} /></div>
  return <>{children}</>
}

function summaryTile(t: TFunction<'settings'>, key: string, label: string, value: string | null, sub: ReactNode, failed: boolean, detail?: string) {
  return (
    <div className="gg-usage-tile gg-settings-surface" data-testid={`usage-tile-${key}`} title={detail}>
      <div className="gg-usage-caption">{label}</div>
      <div className="gg-usage-tile-value">{failed ? '—' : value ?? <span className="gg-usage-skeleton">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span>}</div>
      <div className="gg-usage-caption">{failed ? t('usage.unavailable') : value === null ? <span className="gg-usage-skeleton">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span> : sub}</div>
    </div>
  )
}

type SummaryMetric = 'sessions' | 'guguTokens' | 'byokTokens' | 'runSeconds'

function Summary({ data, usage, current, previous, preset }: {
  data: ReturnType<typeof useUsageData>
  usage: UsageDay[] | null
  current: DayRange
  previous: DayRange
  preset: RangePreset
}) {
  const { t } = useTranslation('settings')
  const now = usage ? totalsFor(usage, current) : null
  // The one-year view reads the previous year separately; errors stay visible.
  const previousYear = data.previousYear
  const previousUsage = preset === '1y' ? previousYear?.status === 'ready' ? previousYear.value.usage : null : usage
  const prev = previousUsage ? totalsFor(previousUsage, previous) : null
  const change = (key: SummaryMetric) => <Change now={now?.[key] ?? 0} prev={prev?.[key] ?? null}
    failed={preset === '1y' && previousYear?.status === 'error'} />
  const failed = data.usage.status === 'error'
  // Usage predating source records belongs only in the hint. Assigning it to either bucket invents a source.
  const unknown = now && Math.max(0, now.tokens - now.guguTokens - now.byokTokens)
  const detail = unknown ? t('usage.tiles.tokensUnknown', { value: compact(unknown), count: unknown }) : undefined
  return (
    <div className="gg-usage-tiles">
      {summaryTile(t, 'sessions', t('usage.tiles.sessions'), now ? plain(now.sessions) : null, change('sessions'), failed)}
      {summaryTile(t, 'gugu-tokens', t('usage.tiles.guguTokens'), now ? compact(now.guguTokens) : null, change('guguTokens'), failed, detail)}
      {summaryTile(t, 'byok-tokens', t('usage.tiles.byokTokens'), now ? compact(now.byokTokens) : null, change('byokTokens'), failed, detail)}
      {summaryTile(t, 'runtime', t('usage.tiles.runtime'), now ? duration(now.runSeconds, t) : null, change('runSeconds'), failed)}
    </div>
  )
}

function Change({ now, prev, failed }: { now: number; prev: number | null; failed: boolean }) {
  const { t } = useTranslation('settings')
  if (failed) return <>{t('usage.compareUnavailable')}</>
  const ratio = changeRatio(now, prev)
  if (ratio === null) return <>{t('usage.noCompare')}</>
  const up = ratio >= 0
  return (
    <span className={up ? 'gg-usage-up' : 'gg-usage-down'}>
      {t(up ? 'usage.changeUp' : 'usage.changeDown', { percent: plain(Math.abs(ratio) * 100) })}
    </span>
  )
}

/**
 * 热力图:汇总还没回来是占位、挂了是一句明说,❌ 先画一张全灰的图(那等于告诉他「这一年没用过」)。
 */
function Activity({ usageState, today, metric, onMetric, range }: {
  usageState: Loadable<UsageDay[]>
  today: string
  metric: HeatMetric
  onMetric: (m: HeatMetric) => void
  range: { from: string; to: string }
}) {
  const { t } = useTranslation('settings')
  const { resolvedLocale } = useLocale()
  const usage = usageState.status === 'ready' ? usageState.value : EMPTY_USAGE
  const series = useMemo(() => heatSeries(metric, usage), [metric, usage])
  const active = useMemo(() => activeDays(usage), [usage])
  const settled = usageState.status === 'ready'
  const { current, longest } = streaks(active, today)
  const busiest = busiestDay(usage, range)
  const totals = totalsFor(usage, range)
  const comparison = tokenComparison(totals.tokens, resolvedLocale.startsWith('zh') ? 'zh' : 'en', today)
  const formatValue = (count: number) => metric === 'sessions'
    ? t('usage.units.sessions', { count, value: plain(count) })
    : t('usage.units.tokens', { count, value: compact(count) })
  return (
    <>
      <div className="gg-usage-card gg-settings-surface">
        <div className="gg-usage-heat-head">
          <span className="gg-usage-muted" data-testid="usage-streaks">
            {!settled ? '' : active.size === 0 ? t('usage.emptyHeat') : t('usage.streaks', { current, longest, count: active.size })}
          </span>
          <SegmentedTabs
            ariaLabel={t('usage.metric')}
            value={metric}
            onChange={onMetric}
            items={(['sessions', 'tokens'] as const).map((m) => ({ value: m, label: t(`usage.metrics.${m}`), testId: `usage-metric-${m}` }))}
          />
        </div>
        <Guarded state={usageState} placeholder={<UsageHeatmapBone today={today} />}>
          <UsageHeatmap data={series} today={today} formatValue={formatValue} />
        </Guarded>
        <div className="gg-usage-heat-foot">
          <span className="gg-usage-caption">
            {busiest ? t('usage.busiest', { date: formatDate(parseDay(busiest.day), { month: 'long', day: 'numeric', weekday: 'short' }), count: busiest.sessions }) : ''}
          </span>
          <HeatLegend />
        </div>
      </div>
      {comparison && (
        <div className="gg-usage-quip" data-testid="usage-quip">
          {t('usage.quip', { tokens: compact(totals.tokens), book: t(`usage.books.${comparison.key}`), times: plain(comparison.times), count: comparison.times })}
        </div>
      )}
    </>
  )
}

const EMPTY_USAGE: UsageDay[] = []

function Engines({ usage, range }: { usage: UsageDay[]; range: DayRange }) {
  const { t } = useTranslation('settings')
  const rows = engineRows(usage, range)
  const totals = totalsFor(usage, range)
  if (rows.length === 0) return <div className="gg-settings-surface gg-usage-empty gg-usage-muted" data-testid="usage-engines-empty">{t('usage.enginesEmpty')}</div>
  return (
    <>
      <div className="na-table-wrap gg-settings-surface">
        <table className="na-table na-table--engines" data-testid="usage-engines">
          <thead>
            <tr>
              <th>{t('usage.na.colEngine')}</th><th>{t('usage.na.colSessions')}</th>
              <th>{t('usage.na.colGuguTokens')}</th><th>{t('usage.na.colByokTokens')}</th><th>{t('usage.na.colRuntime')}</th>
              <th><Hint label={t('usage.cacheHit.hint')} side="top"><span tabIndex={0}>{t('usage.cacheHit.label')}</span></Hint></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.engine} data-testid={`usage-engine-${row.engine}`}>
                <td data-label={t('usage.na.colEngine')}><ModelBadge model={engineLabel(row.engine)} icon={<EngineIcon engine={row.engine} size={16} />} /></td>
                <td data-label={t('usage.na.colSessions')}>
                  <div className="na-cell-stack">
                    <span>{plain(row.sessions)}</span>
                    <span className="na-tokens-sub">{plain(row.share * 100)}%</span>
                  </div>
                </td>
                <td data-label={t('usage.na.colGuguTokens')}><span className="na-mono-xs">{row.guguTokens > 0 ? compact(row.guguTokens) : '—'}</span></td>
                <td data-label={t('usage.na.colByokTokens')}><span className="na-mono-xs">{row.byokTokens > 0 ? compact(row.byokTokens) : '—'}</span></td>
                <td data-label={t('usage.na.colRuntime')}>{row.runSeconds > 0 ? <span className="na-cost">{duration(row.runSeconds, t)}</span> : <span className="gg-usage-muted">—</span>}</td>
                <td data-label={t('usage.cacheHit.label')} data-testid={`usage-cache-hit-${row.engine}`}>
                  {cachePercent(isInputCacheTracked(row.engine) ? inputCacheHitRate(row) : null)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <StatStrip testId="usage-parallel" items={[
        { key: 'peak', title: t('usage.na.parallelPeak'), value: t('usage.peakValue', { count: totals.peakConcurrency, value: plain(totals.peakConcurrency) }), icon: <Layers />, tone: 'chart-2', description: t('usage.peakHint') },
        { key: 'time', title: t('usage.na.parallelTime'), value: duration(totals.parallelSeconds, t), icon: <Zap />, tone: 'warning', description: t('usage.parallelHint') },
      ]} />
      <ModelTokensCard usage={usage} range={range} />
    </>
  )
}

/** 模型用量分析:可以只看咕咕模型或只看自己账号(BYOK)的 token。 */
function ModelTokensCard({ usage, range }: { usage: UsageDay[]; range: DayRange }) {
  const { t } = useTranslation('settings')
  const [source, setSource] = useState<'all' | 'gugu' | 'byok'>('all')
  const amounts = useMemo(() => tokenAmounts(usage, source === 'all' ? null : source), [usage, source])
  const cacheHits = useMemo(() => cacheHitSeries(usage, range), [usage, range])
  return (
    <ModelAnalysisCard amounts={amounts} range={range} kind="tokens" format={compact} testId="usage-model-tokens" cacheHits={cacheHits}
      filter={<SegSwitch label={t('usage.na.source')} value={source} onChange={setSource} items={[
        { value: 'all', label: t('usage.na.sourceAll'), testId: 'usage-source-all' },
        { value: 'gugu', label: t('usage.na.sourceGugu'), testId: 'usage-source-gugu' },
        { value: 'byok', label: t('usage.na.sourceByok'), testId: 'usage-source-byok' },
      ]} />} />
  )
}

function Rhythm({ usage, range }: { usage: UsageDay[]; range: DayRange }) {
  const { t } = useTranslation('settings')
  const hours = hourHistogram(usage, range)
  const peak = peakHour(hours)
  return <RhythmCard hours={hours} hint={peak === null ? t('usage.rhythmEmpty') : t('usage.peakHour', { hour: peak })} format={(n) => plain(n)} />
}
