import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { contextTierChoice } from '@gugu/session-core/models/context-threshold';
import { INPUT_LIMITS, OUTPUT_LIMITS, capMaxContext, contextPresets, formatListedWindow, formatTokenLimit, leftForSave, maxContextOf, parseTokenLimit, type LimitKey } from './token-limits';
import { CUSTOM_MODEL_EFFORT_LEVELS, customModelAcceptsImages, customModelCatalogLevels, customModelThinks, type CustomModelEffortLevel, type CustomModelEntry } from '@gugu/session-core/models/custom-model';
import { Combobox, ComboboxChip, ComboboxChips, ComboboxChipsInput, ComboboxContent, ComboboxEmpty, ComboboxItem, ComboboxList, useComboboxAnchor } from '@renderer/lib/ui/combobox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@renderer/lib/ui/select';
import { Checkbox } from '@renderer/lib/ui/checkbox';
import { Input } from '@renderer/lib/ui/input';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { ModelList } from '@renderer/features/settings/subscriptions/ConnectionModelPicker';

type ModelSettings = Partial<Omit<CustomModelEntry, 'id'>>;
type ModelSettingsUpdate = (entry: ModelSettings | undefined) => ModelSettings;

type SearchMatch = readonly [rank: number, position: number];
const compareMatches = ([rank, position]: SearchMatch, [otherRank, otherPosition]: SearchMatch) =>
  rank - otherRank || position - otherPosition;

function searchMatch(name: string, needle: string): SearchMatch | undefined {
  const text = name.toLowerCase();
  let index = text.indexOf(needle);
  if (index < 0) return;
  if (index === 0) return [0, 0];
  // Any word-boundary match outranks a substring, even if there was an earlier match inside a word.
  const substring = index;
  while (index > 0) {
    if (!/[\p{L}\p{N}]$/u.test(text.slice(0, index))) return [1, index];
    index = text.indexOf(needle, index + 1);
  }
  return [2, substring];
}

function matchingModelIds(ids: string[], needle: string, label: (id: string) => string): string[] {
  if (!needle) return ids;
  const matches = ids.flatMap(id => {
    const idMatch = searchMatch(id, needle);
    const display = label(id);
    const labelMatch = display === id ? undefined : searchMatch(display, needle);
    const best = idMatch && labelMatch && compareMatches(labelMatch, idMatch) < 0 ? labelMatch : idMatch ?? labelMatch;
    return best ? [{ id, best }] : [];
  });
  return matches.sort((a, b) => compareMatches(a.best, b.best)).map(({ id }) => id);
}

