import { useState, type ReactNode } from 'react';
import { Check } from '../../../icons';
import { Popover } from '@session-ui/react/primitives/popover';
import { formatTokenCount } from '@gugu/session-shared/format';
import { useMessages } from '../../localization/message-provider';
import { cx } from '@session-ui/styles/utilities/cx';
import * as menu from '@session-ui/styles/recipes/menu.css';
import * as styles from './chat-composer.css';

export interface ContextThreshold {
  minimum: number;
  maximum: number;
  value: number | null;
  set?: (value: number | null) => Promise<void>;
  selectedWindow?: number;
  windowMinimum?: number;
  windowMaximum?: number;
  setWindowFirst?: boolean;
  selectWindow?: (window: number, effort?: string) => Promise<void>;
}

export type ComposerContextThresholds = (
  modelId: string,
  window: number | undefined
) => ContextThreshold | undefined;

interface AutoCompactLimits {
  defaultTokens: number;
  ceiling: number;
}

export function effectiveAutoCompactThreshold(threshold: ContextThreshold, limits?: AutoCompactLimits): number | null {
  const tokens = threshold.value ?? limits?.defaultTokens;
  // A saved value is already below the window; a default may be the window itself (Claude compacts at the limit).
  return tokens == null ? null : Math.min(tokens, limits?.ceiling ?? tokens, threshold.maximum || tokens);
}

export function formatAutoCompactThreshold(tokens: number | null): string | null {
  if (tokens == null) return null;
  return tokens >= 1_000_000 && tokens % 100_000 === 0 ? formatModelContextLength(tokens) : `${Math.round(tokens / 100) / 10}K`;
}

const PRESETS = [64_000, 128_000, 200_000, 300_000, 600_000, 1_000_000];

function parseContextThreshold(text: string, minimum: number, maximum: number | undefined): number | null {
  const match = /^(\d+(?:\.\d+)?)\s*([km万]?)$/i.exec(text.trim());
  if (!match) return null;
  // Shift the decimal point before conversion: 8.001 * 1000 is not an integer in binary floating point.
  const places = { k: 3, m: 6, 万: 4 }[match[2]!.toLowerCase()] ?? 0;
  const [whole, fraction = ''] = match[1]!.split('.');
  if (/[1-9]/.test(fraction.slice(places))) return null;
  const tokens = Number(whole + fraction.slice(0, places).padEnd(places, '0'));
  return Number.isSafeInteger(tokens) && tokens >= minimum && (maximum === undefined || tokens <= maximum) ? tokens : null;
}

function contextInputBounds(threshold: ContextThreshold, chooseWindow: boolean, limits?: AutoCompactLimits) {
  if (chooseWindow) return {
    min: threshold.windowMinimum ?? threshold.minimum + 1,
    max: threshold.windowMaximum,
  };
  const maximum = threshold.maximum;
  const ceiling = limits?.ceiling;
  return { min: threshold.minimum, max: maximum ? Math.min(maximum - 1, ceiling ?? maximum - 1) : ceiling };
}

