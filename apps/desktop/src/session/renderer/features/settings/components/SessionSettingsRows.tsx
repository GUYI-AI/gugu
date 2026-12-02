import React from 'react';
import { Unknown } from '@/components/ui/Unknown';
import { replica, useReplica, type Reading } from '@/lib/replica';
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key';
import { invokeOnMachine } from '@renderer/lib/ipc';
import { Input } from '@renderer/lib/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@renderer/lib/ui/select';
import {
  parseSessionTitleModelOptions,
  SESSION_TITLE_DEFAULT_MODEL,
  SESSION_TITLE_INSTRUCTIONS_MAX,
  SESSION_TITLE_MODELS_CHANNEL,
} from '@shared/core/sessions/session-title-namer';
import { DEFAULT_SESSION_AUTO_APPROVE } from '@shared/core/sessions/default-session-autonomy';
import { InfoTooltip } from '@renderer/lib/ui/info-tooltip';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { DeviceSettingsNotice } from './DeviceSettingsScope';
import { ResetToDefaultButton } from './ResetToDefaultButton';
import { SettingSwitch, SettingValue } from './SettingControls';
import { SettingsRow } from '@/components/settings/SettingsPrimitives';

export const AutoGenerateSessionNamesRow: React.FC = () => {
  const sessions = useAppSettingsKey('sessions');
  const { translate } = useSessionMessages();
  return (
    <SettingsRow
      title={translate('taskDefaults.autoGenerateName')}
      control={<SettingSwitch api={sessions} field="autoGenerateName" resetLabel={translate('reset.on')} />}
    />
  );
};

/** Select 的值不能是 null:「不起名」用一个不会撞上模型 id 的哨兵。 */
const TITLE_MODEL_OFF = '__off__';

/**
 * #7337 候选:这个账号此刻在 Chat Completions 上能用的在售模型(档位不够的也列出来)。问的是 model-access,
 * 所以跟账号走、跨重启留一份;取不到(没登录、断网、没有宿主)就是读失败,下拉里只剩当前选的那个与「不起名」。
 */
const sessionTitleModels = replica({
  name: 'sessionTitleModels',
  scope: 'account',
  networkMode: 'always',
  // async 包一层:没有宿主时 invoke 是**同步**抛的(浏览器测试、宿主还没接上),要让它也落进读失败。
  read: async () => parseSessionTitleModelOptions(await invokeOnMachine(null, SESSION_TITLE_MODELS_CHANNEL)),
  fresh: 10 * 60_000,
  persist: { maxBytes: 4096, maxEntries: 1 },
});

function presentTitleModelCatalog(
  catalog: Reading<ReturnType<typeof parseSessionTitleModelOptions>>,
  translate: ReturnType<typeof useSessionMessages>['translate'],
) {
  // Selectable models come first; each group keeps its catalog order.
  const ordered = catalog.state === 'value'
    ? [...catalog.value.filter((option) => !option.requiresMembership), ...catalog.value.filter((option) => option.requiresMembership)]
    : null;

  function labelOf(value: string): React.ReactNode {
    if (value === TITLE_MODEL_OFF) return translate('taskDefaults.titleModelOff');
    if (ordered !== null) return ordered.find((option) => option.id === value)?.displayName ?? value;
    return catalog.state === 'unknown' ? <Unknown className="w-24" /> : value;
  }

  function optionsFor(current: string | null | undefined) {
    const own = current ? [{ id: current, requiresMembership: false }] : [];
    if (ordered === null) return own;
    if (current && !ordered.some((option) => option.id === current)) return [...own, ...ordered];
    return ordered;
  }

  const defaultModel = SESSION_TITLE_DEFAULT_MODEL;
  const defaultLabel = ordered !== null
    ? ordered.find((option) => option.id === defaultModel)?.displayName ?? defaultModel
    : catalog.state === 'error' ? defaultModel : undefined;
  return { labelOf, optionsFor, defaultLabel };
}

