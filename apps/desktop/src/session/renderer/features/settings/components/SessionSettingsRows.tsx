import { refreshFailure } from '@/lib/replica';
import React from 'react';
import { SettingsInfoTitle } from '@/components/settings/SettingsInfoTitle';
import { Unknown } from '@/components/ui/Unknown';
import { replica, useReplica } from '@/lib/replica';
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
import { SESSION_STATUS_DEFAULT_MODEL } from '@shared/core/sessions/session-status-line';
import { InfoTooltip } from '@renderer/lib/ui/info-tooltip';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { DeviceSettingsNotice } from './DeviceSettingsScope';
import { ResetToDefaultButton } from './ResetToDefaultButton';
import { SettingSwitch, SettingValue } from './SettingControls';
import { SettingsRow } from '@/components/settings/SettingsPrimitives';
import { useAccountCanPurchase } from '@/lib/billing/purchaseFact';

export const AutoGenerateSessionNamesRow: React.FC = () => {
  const sessions = useAppSettingsKey('sessions');
  const { translate } = useSessionMessages();
  return (
    <SettingsRow
      title={translate('sessionDefaults.autoGenerateName')}
      control={<SettingSwitch api={sessions} field="autoGenerateName" resetLabel={translate('reset.on')} />}
    />
  );
};

/** Select 的值不能是 null:「不用模型」用一个不会撞上模型 id 的哨兵。 */
const MODEL_OFF = '__off__';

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