function ModelCatalogPicker({ ids, value, onChange, entries, labelId, statusId, empty }: {
  ids: string[];
  value: string[];
  onChange: (ids: string[]) => void;
  entries?: ReadonlyMap<string, CustomModelEntry>;
  labelId?: string;
  statusId?: string;
  empty?: string;
}) {
  const { translate } = useSessionMessages();
  const anchor = useComboboxAnchor();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelClose = () => clearTimeout(closeTimer.current);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const scheduleClose = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    cancelClose();
    // Allow the pointer to cross the gap between the field and the portaled list.
    closeTimer.current = setTimeout(() => setOpen(false), 180);
  };
  const needle = query.trim().toLowerCase();
  const label = (id: string) => entries?.get(id)?.label || id;
  const shown = matchingModelIds(ids, needle, label);
  const searchLabel = translate('subscriptions.connections.modelsSearch');

  return <Combobox<string, true> multiple openOnInputClick={false} items={ids} filteredItems={shown} value={value} open={open}
    inputValue={query} onInputValueChange={setQuery} onOpenChange={setOpen}
    onValueChange={next => { onChange(next); setQuery(''); }}>
    <ComboboxChips ref={anchor} data-testid="custom-model-picker" className="gg-model-picker max-h-32 gap-y-1 overflow-y-auto"
      onPointerEnter={cancelClose} onPointerLeave={scheduleClose}>
      {value.map(id => <ComboboxChip key={id} className="max-w-full"
        removeLabel={translate('customModels.removeSelection', { model: label(id) })}>
        <span className="min-w-0 truncate" title={id}>{label(id)}</span>
      </ComboboxChip>)}
      <ComboboxChipsInput aria-label={searchLabel} aria-describedby={statusId}
        aria-labelledby={labelId} placeholder={value.length ? '' : searchLabel}
        onClick={event => {
          event.currentTarget.focus();
          cancelClose();
          if (ids.length || empty) setOpen(true);
        }}
        onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }} />
    </ComboboxChips>
    <ComboboxContent anchor={anchor} initialFocus={false} onPointerEnter={cancelClose} onPointerLeave={scheduleClose}>
      <ComboboxEmpty className="px-3 py-2">{empty ?? translate('subscriptions.connections.modelsNoMatch')}</ComboboxEmpty>
      <ComboboxList aria-label={translate('subscriptions.connections.models')}>
        {(id: string) => (
          <ComboboxItem key={id} value={id} className="data-selected:bg-transparent data-selected:data-highlighted:bg-row-hover">
            <span className="truncate" title={id}>{label(id)}</span>
          </ComboboxItem>
        )}
      </ComboboxList>
    </ComboboxContent>
  </Combobox>;
}

export function CustomModelCatalog({ list, available, enabled, entries, onChange, allowManual }: {
  list: ModelList;
  available: string[];
  enabled: string[];
  entries: ReadonlyMap<string, CustomModelEntry>;
  onChange: (ids: string[]) => void;
  allowManual: boolean;
}) {
  const { translate } = useSessionMessages();
  const labelId = useId();
  const [manualModel, setManualModel] = useState('');
  const ids = [...new Set([...available, ...enabled, ...entries.keys()])];
  // Every model the address lists, after the ones already on, in the list's order.
  const missing = available.filter(id => !enabled.includes(id));
  const missingList = list.kind === 'unlisted' || list.kind === 'failed';
  const loading = list.kind === 'reading' && !available.length;
  const status = loading ? 'subscriptions.connections.modelsReading'
    : missingList ? available.length ? 'customModels.catalogKept' : 'customModels.catalogMissing'
    : ids.length === 0 && !allowManual ? 'subscriptions.connections.modelsWaiting' : null;
  const empty = loading ? translate('subscriptions.connections.modelsReading') : undefined;
  const statusId = status ? `${labelId}-status` : undefined;

  // Where one model's form has its Model name field, spaced the same way.
  return <div className="gg-model-field gg-model-field-spaced">
    <div className="flex flex-wrap items-center gap-2">
      <span id={labelId} className="gg-model-field-label">{translate('subscriptions.connections.models')}</span>
      {status && <span id={statusId} role="status" className="text-[length:var(--font-caption)]">{translate(status)}</span>}
      {available.length > 0 && <Button type="button" variant="ghost" size="sm" className="ms-auto" data-testid="custom-model-add-all"
        disabled={!missing.length} onClick={() => onChange([...enabled, ...missing])}>{translate('customModels.addAllListed')}</Button>}
    </div>
    {/* With no list and nothing chosen there is nothing to search; the name is typed in the field below. */}
    {!(missingList && !ids.length) && <ModelCatalogPicker ids={ids} value={enabled} onChange={onChange} entries={entries} labelId={labelId} statusId={statusId} empty={empty} />}
    {allowManual && <div className="flex items-center gap-2">
      <Input aria-label={translate('customModels.modelName')} placeholder={translate('customModels.modelNamePlaceholder')} value={manualModel}
        maxLength={200} onChange={event => setManualModel(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }} />
      <Button type="button" variant="outline" size="sm" disabled={!manualModel.trim() || enabled.includes(manualModel.trim())}
        onClick={() => { onChange([...enabled, manualModel.trim()]); setManualModel(''); }}>{translate('customModels.add')}</Button>
    </div>}
  </div>;
}