/**
 * #7337 用哪个平台模型给新会话起名(按积分计费);「不起名」= 标题留在 harness 起的名或第一句话上。
 * 档位不够的列出来但不能选。
 */
export const SessionTitleModelRow: React.FC<{ auxiliary?: boolean }> = ({ auxiliary = false }) => {
  const sessions = useAppSettingsKey('sessions');
  const catalog = useReplica(sessionTitleModels, []);
  const { translate } = useSessionMessages();
  const { labelOf, optionsFor, defaultLabel } = presentTitleModelCatalog(catalog, translate);

  return (
    <SettingsRow
      title={auxiliary ? <span className="flex items-center gap-2">{translate('customModels.sessionNaming')}<InfoTooltip label={translate('customModels.sessionNaming')} content={translate('customModels.auxiliaryFallback')} /></span> : translate('taskDefaults.titleModel')}
      description={auxiliary ? undefined : translate('taskDefaults.titleModelDescription')}
      control={
        <SettingValue reading={sessions.settings} placeholder="h-8 w-[252px]">
          {({ value }) => {
            const current = value.titleModel;
            const listed = optionsFor(current);
            const isRecommended = auxiliary && current === SESSION_TITLE_DEFAULT_MODEL;
            return (
              <>
                {!auxiliary && <ResetToDefaultButton
                  visible={sessions.isFieldOverridden('titleModel')}
                  defaultLabel={defaultLabel}
                  onReset={() => sessions.resetField('titleModel')}
                  disabled={sessions.isSaving}
                />}
                <Select
                  value={isRecommended ? '__recommended__' : current ?? TITLE_MODEL_OFF}
                  onValueChange={next => { if (next === '__recommended__') sessions.resetField('titleModel'); else sessions.update({ titleModel: next === TITLE_MODEL_OFF ? null : String(next) }) }}
                  disabled={sessions.isSaving}
                >
                  <SelectTrigger className={auxiliary ? "gg-auxiliary-model-select" : "w-[220px] shrink-0 gap-2"}>
                    <SelectValue>{isRecommended ? translate('customModels.defaultRecommended') : labelOf(current ?? TITLE_MODEL_OFF)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent align="end" className="min-w-max">
                    {auxiliary && <SelectItem value="__recommended__">{translate('customModels.defaultRecommended')}</SelectItem>}
                    {listed.map((option) => (
                      <SelectItem key={option.id} value={option.id} disabled={option.requiresMembership}>
                        <span className="flex items-center gap-2">
                          {labelOf(option.id)}
                          {option.requiresMembership ? (
                            <span className="text-xs text-muted-foreground">{translate('taskDefaults.titleModelMembership')}</span>
                          ) : null}
                        </span>
                      </SelectItem>
                    ))}
                    {catalog.state === 'unknown' ? <Unknown className="m-2 w-24" /> : catalog.state === 'error' ? (
                      <div className="p-2 text-sm text-muted-foreground">{translate('taskDefaults.titleModelsLoadFailed')}</div>
                    ) : null}
                    <SelectItem value={TITLE_MODEL_OFF}>{translate('taskDefaults.titleModelOff')}</SelectItem>
                  </SelectContent>
                </Select>
              </>
            );
          }}
        </SettingValue>
      }
    />
  );
};

/**
 * #7337 起名时追加给模型的风格要求(owner 选 A:只开放追加,不开放整段提示词)。失焦才存,❌ 每敲一个字写一次设置;
 * 选了「不起名」时这一行不可用。
 */
export const SessionTitleInstructionsRow: React.FC = () => {
  const sessions = useAppSettingsKey('sessions');
  const { translate } = useSessionMessages();

  return (
    <SettingsRow
      title={translate('taskDefaults.titleInstructions')}
      description={translate('taskDefaults.titleInstructionsDescription')}
      control={
        <SettingValue reading={sessions.settings} placeholder="h-8 w-[252px]">
          {({ value }) => (
            <>
              <ResetToDefaultButton
                visible={sessions.isFieldOverridden('titleInstructions')}
                defaultLabel={translate('taskDefaults.titleInstructionsEmpty')}
                onReset={() => sessions.resetField('titleInstructions')}
                disabled={sessions.isSaving}
              />
              <Input
                key={value.titleInstructions}
                defaultValue={value.titleInstructions}
                maxLength={SESSION_TITLE_INSTRUCTIONS_MAX}
                placeholder={translate('taskDefaults.titleInstructionsPlaceholder')}
                aria-label={translate('taskDefaults.titleInstructions')}
                onBlur={(event) => {
                  const next = event.currentTarget.value.trim();
                  if (next !== value.titleInstructions) sessions.update({ titleInstructions: next });
                }}
                disabled={sessions.isSaving || value.titleModel === null}
                className="w-[220px] shrink-0"
              />
            </>
          )}
        </SettingValue>
      }
    />
  );
};

export const AutoApproveByDefaultRow: React.FC = () => {
  const sessions = useAppSettingsKey('sessions');
  const { translate } = useSessionMessages();
  return (
    <SettingsRow
      title={translate('taskDefaults.autoApprove')}
      description={translate('taskDefaults.autoApproveDescription')}
      control={
        <SettingSwitch
          api={sessions}
          field="autoApproveByDefault"
          resetLabel={translate(DEFAULT_SESSION_AUTO_APPROVE ? 'reset.on' : 'reset.off')}
        />
      }
    />
  );
};

export const AutoTrustWorktreesRow: React.FC = () => {
  const sessions = useAppSettingsKey('sessions');
  const { translate } = useSessionMessages();
  return (
    <SettingsRow
      title={
        <div className="flex items-center gap-1.5">
          {translate('taskDefaults.autoTrustWorktrees')}
          <InfoTooltip
            label={translate('taskDefaults.autoTrustWorktreesInfoLabel')}
            content={translate('taskDefaults.autoTrustWorktreesInfo')}
          />
        </div>
      }
      description={translate('taskDefaults.autoTrustWorktreesDescription')}
      control={<SettingSwitch api={sessions} field="autoTrustWorktrees" resetLabel={translate('reset.on')} />}
    />
  );
};

export const PreserveSessionNameCapitalizationRow: React.FC = () => {
  const sessions = useAppSettingsKey('sessions');
  const { translate } = useSessionMessages();
  return (
    <SettingsRow
      title={translate('taskDefaults.preserveCapitalization')}
      description={translate('taskDefaults.preserveCapitalizationDescription')}
      control={<SettingSwitch api={sessions} field="preserveNameCapitalization" resetLabel={translate('reset.off')} />}
    />
  );
};

/** #3005 Claude Code 会话离开时赶在提示缓存过期前压缩;关掉对在跑的会话立即生效。 */
export const IdleCompactionRow: React.FC = () => {
  const sessions = useAppSettingsKey('sessions');
  const { translate } = useSessionMessages();
  return (
    <SettingsRow
      title={translate('taskDefaults.idleCompaction')}
      description={translate('taskDefaults.idleCompactionDescription')}
      control={<SettingSwitch api={sessions} field="idleCompaction" resetLabel={translate('reset.on')} />}
    />
  );
};

export const EnableTmuxRow: React.FC = () => {
  const project = useAppSettingsKey('project');
  const { translate } = useSessionMessages();
  return (
    <>
      <SettingsRow
        title={translate('taskDefaults.enableTmux')}
        description={translate('taskDefaults.enableTmuxDescription')}
        control={<SettingSwitch api={project} field="tmuxByDefault" resetLabel={translate('reset.off')} />}
      />
      <DeviceSettingsNotice
        error={project.settings.state === 'error' ? project.settings.error : null}
        hasData={project.settings.state === 'value'}
      />
    </>
  );
};
