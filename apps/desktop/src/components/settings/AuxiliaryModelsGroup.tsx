import { PhoneSheetHandle } from '@/mobile/PhoneSheetHandle';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Info, X } from '@/lib/icons';
import { IconButton } from '@/components/ui/IconButton';
import { Sheet } from '@/components/ui/Sheet';
import { platform } from '@/platform';
import { errorText } from '@renderer/features/settings/subscriptions/subscription-queries';
import { useReplica, type Reading } from '@/lib/replica';
import { RefreshFailed } from '@/components/ui/RefreshFailed';
import { Unknown } from '@/components/ui/Unknown';
import { customModels } from '@renderer/features/sessions/session-config/custom-models';
import { customModelOptionId } from '@gugu/session-core/models/custom-model';
import { autoReviewModelOptions, platformAutoReviewModelOptions, type AutoReviewModel } from '@gugu/session-core/models/auto-review-model';
import { platformModels } from '@/lib/agentModelReplicas';
import { followSettingsFocus } from './settings-focus';
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key';
import { SessionTitleModelRow } from '@renderer/features/settings/components/SessionSettingsRows';
import { SettingValue } from '@renderer/features/settings/components/SettingControls';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@renderer/lib/ui/select';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { SettingsGroup, SettingsNote, SettingsRow } from './SettingsPrimitives';
import { SettingsChoice } from './SettingsChoice';
import { useMobileShell } from '@/hooks/useMobileShell';
import { SettingsInfoTitle } from './SettingsInfoTitle';
import { useDevicePreferences, writeDevicePreferences } from '@/lib/devicePreferences';
import { chooseVoiceModel, voiceModels, type VoiceModelList } from '@/lib/voice/voice-models';

/** Naming and review run on a desktop host; voice input runs wherever the composer records, phones included. */
export function AuxiliaryModelsGroup() {
  return platform.capabilities.modelSettings ? <AvailableAuxiliaryModelsGroup /> : <VoiceOnlyAuxiliaryModelsGroup />;
}

/** The service read and offers no voice model: the voice row, and a group holding only that row, are not shown. */
const noVoiceModels = (list: Reading<VoiceModelList>) => list.state === 'value' && list.value.models.length === 0;

/** Without a desktop host only the voice row applies; the group note is about naming and review, so it is left out. */
function VoiceOnlyAuxiliaryModelsGroup() {
  const { translate } = useSessionMessages();
  if (noVoiceModels(useReplica(voiceModels, []))) return null;
  return <SettingsGroup className="gg-auxiliary-models" data-testid="settings-auxiliary-models" title={translate('customModels.auxiliaryTitle')}>
    <VoiceInputModelRow />
  </SettingsGroup>;
}

/**
 * The speech-to-text model: the service's list as given (names, taglines, order; the recommended one first), the pick kept
 * on this device like the voice input language. Never picked, or picked and since withdrawn: the recommended one, silently.
 * No voice offered here: no row.
 */
function VoiceInputModelRow() {
  const { translate } = useSessionMessages();
  const mobile = useMobileShell();
  const { t } = useTranslation();
  const [infoOpen, setInfoOpen] = useState(false);
  const infoTitleId = useId();
  const closeInfo = () => setInfoOpen(false);
  const list = useReplica(voiceModels, []);
  const picked = useDevicePreferences().voiceInputModel;
  if (noVoiceModels(list)) return null;
  const label = translate('customModels.voiceInput');
  const hint = translate('customModels.voiceInputHint');
  return <><SettingsRow data-testid="settings-voice-input-model"
    title={mobile ? label : <SettingsInfoTitle label={label} hint={hint} />}
    control={<><SettingValue reading={list} placeholder="h-8 w-[200px]">
      {(value) => {
        const { models } = value;
        const current = chooseVoiceModel(value, picked);
        const pick = (id: string) => writeDevicePreferences({ voiceInputModel: id });
        if (mobile) return <SettingsChoice id="settings-voice-input-model-choice" label={label} mobile value={current} onChange={pick}
          options={models.map(model => ({ value: model.id, label: model.name, detail: model.tagline }))} />;
        return <Select value={current} onValueChange={next => { if (typeof next === 'string') pick(next); }}>
          <SelectTrigger className="gg-auxiliary-model-select" data-testid="voice-input-model"><SelectValue>
            {models.find(model => model.id === current)?.name}
          </SelectValue></SelectTrigger>
          <SelectContent align="end">
            {models.map(model => <SelectItem key={model.id} value={model.id}>
              <span className="flex flex-col"><span>{model.name}</span>{model.tagline && <span className="text-xs text-muted-foreground">{model.tagline}</span>}</span>
            </SelectItem>)}
          </SelectContent>
        </Select>;
      }}
    </SettingValue>{mobile && <IconButton size="sm" className="gg-phone-settings-info-button" aria-label={label} data-testid="voice-input-info-open" onClick={() => setInfoOpen(true)}><Info /></IconButton>}</>} />
    {mobile && <Sheet open={infoOpen} onClose={closeInfo} mobileFitContent mobileViewportRoot dimNested focusFrame testId="voice-input-info-sheet" titleId={infoTitleId}>
      <div className="gg-phone-settings-info-grip">
        <PhoneSheetHandle onDismiss={closeInfo} />
      </div>
      <div className="gg-phone-settings-info-body">
        <div className="gg-phone-settings-info-head">
          <h2 id={infoTitleId}>{label}</h2>
          <IconButton size="md" aria-label={t('dialog.close')} data-testid="voice-input-info-close" onClick={closeInfo}><X /></IconButton>
        </div>
        <p>{hint}</p>
      </div>
    </Sheet>}
  </>;
}

