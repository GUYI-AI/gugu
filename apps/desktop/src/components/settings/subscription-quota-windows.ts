import type { SubscriptionUsageWindow } from '@gugu/session-core/agents/plugins'
import { useSubscriptionUsage } from '@renderer/features/settings/subscriptions/subscription-queries'
import { subscriptionWindow, type SubscriptionUsageProvider } from '../usage/subscriptionUsagePresentation'

/** One window per length the connection's reading has (ChatGPT Free has only a 30-day one), shortest first: what the inline bars draw. */
export function useQuotaWindows(machine: string | null, provider: SubscriptionUsageProvider | 'antigravity', connectionId: string, enabled: boolean) {
  const usage = useSubscriptionUsage(machine, provider, connectionId, enabled)
  const reading = usage.state === 'value' ? usage.value : undefined
  const windows = reading?.kind === 'windows' ? provider === 'antigravity' ? reading.windows.filter(window => Number.isFinite(window.usedPercent)) : lengthsOf(reading.windows).map(minutes => subscriptionWindow(reading.windows, minutes))
    .filter((window): window is SubscriptionUsageWindow => window !== undefined) : []
  return { usage, reading, windows }
}

function lengthsOf(windows: readonly SubscriptionUsageWindow[]) {
  return [...new Set(windows.flatMap(window => window.windowMinutes ?? []))].sort((a, b) => a - b)
}
