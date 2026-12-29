import React from 'react';
import { SettingsInfoTitle } from '@/components/settings/SettingsInfoTitle';
import { Unknown } from '@/components/ui/Unknown';
import { replica, useReplica } from '@/lib/replica';
import { customModels } from '@renderer/features/sessions/session-config/custom-models';
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key';
import { customModelOptionId, customModelRefFromOption } from '@gugu/session-core/models/custom-model';
import { invokeOnMachine } from '@renderer/lib/ipc';
import { Input } from '@renderer/lib/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@renderer/lib/ui/select';
import {
  parseSessionTitleModelOptions,
  SESSION_TITLE_INSTRUCTIONS_MAX,
  SESSION_TITLE_MODELS_CHANNEL,
} from '@shared/core/sessions/session-title-namer';
import { DEFAULT_SESSION_AUTO_APPROVE } from '@shared/core/sessions/default-session-autonomy';
import { INSTALLATION_DEFAULT_MODEL } from '@shared/core/app-settings';
import { InfoTooltip } from '@renderer/lib/ui/info-tooltip';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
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

/** 一项「用哪个模型」的设置:安装默认、服务器目录里的平台模型(档位不够的列出来但不能选)或本机连接里的模型;null = 不用模型。 */
const ModelSettingRow: React.FC<{
  field: 'titleModel' | 'statusModel';
  title: React.ReactNode;
  offLabel: string;
}> = ({ field, title, offLabel }) => {
  const sessions = useAppSettingsKey('sessions');
  const catalog = useReplica(sessionTitleModels, []);
  const connections = useReplica(customModels, [null]);
  const { translate } = useSessionMessages();
  const connectionOptions = connections.state === 'value'
    ? connections.value.filter((connection) => !connection.removed && !connection.pendingImport && connection.keySaved)
      .flatMap((connection) => connection.models.map((model) => ({
        id: customModelOptionId({ connectionId: connection.id, modelId: model.id }),
        label: model.label || model.id, source: connection.name, requiresMembership: false,
      })))
    : null;
  // 能选的排前面,要会员的排后面(各自保持目录里的顺序):免费档一打开就看得到自己能用的那几个。目录没读到 = null。
  // 买不了会员的账号不列要会员的:列出来也只是一个解不开的锁。
  const canPurchase = useAccountCanPurchase();
  const ordered = catalog.state === 'value'
    ? [...catalog.value.filter((option) => !option.requiresMembership), ...catalog.value.filter((option) => canPurchase && option.requiresMembership)]
    : null;
  const modelName = (id: string) => {
    const connectionModel = customModelRefFromOption(id);
    if (connectionModel) return connectionOptions?.find(option => option.id === id)?.label ?? connectionModel.modelId ?? id;
    if (catalog.state !== 'value') return id;
    return catalog.value.find(option => option.id === id)?.displayName ?? id;
  };
  // 目录还没读到时画占位，读失败才只剩 id。
  const labelOf = (value: string): React.ReactNode => {
    if (value === INSTALLATION_DEFAULT_MODEL) return translate('customModels.defaultRecommended');
    if (value === MODEL_OFF) return offLabel;
    return (customModelRefFromOption(value) ? connections.state : catalog.state) === 'unknown' ? <Unknown className="w-24" /> : modelName(value);
  };
  // Only what the server's catalog and the person's connections list: a stored choice in neither is not added. A list
  // not read (or failed) adds none, and its state is said below them.
  const listed: { id: string; source?: string; requiresMembership: boolean }[] = [];
  if (ordered) listed.push(...ordered);
  if (connectionOptions) listed.push(...connectionOptions);

  return (
    <SettingsRow
      title={title}
      control={
        <SettingValue reading={sessions.settings} placeholder="h-8 w-[200px]">
          {({ value }) => (
            <Select
              value={value[field] ?? MODEL_OFF}
              onValueChange={next => { if (next === INSTALLATION_DEFAULT_MODEL) sessions.resetField(field); else sessions.update({ [field]: next === MODEL_OFF ? null : String(next) }) }}
              disabled={sessions.isSaving}
            >
              <SelectTrigger className="gg-auxiliary-model-select">
                <SelectValue>{labelOf(value[field] ?? MODEL_OFF)}</SelectValue>
              </SelectTrigger>
              <SelectContent align="end" className="min-w-max">
                <SelectItem value={INSTALLATION_DEFAULT_MODEL}>{labelOf(INSTALLATION_DEFAULT_MODEL)}</SelectItem>
                {listed.map((option) => (
                  <SelectItem key={option.id} value={option.id} disabled={option.requiresMembership}>
                    <span className="flex items-center gap-2">
                      {option.source ? <span className="flex flex-col"><span>{labelOf(option.id)}</span><span className="text-xs text-muted-foreground">{option.source}</span></span> : labelOf(option.id)}
                      {option.requiresMembership ? (
                        <span className="text-xs text-muted-foreground">{translate('sessionDefaults.titleModelMembership')}</span>
                      ) : null}
                    </span>
                  </SelectItem>
                ))}
                {catalog.state === 'unknown' || connections.state === 'unknown' ? <Unknown className="m-2 w-24" /> : catalog.state === 'error' || connections.state === 'error' ? (
                  <div className="p-2 text-sm text-muted-foreground">{translate('sessionDefaults.titleModelsLoadFailed')}</div>
                ) : null}
                <SelectItem value={MODEL_OFF}>{offLabel}</SelectItem>
              </SelectContent>
            </Select>
          )}
        </SettingValue>
      }
    />
  );
};

/** #7337 用哪个模型给新会话起名;「不起名」= 标题留在 harness 起的名或第一句话上。 */
export const SessionTitleModelRow: React.FC = () => {
  const { translate } = useSessionMessages();
  return (
    <ModelSettingRow
      field="titleModel"
      title={<SettingsInfoTitle label={translate('customModels.sessionNaming')} hint={translate('customModels.auxiliaryFallback')} />}
      offLabel={translate('sessionDefaults.titleModelOff')}
    />
  );
};

/** 用哪个模型写「智能体在干什么」那一句;只给 edition 要这一句的账号看。 */
export const SessionStatusModelRow: React.FC = () => {
  const { translate } = useSessionMessages();
  return (
    <ModelSettingRow
      field="statusModel"
      title={<SettingsInfoTitle label={translate('customModels.statusLine')} hint={translate('customModels.statusLineHint')} />}
      offLabel={translate('customModels.statusLineOff')}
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
