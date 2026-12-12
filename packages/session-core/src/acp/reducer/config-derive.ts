/**
 * Pure derivation of SessionConfigState groups from a raw ACP SessionConfigOption array.
 *
 * The ACP SDK passes config options as a flat array, each tagged with a `category`
 * string and a `type`. This module maps the known categories to first-class typed
 * groups in SessionConfigState. Other provider-specific categories remain extension points.
 *
 * Stateless and side-effect-free; safe to call on every config_option_update.
 */

import type { SessionConfigOption } from '@agentclientprotocol/sdk';
import type { EffortOption, ModeOption, ModelChoice, SessionConfigState } from '../models/config';
import { flattenSelectOptions } from '../models/select-options';

/** Shape of a single ACP option entry within a select-type config option. */
type RawOption = { value: string; name: string; description?: string | null; _meta?: Record<string, unknown> | null };

function toEffortOption(raw: RawOption): EffortOption {
  const opt: EffortOption = { id: raw.value, name: raw.name };
  if (raw.description) opt.description = raw.description;
  return opt;
}

function toModeOption(raw: RawOption): ModeOption {
  const opt: ModeOption = { id: raw.value, name: raw.name };
  if (raw._meta?.['gugu:auto-review-disabled'] === true) opt.disabled = true;
  if (raw._meta?.['gugu:auto-review-haiku'] === true) opt.reviewByHaiku = true;
  const reviewer = raw._meta?.['gugu:auto-reviewer'] as { label?: unknown; kind?: unknown } | undefined;
  if (reviewer && typeof reviewer.label === 'string' && (reviewer.kind === 'platform' || reviewer.kind === 'connection')) {
    opt.reviewer = { label: reviewer.label, kind: reviewer.kind };
  }
  if (raw.description) opt.description = raw.description;
  // A disabled Auto mode says why (a message key), in place of the producer's own description.
  const reason = raw._meta?.['gugu:auto-review-reason'];
  if (opt.disabled && typeof reason === 'string') opt.description = reason;
  return opt;
}

function toModelChoice(raw: RawOption): ModelChoice {
  const opt: ModelChoice = { id: raw.value, name: raw.name };
  if (raw.description) opt.description = raw.description;
  if (raw._meta?.['gugu:fast-supported'] === true) opt.features = { fastSupported: true };
  return opt;
}

/**
 * Map a raw `SessionConfigOption[]` to the typed groups of
 * SessionConfigState: modelOptions, efforts, modeOptions, fastMode.
 *
 * Category mapping:
 *   'model'         → modelOptions   (model selector)
 *   'thought_level' → efforts        (Claude effort / Codex reasoning effort)
 *   'mode'          → modeOptions    (permission mode)
 *
 * `configId` preserves the provider-owned ACP config option id, `selected` is taken from
 * `currentValue`, and `available` is the full options list.
 * Returns partial — only groups present in `options` are set; others stay null.
 * The runtime merges this partial into the existing SessionConfigState.
 */
/**
 * The thinking-depth and permission options, wherever a provider files them. ACP names the depth category
 * `thought_level`; a provider may spell it `thinking_level`, or file its option under another category and declare that
 * option's id instead (`liveSettings.effort.configId`). `mode` is the permission option unless the provider declares
 * another one (`liveSettings.permission.configId`): its modes are then ways of working, not permission tiers.
 * Normalising here keeps one notion of each for the catalog probe, the live session and the setting it sends.
 */
export function withDeclaredCategories<T extends { id?: unknown; category?: unknown }>(
  options: readonly T[],
  declared: { effort?: { configId?: string }; permission?: { configId?: string } } | undefined,
): T[] {
  const { effort, permission } = declared ?? {};
  return options.map((option) => {
    if (permission?.configId && option.id === permission.configId) return { ...option, category: 'mode' };
    if (permission?.configId && option.category === 'mode') return { ...option, category: 'other' };
    return option.category === 'thinking_level' || (effort?.configId && option.id === effort.configId)
      ? { ...option, category: 'thought_level' }
      : option;
  });
}

export function deriveConfigGroups(
  options: ReadonlyArray<SessionConfigOption>
): Pick<SessionConfigState, 'modelOptions' | 'efforts' | 'modeOptions' | 'fastMode'> {
  let modelOptions: SessionConfigState['modelOptions'] = null;
  let efforts: SessionConfigState['efforts'] = null;
  let fastMode: SessionConfigState['fastMode'] = null;
  let modeOptions: SessionConfigState['modeOptions'] = null;

  for (const opt of options) {
    if (opt.type !== 'select') continue;
    const rawSelected = (opt as unknown as { currentValue?: string }).currentValue ?? null;
    const rawOptions = flattenSelectOptions(opt.options);

    switch (opt.category) {
      case 'model_config':
        // Both verified bridges expose this exact native id, using on/off select values.
        if (opt.id === 'fast' && rawOptions.some((item) => item.value === 'on')
          && rawOptions.some((item) => item.value === 'off')) {
          fastMode = { configId: opt.id, selected: rawSelected, available: rawOptions.map(toEffortOption) };
        }
        break;
      case 'model':
        modelOptions = {
          configId: opt.id,
          selected: rawSelected,
          available: rawOptions.map(toModelChoice),
        };
        break;
      case 'thought_level':
      case 'thinking_level':
        efforts = {
          configId: opt.id,
          selected: rawSelected,
          available: rawOptions.map(toEffortOption),
        };
        break;
      case 'mode':
        modeOptions = {
          configId: opt.id,
          selected: rawSelected,
          available: rawOptions.map(toModeOption),
        };
        break;
      // Other categories are provider extension points.
    }
  }

  return { modelOptions, efforts, modeOptions, fastMode };
}
