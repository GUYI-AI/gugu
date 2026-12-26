import type { ReactNode } from 'react'
import type { SubscriptionUsageReading, SubscriptionUsageWindow } from '@gugu/session-core/agents/plugins'
import { Meter as MeterPrimitive } from '@base-ui/react/meter'
import { Tooltip } from '@/components/ui/Tooltip'
import { refreshFailure } from '@/lib/replica'
import { failureReason } from '@renderer/features/settings/subscriptions/subscription-queries'
import { useQuotaWindows } from './subscription-quota-windows'
import { formatPercent, windowLabel } from '@renderer/features/settings/subscriptions/subscription-view'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { remainingUsagePercent, subscriptionWindow, type SubscriptionUsageProvider } from '../usage/subscriptionUsagePresentation'
import '../usage/usage.css'
import './SubscriptionModelQuota.css'

function Meter({ window, compact = false, grouped = false }: { window: SubscriptionUsageWindow; compact?: boolean; grouped?: boolean }) {
  const { translate } = useSessionMessages()
  const remaining = remainingUsagePercent(window)!
  const fullLabel = windowLabel(window, translate)
  const label = windowLabel(grouped && compact ? { ...window, group: undefined } : window, translate)
  const value = translate('subscriptions.remainingPercent', { percent: grouped ? new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(remaining) : formatPercent(remaining) })
  return <div className={compact ? 'gg-model-quota-window' : 'gg-model-quota-detail'} data-window-minutes={compact ? window.windowMinutes : undefined}>
    <span className="gg-model-quota-label">{label}</span>
    <MeterPrimitive.Root className="gg-model-quota-track" value={remaining} min={0} max={100} aria-label={fullLabel} aria-valuetext={value}>
      <MeterPrimitive.Indicator render={<span />} />
    </MeterPrimitive.Root>
    <span className="gg-model-quota-value">{value}</span>
  </div>
}

const UNAVAILABLE_COPY = {
  'vendor-console': 'subscriptions.unavailable.vendorConsole',
  'not-reported': 'subscriptions.unavailable.notReported',
  'not-signed-in': 'subscriptions.unavailable.notSignedIn',
  'custom-endpoint': 'subscriptions.unavailable.customEndpoint',
  'other-login': 'subscriptions.unavailable.otherLogin',
  'not-read-yet': 'subscriptions.unavailable.notReadYet',
  'account-mismatch': 'subscriptions.unavailable.accountMismatch',
} as const

/**
 * The two bars while the reading is on its way (a failed read is retried once before it is said): the usage page's skeleton,
 * one per window, each laid out as the bar that replaces it (label, track and a two-digit value held invisibly), so nothing moves when it lands.
 */
function QuotaLoading() {
  const { translate } = useSessionMessages()
  return <div className="gg-model-quota" aria-busy="true" data-testid="model-quota-loading">
    {[300, 10_080].map(windowMinutes => <div key={windowMinutes} className="gg-model-quota-window gg-usage-skeleton">
      <span className="gg-model-quota-label invisible">{windowLabel({ windowMinutes, usedPercent: 0 }, translate)}</span>
      <span className="gg-model-quota-track invisible" />
      <span className="gg-model-quota-value invisible">{translate('subscriptions.remainingPercent', { percent: formatPercent(50) })}</span>
    </div>)}
  </div>
}

/** What the row says instead of bars: still reading, could not read (its reason is the hover's), or why there is none — all in
 * the muted line. A provider that simply does not report usage gets nothing: there is nothing the person can do about it. */
function QuotaState({ loading, failed, reading }: { loading: boolean; failed: boolean; reading: SubscriptionUsageReading | undefined }) {
  const { translate } = useSessionMessages()
  if (loading) return <QuotaLoading />
  const reason = reading?.kind === 'unavailable' ? reading.reason : null
  if (!failed && reason === 'not-reported') return null
  const refused = failed ? null : refusalOf(reading)
  const helpLink = reading?.kind === 'unavailable' ? reading.helpLink : undefined
  if (refused) return <span className="text-xs text-foreground-muted" data-testid="model-quota-unavailable">{translate('subscriptions.unavailable.error', { message: refused })}
    {helpLink && <> <a className="underline underline-offset-2 text-foreground" data-testid="model-quota-help" href={helpLink.url} target="_blank" rel="noreferrer">{helpLink.label}</a></>}
  </span>
  if (failed || !reason || reason === 'error') return <span className="text-xs text-foreground-muted" data-testid="model-quota-failed">{translate('subscriptions.payer.unknown')}</span>
  return <span className="text-xs text-foreground-muted" data-testid="model-quota-unavailable">{translate(UNAVAILABLE_COPY[reason])}</span>
}

/** The account a reading names as the owner of its figures (Antigravity), when the row names none. */
function readingAccount(reading: SubscriptionUsageReading | undefined): string | undefined {
  return reading?.kind === 'windows' ? reading.account : undefined
}

/** Each window the vendor normally reports but left out (or reports as disabled): its name and why there is no figure. */
function NotReported({ reading, provider }: { reading: SubscriptionUsageReading | undefined; provider: SubscriptionUsageProvider | 'antigravity' }) {
  const { translate } = useSessionMessages()
  if (reading?.kind !== 'windows' || !reading.notReported) return null
  const missingCopy = provider === 'antigravity' ? 'subscriptions.notReportedByGoogle' : 'subscriptions.unavailable.notReported'
  return <>{reading.notReported.map(missing => <div className="gg-model-quota-detail-window" data-testid="model-quota-not-reported" key={`missing:${missing.group}:${missing.windowMinutes ?? ''}`}>
    <div className="gg-model-quota-detail">
      <span className="gg-model-quota-label">{windowLabel({ group: missing.group, windowMinutes: missing.windowMinutes, usedPercent: 0 }, translate)}</span>
      <span className="gg-model-quota-value">{translate(missing.disabled ? 'subscriptions.quotaDisabled' : missingCopy)}</span>
    </div>
  </div>)}</>
}