/** 一项「用哪个平台模型」的设置(按积分计费,null = 不用模型)。档位不够的列出来但不能选。 */
const PlatformModelSettingRow: React.FC<{
  field: 'titleModel' | 'statusModel';
  defaultModel: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  offLabel: string;
  /** 辅助模型那一组里的样子:出厂值列成「默认(推荐)」,没有单独的恢复按钮。 */
  auxiliary: boolean;
}> = ({ field, defaultModel, title, description, offLabel, auxiliary }) => {
  const sessions = useAppSettingsKey('sessions');
  const catalog = useReplica(sessionTitleModels, []);
  const { translate } = useSessionMessages();
  // 能选的排前面,要会员的排后面(各自保持目录里的顺序):免费档一打开就看得到自己能用的那几个。目录没读到 = null。
  // 买不了会员的账号不列要会员的:列出来也只是一个解不开的锁。
  const canPurchase = useAccountCanPurchase();
  const ordered = catalog.state === 'value'
    ? [...catalog.value.filter((option) => !option.requiresMembership), ...catalog.value.filter((option) => canPurchase && option.requiresMembership)]
    : null;
  const modelName = (id: string) => {
    if (catalog.state !== 'value') return id;
    return catalog.value.find(option => option.id === id)?.displayName ?? id;
  };
  // 目录还没读到时画占位，读失败才只剩 id。
  const labelOf = (value: string): React.ReactNode =>
    value === MODEL_OFF
      ? offLabel
      : catalog.state === 'unknown' ? <Unknown className="w-24" /> : modelName(value);

  return (
    <SettingsRow
      title={title}
      description={description}
      control={
        <SettingValue reading={sessions.settings} placeholder={auxiliary ? "h-8 w-[200px]" : "h-8 w-[252px]"}>
          {({ value }) => {
            const current = value[field];
            // Options: the catalog's, and the current choice when the catalog does not list it; catalog not read (or failed):
            // the current choice alone, with the catalog's state said below it.
            const own = current ? [{ id: current, requiresMembership: false }] : [];
            const listed: { id: string; requiresMembership: boolean }[] = ordered === null
              ? own
              : current && !ordered.some((option) => option.id === current) ? [...own, ...ordered] : ordered;
            return (
              <>
                {!auxiliary && <ResetToDefaultButton
                  visible={sessions.isFieldOverridden(field)}
                  defaultLabel={catalog.state === 'unknown' ? undefined : modelName(defaultModel)}
                  onReset={() => sessions.resetField(field)}
                  disabled={sessions.isSaving}
                />}
                <Select
                  value={auxiliary && current === defaultModel ? '__recommended__' : current ?? MODEL_OFF}
                  onValueChange={next => { if (next === '__recommended__') sessions.resetField(field); else sessions.update({ [field]: next === MODEL_OFF ? null : String(next) }) }}
                  disabled={sessions.isSaving}
                >
                  <SelectTrigger className={auxiliary ? "gg-auxiliary-model-select" : "w-[220px] shrink-0 gap-2"}>
                    <SelectValue>{auxiliary && current === defaultModel ? translate('customModels.defaultRecommended') : labelOf(current ?? MODEL_OFF)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent align="end" className="min-w-max">
                    {auxiliary && <SelectItem value="__recommended__">{translate('customModels.defaultRecommended')}</SelectItem>}
                    {listed.map((option) => (
                      <SelectItem key={option.id} value={option.id} disabled={option.requiresMembership}>
                        <span className="flex items-center gap-2">
                          {labelOf(option.id)}
                          {option.requiresMembership ? (
                            <span className="text-xs text-muted-foreground">{translate('sessionDefaults.titleModelMembership')}</span>
                          ) : null}
                        </span>
                      </SelectItem>
                    ))}
                    {catalog.state === 'unknown' ? <Unknown className="m-2 w-24" /> : catalog.state === 'error' ? (
                      <div className="p-2 text-sm text-muted-foreground">{translate('sessionDefaults.titleModelsLoadFailed')}</div>
                    ) : null}
                    <SelectItem value={MODEL_OFF}>{offLabel}</SelectItem>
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

/** #7337 用哪个平台模型给新会话起名;「不起名」= 标题留在 harness 起的名或第一句话上。 */
export const SessionTitleModelRow: React.FC<{ auxiliary?: boolean }> = ({ auxiliary = false }) => {
  const { translate } = useSessionMessages();
  return (
    <PlatformModelSettingRow
      field="titleModel"
      defaultModel={SESSION_TITLE_DEFAULT_MODEL}
      title={auxiliary ? <SettingsInfoTitle label={translate('customModels.sessionNaming')} hint={translate('customModels.auxiliaryFallback')} /> : translate('sessionDefaults.titleModel')}
      description={auxiliary ? undefined : translate('sessionDefaults.titleModelDescription')}
      offLabel={translate('sessionDefaults.titleModelOff')}
      auxiliary={auxiliary}
    />
  );
};

/** 用哪个平台模型写「智能体在干什么」那一句;只给 edition 要这一句的账号看。 */
export const SessionStatusModelRow: React.FC = () => {
  const { translate } = useSessionMessages();
  return (
    <PlatformModelSettingRow
      field="statusModel"
      defaultModel={SESSION_STATUS_DEFAULT_MODEL}
      title={<SettingsInfoTitle label={translate('customModels.statusLine')} hint={translate('customModels.statusLineHint')} />}
      offLabel={translate('customModels.statusLineOff')}
      auxiliary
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
      title={translate('sessionDefaults.titleInstructions')}
      description={translate('sessionDefaults.titleInstructionsDescription')}
      control={
        <SettingValue reading={sessions.settings} placeholder="h-8 w-[252px]">
          {({ value }) => (
            <>
              <ResetToDefaultButton
                visible={sessions.isFieldOverridden('titleInstructions')}
                defaultLabel={translate('sessionDefaults.titleInstructionsEmpty')}
                onReset={() => sessions.resetField('titleInstructions')}
                disabled={sessions.isSaving}
              />
              <Input
                key={value.titleInstructions}
                defaultValue={value.titleInstructions}
                maxLength={SESSION_TITLE_INSTRUCTIONS_MAX}
                placeholder={translate('sessionDefaults.titleInstructionsPlaceholder')}
                aria-label={translate('sessionDefaults.titleInstructions')}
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
      title={translate('sessionDefaults.autoApprove')}
      description={translate('sessionDefaults.autoApproveDescription')}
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
          {translate('sessionDefaults.autoTrustWorktrees')}
          <InfoTooltip
            label={translate('sessionDefaults.autoTrustWorktreesInfoLabel')}
            content={translate('sessionDefaults.autoTrustWorktreesInfo')}
          />
        </div>
      }
      description={translate('sessionDefaults.autoTrustWorktreesDescription')}
      control={<SettingSwitch api={sessions} field="autoTrustWorktrees" resetLabel={translate('reset.on')} />}
    />
  );
};

export const PreserveSessionNameCapitalizationRow: React.FC = () => {
  const sessions = useAppSettingsKey('sessions');
  const { translate } = useSessionMessages();
  return (
    <SettingsRow
      title={translate('sessionDefaults.preserveCapitalization')}
      description={translate('sessionDefaults.preserveCapitalizationDescription')}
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
      title={translate('sessionDefaults.idleCompaction')}
      description={translate('sessionDefaults.idleCompactionDescription')}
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
        title={translate('sessionDefaults.enableTmux')}
        description={translate('sessionDefaults.enableTmuxDescription')}
        control={<SettingSwitch api={project} field="tmuxByDefault" resetLabel={translate('reset.off')} />}
      />
      <DeviceSettingsNotice
        setting="project"
        error={refreshFailure(project.settings)}
        hasData={project.settings.state === 'value'}
      />
    </>
  );
};
