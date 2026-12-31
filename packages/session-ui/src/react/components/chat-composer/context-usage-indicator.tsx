import type { ReactNode } from 'react';
import { ContextThresholdMenu, effectiveAutoCompactThreshold, formatAutoCompactThreshold, type ContextThreshold } from './context-threshold';
import { ChevronRight, X } from '../../../icons';
import { Button } from '@session-ui/react/primitives/button';
import { Popover } from '@session-ui/react/primitives/popover';
import { cx } from '@session-ui/styles/utilities/cx';
import * as styles from './chat-composer.css';
import * as menu from '@session-ui/styles/recipes/menu.css';
import { useMessages } from '../../localization/message-provider';
import { formatTokenCount } from '@gugu/session-shared/format';

// ── Data type ─────────────────────────────────────────────────────────────────

export interface ContextUsage {
  used: number;
  size: number;
  autoCompact?: { defaultTokens: number; ceiling: number };
  cost?: { amount: number; currency: string } | null;
  /** Where the current session gets billed. Unknown/subscription must hide provider currency. */
  costSource: 'platform' | 'api-key' | 'subscription' | 'unknown';
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** 千/兆的进位判据与压缩行、模型 tooltip 同一份(session-shared);这里只是沿用旧名。 */
function formatTokens(n: number): string {
  return formatTokenCount(n);
}

function providerCostForRoute(
  usage: Pick<ContextUsage, 'cost' | 'costSource'>
): { amount: number; currency: string } | null {
  return usage.costSource === 'api-key' ? (usage.cost ?? null) : null;
}

function formatCost(cost: { amount: number; currency: string }, locale: string): string {
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: cost.currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    }).format(cost.amount);
  } catch {
    return `${cost.amount} ${cost.currency}`;
  }
}

function AutoCompactSetting({ threshold, limits }: { threshold: ContextThreshold; limits?: ContextUsage['autoCompact'] }) {
  const { translate } = useMessages();
  if (!threshold.set && !threshold.setWindowFirst) return null;
  const value = formatAutoCompactThreshold(effectiveAutoCompactThreshold(threshold, limits));
  return (
    <div className={styles.contextUsageFooter}>
      <ContextThresholdMenu threshold={threshold} autoCompact={limits} label={<>
        <span className={menu.menuRowLabel}>{translate('composer.autoCompact')}</span>
        <span className={menu.menuRowTrailing}>{value ?? '—'}</span>
        {threshold.set && <ChevronRight size={14} aria-hidden className={menu.menuRowChevron} />}
      </>} />
      {threshold.setWindowFirst && <p className={styles.effortMenuLockedReason}>{translate('composer.setContextWindowFirst')}</p>}
    </div>
  );
}

export function ContextUsageIndicator({
  compact,
  graded = compact,
  usage,
  threshold,
  harness,
  disabled,
}: {
  compact?: boolean;
  graded?: boolean;
  usage?: ContextUsage | null;
  threshold?: ContextThreshold;
  harness?: { name: string; icon?: ReactNode };
  disabled?: boolean;
}) {
  const { locale, translate } = useMessages();
  const size = threshold?.maximum || usage?.size || 0;
  const fraction = usage && size > 0 ? Math.min(1, Math.max(0, usage.used / size)) : 0;
  const pct = Math.round(fraction * 1000) / 10;
  const providerCost = usage && providerCostForRoute(usage);
  const title = usage ? translate('composer.contextWindowUsed', { percent: pct }) : translate('composer.contextUsage');
  const triggerLabel = harness ? `${harness.name} · ${title}` : title;

  const level = usageLevel(graded, fraction);
  const ring = (
    <svg width={compact ? 14 : 18} height={compact ? 14 : 18} viewBox="0 0 18 18" fill="none" aria-hidden="true"
      data-level={level} className={styles.usageRing}>
      <circle className={styles.usageRingTrack} cx="9" cy="9" r="7" strokeWidth="2" />
      {fraction > 0 && <circle cx="9" cy="9" r="7" pathLength="100" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeDasharray={`${fraction * 100} 100`}
        transform="rotate(-90 9 9)" />}
    </svg>
  );
  if (compact) return <span data-slot="context-title-ring" role="img" aria-label={title} title={title} style={{ display: 'flex' }}>{ring}</span>;

  return (
    <Popover.Root>
      <Popover.Trigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className={styles.usageTrigger}
            disabled={disabled}
            data-testid="context-usage-trigger"
            aria-label={triggerLabel}
            title={triggerLabel}
          >
            {ring}
          </Button>
        }
      />
      <Popover.Content align="end" side="top" className={styles.usagePopover} data-testid="context-usage-panel">
        <div className={styles.usageHeader}>
          <Popover.Title className={styles.usageTitle}>{translate('composer.contextUsage')}</Popover.Title>
          <div className={styles.usageHeaderActions}>
            {harness && <span className={styles.usageHarness} data-slot="context-usage-harness">
              {harness.icon}{harness.name}
            </span>}
            <Popover.Close aria-label={translate('composer.contextUsageClose')} className={styles.usageClose}>
              <X size={13} aria-hidden />
            </Popover.Close>
          </div>
        </div>
        <div className={styles.usagePopoverBody}>
          <div className={styles.usageStatsRow}>
            <span className={styles.usagePercent}>{usage ? `${pct.toFixed(1)}%` : '—'}</span>
            <span className={styles.usageTokenCount}>
              {usage
                ? translate('composer.contextTokensUsed', { used: formatTokens(usage.used), size: formatTokens(size) })
                : size > 0 ? formatTokens(size) : '—'}
            </span>
          </div>
          <div className={styles.usageBarTrack} aria-hidden="true">
            <div
              className={cx(styles.usageBarFill, fraction >= 0.9 && styles.usageBarFillWarn)}
              style={{ width: `${pct}%` }}
            />
          </div>
          {providerCost ? (
            <div className={styles.usageCostRow}>
              {translate('composer.cost', { cost: formatCost(providerCost, locale) })}
            </div>
          ) : null}
          {threshold && <AutoCompactSetting threshold={threshold} limits={usage?.autoCompact} />}
        </div>
      </Popover.Content>
    </Popover.Root>
  );
}

function usageLevel(graded: boolean | undefined, fraction: number) {
  return !graded ? (fraction >= 0.9 ? 'high' : 'normal')
    : fraction > 0.9 ? 'critical' : fraction > 0.75 ? 'warning' : fraction > 0.5 ? 'info' : 'normal';
}
