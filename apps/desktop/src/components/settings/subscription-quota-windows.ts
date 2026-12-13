import type { SubscriptionUsageWindow } from '@gugu/session-core/agents/plugins'
import { serverNow } from '@gugu/core/shared/serverClock'
import { useDeadlineClock } from '@/hooks/useDeadlineClock'
import { useSubscriptionUsage } from '@renderer/features/settings/subscriptions/subscription-queries'
import { subscriptionWindow, type SubscriptionUsageProvider } from '../usage/subscriptionUsagePresentation'

export function useActiveQuotaWindows(windows: readonly SubscriptionUsageWindow[]) {
  const now = serverNow()
  const available = windows.filter(window => !Number.isFinite(window.resetsAt) || window.resetsAt! > now)
  const resets = available.flatMap(({ resetsAt }) => Number.isFinite(resetsAt) ? [resetsAt!] : [])
  useDeadlineClock(resets.length ? Math.min(...resets) : null)
  return available
}

/** One window per length the connection's reading has (ChatGPT Free has only a 30-day one), shortest first. */
export function useQuotaWindows(machine: string | null, provider: SubscriptionUsageProvider | 'antigravity', connectionId: string, enabled: boolean, account?: string) {
  const usage = useSubscriptionUsage(machine, provider, connectionId, enabled, account)
  const reading = usage.state === 'value' ? usage.value : undefined
  const available = useActiveQuotaWindows(reading?.kind === 'windows' ? reading.windows : [])
  const windows = provider === 'antigravity' ? available.filter(window => Number.isFinite(window.usedPercent))
    : lengthsOf(available).map(minutes => subscriptionWindow(available, minutes)).filter((window): window is SubscriptionUsageWindow => window !== undefined)
  return { usage, reading, windows }
}

function lengthsOf(windows: readonly SubscriptionUsageWindow[]) {
  // Plan-wide windows set the lengths: a limit of one model alone (Codex `additional_rate_limits`) is not the plan's bar.
  return [...new Set(windows.flatMap(window => !window.group && window.windowMinutes !== undefined ? [window.windowMinutes] : []))].sort((a, b) => a - b)
}