const PLATFORM_PREFIX = 'platform:';
type ReviewerOption = { value: string; label: string; source: string; preference: NonNullable<AutoReviewModel> };

function sameReviewer(a: ReviewerOption['preference'], b: AutoReviewModel): boolean {
  if (!b || a.kind !== b.kind || a.modelId !== b.modelId) return false;
  return a.kind === 'platform' || (b.kind === 'custom' && a.connectionId === b.connectionId);
}

function AvailableAuxiliaryModelsGroup() {
  const { translate } = useSessionMessages();
  const [failure, setFailure] = useState('');
  const models = useReplica(customModels, [null]);
  const catalog = useReplica(platformModels, []);
  const reviewer = useAppSettingsKey('autoReviewModel');
  // Opened from a greyed Auto mode ("choose a review model"): bring this row into view and focus its picker.
  useEffect(() => followSettingsFocus('review-model', () => requestAnimationFrame(() => {
    const row = document.querySelector<HTMLElement>('[data-settings-anchor="review-model"]');
    row?.scrollIntoView({ block: 'center' });
    row?.querySelector<HTMLElement>('[data-testid="auto-review-model"]')?.focus();
  })), []);
  // A failed catalog offers only connection models; an unread catalog still shows the placeholder.
  const platformOptions: ReviewerOption[] | null = catalog.state === 'unknown' ? null
    : catalog.state === 'error' ? []
    : platformAutoReviewModelOptions(catalog.value).map(option => ({
      value: `${PLATFORM_PREFIX}${option.modelId}`, label: option.label, source: translate('customModels.reviewerPlatformSource'),
      preference: { kind: 'platform' as const, modelId: option.modelId },
    }));
  const options: ReviewerOption[] | null = models.state === 'value' && platformOptions !== null ? [
    ...platformOptions,
    ...autoReviewModelOptions(models.value).map(option => ({
      value: customModelOptionId(option), label: option.label, source: option.source,
      preference: { kind: 'custom' as const, connectionId: option.connectionId, modelId: option.modelId },
    })),
  ] : null;
  const preference = reviewer.settings.state === 'value' ? reviewer.settings.value.value : null;
  const selected = options?.find(option => sameReviewer(option.preference, preference));
  // A stored pick no longer listed (a removed connection, a model the catalog dropped) stays visible, named as such.
  const stale = preference && options && !selected;
  return <SettingsGroup className="gg-auxiliary-models" data-testid="settings-auxiliary-models"
    title={translate('customModels.auxiliaryTitle')} note={translate('customModels.auxiliaryDescription')}>
    <SessionTitleModelRow auxiliary />
    <SettingsRow data-settings-anchor="review-model" title={<SettingsInfoTitle label={translate('customModels.reviewerModel')} hint={translate('customModels.reviewerHint')} />}
      control={<SettingValue reading={reviewer.settings} placeholder="h-8 w-[200px]">
      {() => {
        if (options === null) return <Unknown className="h-8 w-[200px]" />;
        const current = selected?.value ?? (stale ? '__stale__' : '__default__');
        return <Select value={current} disabled={reviewer.isSaving}
          onValueChange={next => {
            if (next === '__stale__') return;
            const picked = next === '__default__' ? null : options.find(option => option.value === next)?.preference;
            if (picked === undefined) return;
            setFailure('');
            void reviewer.updateAsync(picked).catch(error => setFailure(errorText(error)));
          }}>
          <SelectTrigger className="gg-auxiliary-model-select" data-testid="auto-review-model"><SelectValue>
            {selected?.label ?? preference?.modelId ?? translate('customModels.defaultRecommended')}
          </SelectValue></SelectTrigger>
          <SelectContent align="end"><SelectItem value="__default__">{translate('customModels.defaultRecommended')}</SelectItem>
            {stale && <SelectItem value="__stale__" disabled>
              <span className="flex flex-col"><span>{preference.modelId}</span><span className="text-xs text-muted-foreground">{translate('customModels.reviewerStale')}</span></span>
            </SelectItem>}
            {options.map(option => <SelectItem key={option.value} value={option.value}>
              <span className="flex flex-col"><span>{option.label}</span><span className="text-xs text-muted-foreground">{option.source}</span></span>
            </SelectItem>)}
          </SelectContent>
        </Select>;
      }}
    </SettingValue>} />
    <VoiceInputModelRow />
    {failure && <SettingsNote tone="danger" role="alert">{failure}</SettingsNote>}
    {models.state !== 'unknown' && <RefreshFailed reading={models} />}
    {catalog.state !== 'unknown' && <RefreshFailed reading={catalog} />}
    {stale && <SettingsNote>{translate('customModels.reviewerUnavailable')}</SettingsNote>}
  </SettingsGroup>;
}