/** Why a reading refused its figures (the account could not be tied to the row), in the host's words; null otherwise. */
function refusalOf(reading: SubscriptionUsageReading | undefined): string | null {
  return reading?.kind === 'unavailable' && reading.reason === 'error' && reading.replacesPrevious && reading.message ? reading.message : null
}

function brandOf(provider: SubscriptionUsageProvider | 'antigravity') {
  return provider === 'antigravity' ? 'Antigravity' : provider === 'claude' ? 'Claude' : 'ChatGPT'
}

// Antigravity meters each vendor group apart: one bar per window length, from the group with the least left; the popup
// keeps every group and reset time.
function compactWindowsOf(provider: SubscriptionUsageProvider | 'antigravity', windows: SubscriptionUsageWindow[]) {
  return provider === 'antigravity' ? [300, 10_080].map(minutes => subscriptionWindow(windows, minutes))
    .filter((window): window is SubscriptionUsageWindow => window !== undefined) : windows
}

function quotaFailure(usage: ReturnType<typeof useQuotaWindows>['usage'], reading: ReturnType<typeof useQuotaWindows>['reading']) {
  const failure = refreshFailure(usage)
  const errorReading = reading?.kind === 'unavailable' && reading.reason === 'error'
  return {
    failed: failure !== null,
    showsError: failure !== null || errorReading || reading?.kind === 'windows' && Boolean(reading.refreshError),
    // Why it could not be read, in the person's language; a line no copy knows (the host's own words) is not shown at all.
    reasonOfFailure: failure ? failureReason(failure) : errorReading && reading.message ? failureReason(reading.message) : null,
  }
}

/** This observes the exact reading used by connection menus and the rail usage popup. */
export function SubscriptionModelQuota({ machine, provider, connectionId, account, enabled, plan, children }: {
  machine: string | null; provider: SubscriptionUsageProvider | 'antigravity'; connectionId: string; account?: string; enabled: boolean; plan?: string;
  children?: ReactNode | ((quota: ReactNode, brand: string) => ReactNode);
}) {
  const { translate, locale } = useSessionMessages()
  const { usage, reading, windows } = useQuotaWindows(machine, provider, connectionId, enabled, account)
  if (!windows.length && !children) return null
  const date = (at: number) => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(at)
  const updated = reading ? translate('subscriptions.usageAsOf', { time: new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(reading.readAt) }) : null
  const brand = brandOf(provider)
  const compactWindows = compactWindowsOf(provider, windows)
  const { failed, showsError, reasonOfFailure } = quotaFailure(usage, reading)
  const state = enabled && !windows.length && <QuotaState loading={usage.state === 'unknown'} reading={reading} failed={failed} />
  const inline = state || windows.length > 0 && <div tabIndex={children ? undefined : 0} className="gg-model-quota gg-model-quota-colors" data-usage-provider={provider} data-testid={`model-quota-${connectionId}`} aria-label={brand}>
    {compactWindows.map(window => <Meter key={`${window.group ?? ''}:${window.windowMinutes}`} window={window} grouped={provider === 'antigravity'} compact />)}
  </div>
  const details = <Tooltip.Portal><Tooltip.Positioner side="bottom" align="end" sideOffset={10} className="z-[var(--z-settings-modal)]">
      <Tooltip.Popup className="gg-model-quota-popup gg-model-quota-colors" data-usage-provider={provider}>
        <div className="gg-model-quota-heading"><strong>{plan || brand}</strong><span>{account ?? readingAccount(reading)}</span></div>
        {updated && <div className="gg-model-quota-updated">{updated}</div>}
        {windows.map(window => <div className="gg-model-quota-detail-window" key={`${window.group ?? ''}:${window.windowMinutes}`}>
          <Meter window={window} grouped={provider === 'antigravity'} />
          {window.resetsAt !== undefined && Number.isFinite(window.resetsAt) && <div className="gg-model-quota-reset">{translate('subscriptions.resets', { time: date(window.resetsAt) })}</div>}
        </div>)}
        <NotReported reading={reading} provider={provider} />
        {showsError && <div className="gg-model-quota-error">{translate('subscriptions.payer.unknown')}</div>}
        {reasonOfFailure && <div className="gg-model-quota-updated" data-testid="model-quota-failure-reason">{reasonOfFailure}</div>}
      </Tooltip.Popup>
    </Tooltip.Positioner></Tooltip.Portal>
  // A function child is a whole settings row: only its usage opens the details, so the row stays a sibling of the others.
  const tip = (node: ReactNode, wide = false) => <Tooltip.Root>
    <Tooltip.Trigger render={<div className={wide ? 'gg-model-subscription-row' : 'gg-model-quota-trigger'} tabIndex={children !== undefined ? 0 : undefined} />}>{node}</Tooltip.Trigger>
    {details}
  </Tooltip.Root>
  return typeof children === 'function' ? children(inline && windows.length > 0 ? tip(inline) : inline, brand) : tip(children ?? inline, children !== undefined)
}