/** The same three token fields edit a single model or the selected catalog models. */
export function ModelTokenLimits({ input, field, choose, settle, adjusted, catalog, hint }: {
  input: number | undefined;
  /** `listed`: the window the provider's list states, which an empty input limit runs with. */
  field: (key: LimitKey) => { value: number | undefined; text: string; placeholder?: string; listed?: number };
  choose: (key: LimitKey, text: string, value: number | undefined | null) => void;
  settle: (input?: number) => void;
  adjusted?: string;
  catalog?: boolean;
  hint?: string;
}) {
  const { translate } = useSessionMessages();
  const labels = { contextWindow: 'customModels.inputLimit', maxOutput: 'customModels.outputLimit', maxContext: 'customModels.maxContext' } as const;
  const description = (key: LimitKey) => {
    if (key === 'contextWindow') return translate('customModels.inputLimitHint');
    if (key === 'maxContext') return input
      ? translate('customModels.maxContextHintCapped', { limit: formatTokenLimit(input) })
      : translate('customModels.maxContextHint');
  };
  const limitField = (key: LimitKey, presets: readonly (readonly [string, number])[]) => {
    const { value, text, listed, placeholder = listed ? translate('customModels.limitListed', { value: formatListedWindow(listed) }) : translate('customModels.limitDefault') } = field(key);
    const help = description(key);
    return <label className="gg-model-field">
      <span className="gg-model-field-label">{translate(labels[key])}</span>
      <Input type="text" inputMode="numeric" spellCheck={false} data-testid={`custom-model-${key}`} value={text}
        aria-invalid={parseTokenLimit(text) === null ? true : undefined} placeholder={placeholder}
        onChange={event => choose(key, event.target.value, parseTokenLimit(event.target.value))}
        onBlur={key === 'maxOutput' ? undefined : event => { if (!leftForSave(event)) settle(); }} />
      <span className={catalog ? 'gg-model-limit-presets flex-wrap' : 'gg-model-limit-presets'}>
        {presets.map(([label, tokens]) => <Button key={tokens} type="button" size="sm" variant="ghost" aria-pressed={value === tokens}
          onClick={() => { choose(key, label, tokens); if (key === 'contextWindow') settle(tokens); }}>{label}</Button>)}
      </span>
      {help && <span className="gg-model-hint">{help}</span>}
      {key === 'maxContext' && adjusted && <span className="gg-model-hint" data-tone="warning" data-testid="custom-model-maxContext-adjusted">
        {translate('customModels.maxContextAdjusted', { limit: adjusted })}</span>}
      {key === 'maxContext' && hint && <span className="gg-model-hint">{hint}</span>}
    </label>;
  };
  return <>
    <div className="gg-model-limits">{limitField('contextWindow', INPUT_LIMITS)}{limitField('maxOutput', OUTPUT_LIMITS)}</div>
    <div className="gg-model-limits">{limitField('maxContext', contextPresets(input))}</div>
  </>;
}

