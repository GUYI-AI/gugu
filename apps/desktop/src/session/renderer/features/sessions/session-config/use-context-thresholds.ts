import { useReplica } from '@/lib/replica';
import { appSettingsModel, LOCAL_SETTINGS_HOST_KEY, writeAppSetting, type SettingsMeta } from '@renderer/features/settings/app-settings-client';
import { contextThresholdForWindow, contextThresholdKey, contextThresholdMinimum, contextWindowMinimum, supportsAbsoluteContextThreshold, supportsContextThreshold, supportsContextWindow } from '@gugu/session-core/models/context-threshold';
import type { SessionContextChoice } from '@shared/core/sessions/session-config';
import type { ComposerContextThresholds } from '@gugu/session-ui/react/components';

type SelectContextWindow = (choice: SessionContextChoice, effort?: string) => Promise<void>;

const thresholdUnavailableReasons = new Map([
  ['zcode', 'composer.zcodeAutoCompactUnsupported'],
  ['kiro', 'composer.kiroAutoCompactScope'],
  ['copilot', 'composer.copilotAutoCompactUnsupported'],
]);

function contextWindowControl(
  harness: string,
  model: string,
  maximum: number | undefined,
  choice: SessionContextChoice | undefined,
  select: SelectContextWindow | undefined,
) {
  const windowMinimum = contextWindowMinimum(harness);
  const ownChoice = choice?.model === model ? choice : undefined;
  const windowMaximum = ownChoice?.modelWindow ?? (ownChoice?.window === maximum ? undefined : maximum);
  const selectedWindow = ownChoice?.window;
  const canSetWindow = supportsContextWindow(harness, model)
    && (windowMaximum === undefined || windowMaximum >= windowMinimum);
  const windowDisabledReason = harness === 'kiro' ? 'composer.kiroContextWindowLimited'
    : harness === 'copilot' ? 'composer.copilotContextWindowLimited'
      : harness === 'kilocode' ? 'composer.kiloContextWindowLimited' : 'composer.contextSettingUnsupported';
  return {
    minimum: contextThresholdMinimum(harness), maximum: selectedWindow ?? maximum ?? 0,
    selectedWindow, windowMinimum, windowMaximum,
    windowDisabledReason: canSetWindow ? undefined : windowDisabledReason,
    selectWindow: canSetWindow && select ? async (window: number, effort?: string) => {
      if (!Number.isSafeInteger(window) || window < windowMinimum || (windowMaximum != null && window > windowMaximum)) {
        throw new Error('Context window is out of range');
      }
      await select({ model, window, ...(windowMaximum != null && { modelWindow: windowMaximum }) }, effort);
    } : undefined,
  };
}

export function useContextThresholds(
  harness: string | null | undefined,
  machine: string | null | undefined,
  choice?: SessionContextChoice,
  select?: SelectContextWindow,
  /** Makes a saved threshold take effect on a running session (it reaches the harness only at spawn). */
  apply?: (model: string) => Promise<void>,
): ComposerContextThresholds {
  const host = machine ?? LOCAL_SETTINGS_HOST_KEY;
  const canSetThreshold = Boolean(harness && supportsContextThreshold(harness));
  const reading = useReplica(appSettingsModel, canSetThreshold ? ['contextThresholds', host] : null);
  return (model, maximum) => {
    if (!harness) return undefined;
    const windowControl = contextWindowControl(harness, model, maximum, choice, select);
    const { minimum, maximum: limit } = windowControl;
    const needsWindow = limit === 0 && !supportsAbsoluteContextThreshold(harness);
    if (!canSetThreshold) return {
      ...windowControl, value: null,
      thresholdDisabledReason: thresholdUnavailableReasons.get(harness) ?? 'composer.contextSettingUnsupported',
    };
    const windowTooSmall = limit > 0 && limit <= minimum;
    if (reading.state !== 'value' || needsWindow || windowTooSmall) return {
      ...windowControl, value: null,
      ...(needsWindow && { thresholdDisabledReason: windowControl.windowDisabledReason
        ? 'composer.contextWindowNotReported' : 'composer.setContextWindowFirst' }),
      ...(windowTooSmall && { thresholdDisabledReason: 'composer.contextWindowTooSmall' }),
    };
    const key = contextThresholdKey(harness, model);
    const stored = (reading.value as SettingsMeta<'contextThresholds'>).value[key];
    const write = async (change: (existing: typeof stored) => typeof stored | undefined) => {
      const latest = appSettingsModel.peek('contextThresholds', host);
      if (latest.state !== 'value') throw new Error('Context thresholds are unavailable');
      const previous = (latest.value as SettingsMeta<'contextThresholds'>).value;
      const nextValue = change(previous[key]);
      if (nextValue?.tokens === previous[key]?.tokens) return false;
      const next = { ...previous };
      if (nextValue) next[key] = nextValue;
      else delete next[key];
      await writeAppSetting('contextThresholds', next, host);
      return true;
    };
    const tokens = stored && limit > 0 ? contextThresholdForWindow(stored, limit).tokens : stored?.tokens;
    return {
      ...windowControl,
      value: tokens != null && tokens >= minimum && (limit === 0 || tokens < limit) ? tokens : null,
      set: async (value) => {
        if (value !== null && (!Number.isSafeInteger(value) || value < minimum || (limit > 0 && value >= limit))) {
          throw new Error('Context threshold is out of range');
        }
        if (await write(() => value === null ? undefined : { tokens: value, ...(limit > 0 && { maximum: limit }) })) await apply?.(model);
      },
    };
  };
}