export function ContextThresholdChoices({ threshold, onCommit, lengths, defaultLength, effort, autoCompact }: {
  threshold: ContextThreshold;
  onCommit: () => void;
  lengths?: readonly number[];
  defaultLength?: number;
  effort?: string;
  autoCompact?: AutoCompactLimits;
}) {
  const { translate } = useMessages();
  const [text, setText] = useState('');
  const [error, setError] = useState<'input' | 'save' | null>(null);
  const [saving, setSaving] = useState(false);
  const { minimum, maximum } = threshold;
  const current = lengths ? threshold.selectedWindow ?? defaultLength : effectiveAutoCompactThreshold(threshold, autoCompact);
  const defaultValue = effectiveAutoCompactThreshold({ ...threshold, value: null }, autoCompact);
  const presets = PRESETS.filter(value => value >= minimum && value < maximum && value <= (autoCompact?.ceiling ?? value) && value !== defaultValue);
  if (!lengths && current != null && current !== defaultValue && !presets.includes(current)) presets.push(current);
  const options = lengths ?? presets.sort((a, b) => a - b);
  const largest = Math.max(...options);
  const inputLabel = translate(lengths ? 'composer.contextWindowCustom' : 'composer.autoCompactCustom');
  const { min: inputMinimum, max: inputMaximum } = contextInputBounds(threshold, Boolean(lengths), autoCompact);
  const commit = async (value: number | null) => {
    if (saving) return;
    setSaving(true);
    try {
      if (lengths && value != null) await threshold.selectWindow?.(value, effort);
      else await threshold.set?.(value);
      onCommit();
    } catch {
      setError('save');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
        {lengths && <div className={menu.menuGroupLabel}>{translate('composer.contextWindowThreshold')}</div>}
        {(inputMaximum === undefined || inputMinimum <= inputMaximum) && <input className={styles.contextThresholdInput} aria-label={inputLabel}
          placeholder={inputLabel} value={text} aria-invalid={error ? true : undefined}
          onChange={event => { setText(event.target.value); setError(null); }}
          onKeyDown={event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            event.stopPropagation();
            const value = parseContextThreshold(text, inputMinimum, inputMaximum);
            if (value === null) setError('input');
            else void commit(value);
          }} />}
        {error === 'input' && <div role="alert" className={styles.contextThresholdError}>
          {inputMaximum === undefined
            ? translate('composer.contextThresholdMinimum', { minimum: formatExactThreshold(inputMinimum) })
            : translate('composer.contextThresholdRange', { minimum: formatTokenCount(inputMinimum), maximum: formatExactThreshold(inputMaximum) })}
        </div>}
        {error === 'save' && <div role="alert" className={styles.contextThresholdError}>{translate('sessionError.settingFailedRetry')}</div>}
        {options.map(value => (
          <button type="button" key={value} disabled={saving} className={styles.plainMenuRow}
            aria-pressed={current === value} onClick={() => void commit(value)}>
            <span className={menu.menuRowLabel}>{lengths ? (value === largest && lengths.length > 1
              ? translate('composer.contextMaxOption', { value: formatModelContextLength(value) }) : formatModelContextLength(value))
              : formatAutoCompactThreshold(value)}</span>
            {current === value && <Check className={menu.menuRowCheck} size={16} aria-hidden />}
          </button>
        ))}
        {!lengths && <button type="button" disabled={saving} className={styles.plainMenuRow}
          aria-pressed={current === defaultValue} onClick={() => void commit(null)}>
          <span className={menu.menuRowLabel}>{formatAutoCompactThreshold(defaultValue) ?? translate('composer.clearAutoCompactThreshold')}</span>
          {current === defaultValue && <Check className={menu.menuRowCheck} size={16} aria-hidden />}
        </button>}
    </>
  );
}

export function formatModelContextLength(value: number): string {
  return formatTokenCount(value).replace(/k$/, 'K').replace(/\.0M$/, 'M');
}

function formatExactThreshold(value: number): string {
  return value % 1000 === 0 ? formatModelContextLength(value) : String(value);
}

export function ContextThresholdMenu({ threshold, label, autoCompact }: { threshold: ContextThreshold; label: ReactNode; autoCompact?: AutoCompactLimits }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger disabled={!threshold.set} className={styles.plainSubmenuRow}>
        {label}
      </Popover.Trigger>
      {/* The usage panel opens up from the composer's right end, so this list opens on its left, outside it (the
          sideOffset clears the panel's own padding); it flips only when that side has no room. */}
      <Popover.Content side="left" align="start" sideOffset={12} className={cx(menu.menuSurfaceOnPopover, styles.detailSubmenu)}
        collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}>
        {open && <ContextThresholdChoices threshold={threshold} autoCompact={autoCompact} onCommit={() => setOpen(false)} />}
      </Popover.Content>
    </Popover.Root>
  );
}