export function CatalogModelFields({ entries, windows, onChange, fastSupported, persistentSupported, limitDrafts, onLimitDraft }: {
  entries: readonly (ModelSettings | undefined)[];
  /** The stated window of each of those models, in the same order. */
  windows: readonly (number | undefined)[];
  /** Fast is a request field of the OpenAI protocols: off and disabled when the address speaks neither (as in one model's form). */
  fastSupported: boolean;
  /** As `fastSupported`, for Persistent; absent = not offered on that computer. */
  persistentSupported: boolean | undefined;
  onChange: (patch: ModelSettings | ModelSettingsUpdate) => void;
  /** What the person has typed into a limit field, until it is saved; the dialog refuses to save one it cannot read. */
  limitDrafts: Partial<Record<LimitKey, string>>;
  /** No text: the field shows the models' saved value again. */
  onLimitDraft: (key: LimitKey, text: string | undefined) => void;
}) {
  const { translate } = useSessionMessages();
  const effortLabelId = useId();
  // The max contexts the form lowered to their input limits, said beside the field until the person edits a limit again.
  const [adjusted, setAdjusted] = useState<number[]>([]);
  const mixed = translate('customModels.mixedValues');
  const sameValue = <T,>(read: (entry: ModelSettings | undefined) => T) => {
    const first = read(entries[0]);
    const differs = entries.some(entry => read(entry) !== first);
    return { value: differs ? undefined : first, differs };
  };
  const thinking = sameValue(customModelThinks);
  const levelsOf = (entry: ModelSettings | undefined) => entry?.efforts ?? customModelCatalogLevels(entry?.effortCatalog);
  const levels = CUSTOM_MODEL_EFFORT_LEVELS.map(level => ({ level, ...sameValue(entry => levelsOf(entry).includes(level)) }));
  const defaultEffort = sameValue(entry => {
    const value = entry?.defaultEffort;
    return value && levelsOf(entry).includes(value) ? value : undefined;
  });
  const effortLabel = (level?: CustomModelEffortLevel) => translate(level ? `customModels.effort.${level}` : 'customModels.effortAuto');
  const checkbox = (label: string, { value, differs }: { value?: boolean; differs: boolean }, onCheckedChange: (checked: boolean) => void) => (
    <label className="gg-model-check"><Checkbox checked={value ?? false} indeterminate={differs} onCheckedChange={onCheckedChange} />{label}</label>
  );
  // The same three limits as one model's form (gugu#4015): 「最大上下文」 sets the context lengths the menu offers.
  const applyLimit = (key: LimitKey, value: number | undefined) => onChange(key !== 'maxContext' ? { [key]: value } : value
    ? contextTierChoice(value) : { contextLengths: undefined, defaultContextLength: undefined });
  // As one model's form: a settled input limit (field left, preset pressed) lowers each model's max context to it.
  const settle = (input?: number) => {
    const lowered = entries.flatMap(entry => {
      const max = maxContextOf(entry);
      const capped = capMaxContext(max, input ?? entry?.contextWindow);
      return capped === max ? [] : [capped!];
    });
    if (!lowered.length) return;
    onChange(entry => {
      const max = maxContextOf(entry);
      const capped = capMaxContext(max, input ?? entry?.contextWindow);
      return capped === max ? {} : contextTierChoice(capped!);
    });
    onLimitDraft('maxContext', undefined);
    setAdjusted([...new Set(lowered)].sort((a, b) => a - b));
  };
  const choose = (key: LimitKey, text: string, parsed: number | undefined | null) => {
    onLimitDraft(key, text);
    if (parsed !== null) applyLimit(key, parsed);
    if (key !== 'maxOutput') setAdjusted([]);
  };
  const field = (key: LimitKey) => {
    const { value, differs } = sameValue(entry => key === 'maxContext' ? maxContextOf(entry) : entry?.[key]);
    // Named only when every model these fields apply to states the same one.
    const listed = key === 'contextWindow' && windows.every(window => window === windows[0]) ? windows[0] : undefined;
    return { value, text: limitDrafts[key] ?? formatTokenLimit(value), listed, placeholder: differs && limitDrafts[key] === undefined ? mixed : undefined };
  };

  return <>
    <div className="gg-model-checks">
      {checkbox(translate('customModels.toolCall'), sameValue(entry => entry?.toolCall ?? true), toolCall => onChange({ toolCall }))}
      {checkbox(translate('customModels.image'), sameValue(customModelAcceptsImages), image => onChange({ image }))}
      {checkbox(translate('customModels.thinking'), thinking, next => onChange({ thinking: next }))}
      {thinking.value !== false && checkbox(translate('customModels.thinkingOnly'), sameValue(entry => entry?.thinkingOnly ?? false), thinkingOnly => onChange({ thinkingOnly }))}
      {thinking.value !== false && checkbox(translate('customModels.thinkingOptional'), sameValue(entry => entry?.thinkingOptional ?? true), thinkingOptional => onChange({ thinkingOptional }))}
      {(({ value, differs }) => <label className="gg-model-check" data-testid="custom-model-fast" data-disabled={fastSupported ? undefined : ''}>
        <Checkbox checked={fastSupported && (value ?? false)} indeterminate={fastSupported && differs} disabled={!fastSupported}
          onCheckedChange={fast => onChange({ fast })} />{translate('customModels.fast')}</label>)(sameValue(entry => entry?.fast ?? false))}
    </div>
    {thinking.value !== false && <div className="gg-model-thinking" data-testid="custom-model-thinking-levels">
      {/* As one model's form says it: no level checked on any of them means a thinking switch without a level choice. */}
      {levels.every(({ value }) => value === false) && entries.every(entry => !entry?.persistent) && <p className="gg-model-hint" data-testid="custom-model-effort-hint">{translate('customModels.effortHint')}</p>}
      <div className="gg-model-field">
        <span id={effortLabelId} className="gg-model-field-label">{translate('customModels.defaultEffort')}</span>
        <Select value={defaultEffort.differs ? null : defaultEffort.value ?? 'auto'} onValueChange={value => {
          if (!value) return;
          const level = CUSTOM_MODEL_EFFORT_LEVELS.find(candidate => candidate === value);
          if (!level) {
            onChange({ defaultEffort: undefined });
            return;
          }
          onChange(entry => {
            const previous = levelsOf(entry);
            return {
              defaultEffort: level,
              efforts: CUSTOM_MODEL_EFFORT_LEVELS.filter(candidate => candidate === level || previous.includes(candidate)),
            };
          });
        }}>
          <SelectTrigger aria-labelledby={effortLabelId} className="w-full"><SelectValue>{defaultEffort.differs ? mixed : effortLabel(defaultEffort.value)}</SelectValue></SelectTrigger>
          <SelectContent alignItemWithTrigger={false} align="start">
            <SelectItem value="auto">{effortLabel()}</SelectItem>
            {CUSTOM_MODEL_EFFORT_LEVELS.map(level => <SelectItem key={level} value={level}>{effortLabel(level)}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <fieldset className="gg-model-field">
        <legend className="gg-model-field-label">{translate('customModels.supportedEfforts')}</legend>
        <div className="gg-model-levels mt-2">
          {levels.map(({ level, value, differs }) => <div key={level}>{checkbox(effortLabel(level), { value, differs }, checked => {
            onChange(entry => {
              const previous = levelsOf(entry);
              const next = CUSTOM_MODEL_EFFORT_LEVELS.filter(id => id === level ? checked : previous.includes(id));
              const selected = entry?.defaultEffort;
              return { efforts: next, defaultEffort: selected && next.includes(selected) ? selected : undefined };
            });
          })}</div>)}
          {persistentSupported !== undefined && (({ value, differs }) => <div><label className="gg-model-check" data-testid="custom-model-effort-persistent" data-disabled={persistentSupported ? undefined : ''}>
            <Checkbox checked={persistentSupported && (value ?? false)} indeterminate={persistentSupported && differs} disabled={!persistentSupported}
              onCheckedChange={persistent => onChange({ persistent })} />{translate('customModels.effort.persistent')}</label></div>)(sameValue(entry => entry?.persistent ?? false))}
        </div>
      </fieldset>
    </div>}
    <ModelTokenLimits catalog input={sameValue(entry => entry?.contextWindow).value}
      field={field} choose={choose} settle={settle} adjusted={adjusted.map(formatTokenLimit).join(' / ')} />
  </>;
}
