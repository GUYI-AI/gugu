import type { ReactNode } from 'react';
import { InfoTooltip } from '@renderer/lib/ui/info-tooltip';

/** A row title whose explanation sits behind ⓘ (hover or tap) instead of a line under it. */
export function SettingsInfoTitle({ label, hint }: { label: string; hint: ReactNode }) {
  return <span className="inline-flex items-center gap-1">{label}<InfoTooltip label={label} content={hint} /></span>;
}
