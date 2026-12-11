import { useReplica } from '@/lib/replica';
import { customModels } from './custom-models';
import { customComposerOptions, ownModelTag } from './custom-model-options';
import { useAgentAuthStatus } from '@renderer/lib/stores/use-agent-auth-status';
import { subscriptionPlan } from '@renderer/features/settings/subscriptions/subscription-queries';
import { subscriptionPlans } from '@gugu/session-core/models/provider-presets';
import { customModelOptionId, nativeModelMenuOptions, runtimeModelId, subscriptionModelOptionId, subscriptionModelRefFromOption, type CustomModelConnection, type CustomModelRef } from '@gugu/session-core/models/custom-model';
import { useMemo } from 'react';
import { vendorName } from '@/i18n/vendorName';
import type { ComposerModelOption } from '@gugu/session-ui/react/components';
import type { PlatformModelOption } from '@shared/core/agents/platform-model';
import { agentsMetadata } from '@renderer/lib/stores/agent-replicas';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { translateSessionMessage, type SessionMessageValues } from '@renderer/localization/locale-store';
import type { SessionMessageLookupKey } from '@renderer/localization/messages';
import { platformModelIdFromOption, platformOptionId } from '@/session/shared/platform-model-id';
import { PLATFORM_GROUP_HEADING_KEY } from '@/session/shared/platform-model-labels';
import { composerModelOptions, type PlatformModelRow } from './platform-model-options';
import { modelProviderIcon } from './model-provider-icon';
import { billingLinksAvailable } from '@/lib/appLinks';
import { openDashboard } from '@/lib/session/openDashboard';
import type { ComposerModelUpgrade } from '@gugu/session-ui/react/components';
import { openShellSettings } from '@renderer/lib/open-shell-settings';
import { platform } from '@/platform';

/**
 * @@@composer-model-assembly — desktop creation, live/terminal sessions and phone menus share this assembly.
 * Settings owns a managed native API configuration; subscriptions retain their native catalog. The policy itself
 * lives in session-core so child-agent discovery uses it too. Platform billing stays separate, and a running
 * selection can remain named without being offered again. These helpers format options and IDs, never change
 * the running session's connection. Regression coverage: tests/unit/mobile/sessionModelMenu.test.ts.
 */
export function useComposerModelOptions(
  harnessOptions: Record<string, ComposerModelOption> | null,
  platformModels: PlatformModelOption[],
  providerId: string | null | undefined,
  /** Execution device; the surrounding library may be showing a different computer. */
  machine: string | null,
  /** 会话正在用的平台模型:要会员或被关掉了也照列(见 `composerModelOptions`)。新建页没有。 */
  currentPlatformModelId?: string | null,
  currentOptionId?: string | null,
  currentSubscriptionConnectionId?: string
): Record<string, ComposerModelOption> | null | undefined {
  const { translate } = useSessionMessages();
  const agents = useReplica(agentsMetadata, [machine]);
  const agentList = agents.state === 'value' ? agents.value : null;
  // The heading names the agent: unknown until the list is read, ❌ the raw id renamed when it lands.
  const agentName = agents.state === 'unknown' ? null : composerOwnTierAgentName(agentList, providerId);
  const custom = useReplica(customModels, [machine]);
  const records = custom.state === 'value' ? custom.value : undefined;
  const error = custom.state === 'unknown' ? null : custom.error;
  const agent = agentList?.find((entry) => entry.id === providerId);
  // Read only (`probe: false`): the tag follows the sign-in the agent list already reports, ❌ a probe per menu.
  const { auth } = useAgentAuthStatus(providerId, { machine, probe: false });
  const credentialKind = auth?.status.kind === 'authenticated' ? auth.status.credentialKind : undefined;
  // The tier (「ChatGPT Plus」) comes from the plan reading the Subscriptions page keeps (cached, 30 s fresh): read only
  // for a harness sold as a plan sign-in (ChatGPT / Claude) while it is signed in.
  const readsPlan = !!providerId && providerId !== 'codex' && !!subscriptionPlans[providerId] && auth?.status.kind === 'authenticated';
  const plan = useReplica(subscriptionPlan, readsPlan && providerId ? [machine, providerId] : null);
  const ownTag = ownModelTag(providerId, { credentialKind, plan: plan.state === 'value' ? plan.value : undefined });

  return useMemo(
    () => {
      if (agentName === null) return undefined;
      const options = assembleComposerModelOptions(harnessOptions, platformModels, agentName, translate, currentPlatformModelId, ownTag,
        { connections: records, providerId, agent, repairMachine: platform.capabilities.modelSettings ? machine : undefined, currentOptionId, currentSubscriptionConnectionId });
      if (providerId && (!records || error)) {
        return { ...options, 'custom-models-status': {
          name: translate(error ? 'customModels.listFailed' : 'customModels.loading'),
          disabled: true,
          disabledReason: error ? translate('customModels.retryInSettings') : undefined,
        } };
      }
      return options;
    },
    [harnessOptions, platformModels, translate, agentName, currentPlatformModelId, currentOptionId, currentSubscriptionConnectionId, ownTag, records, error, agent, providerId, machine]
  );
}

type Translate = (key: SessionMessageLookupKey, values?: SessionMessageValues) => string;

/**
 * 装配本身(不碰 React)。手机与无任务宿主的 web 拿不到这里的 agents store,由调用方递 agent 名,
 * 其余与桌面这两处**逐字同一份**:组头、倍率那一行、收起时的「咕咕 X」都出自这里。
 */
export function assembleComposerModelOptions(
  harnessOptions: Record<string, ComposerModelOption> | null,
  platformModels: readonly PlatformModelRow[],
  agentName: string,
  translate: Translate = translateSessionMessage,
  currentPlatformModelId?: string | null,
  /** 用户自己那档的标签(`ownModelTag`)。不给 = 不贴。 */
  ownTag?: string | null,
  custom?: {
    connections?: readonly CustomModelConnection[];
    agent: Parameters<typeof customComposerOptions>[1];
    providerId?: string | null;
    repairMachine?: string | null;
    currentOptionId?: string | null;
    currentSubscriptionConnectionId?: string;
  }
): Record<string, ComposerModelOption> | null {
  const providerId = custom?.providerId ?? custom?.agent?.id;
  const connections = custom?.connections ?? [];
  const visibleHarness = custom ? nativeModelMenuOptions(providerId, connections, harnessOptions) : harnessOptions;
  const optionsWithSubscriptions = visibleHarness ?? (harnessOptions && Object.fromEntries(
    Object.entries(harnessOptions).flatMap(([id, option]) => {
      const account = subscriptionModelRefFromOption(id);
      if (!account) return [];
      return [[id, { ...option, tag: option.tag ?? ownModelTag('codex') }]];
    })
  ));
  const base = composerModelOptions(
    optionsWithSubscriptions,
    platformModels,
    { ownTierLabel: composerTierLabel('own', agentName, translate), icon: modelProviderIcon, providerName: vendorName, ownTag },
    currentPlatformModelId
  );
  const options = { ...base, ...(custom?.agent && customComposerOptions(connections, custom.agent, translate, custom.repairMachine)) };
  const current = custom?.currentOptionId;
  // The bare selection follows the current account. Rename its offered row only after account
  // filtering and placeholder alias resolution, so a repeat click still sends the bare model.
  if (current && !currentPlatformModelId && !options[current] && custom?.currentSubscriptionConnectionId && runtimeModelId(current) === current) {
    const scoped = subscriptionModelOptionId(custom.currentSubscriptionConnectionId, current);
    if (options[scoped] && !options[scoped].hiddenFromPicker) {
      return Object.fromEntries(Object.entries(options).map(([id, option]) => [
        id === scoped ? current : id, option.aliasOf === scoped ? { ...option, aliasOf: current } : option,
      ]));
    }
  }
  // A running selection remains named in the trigger even when Settings no longer offers it.
  if (current && !options[current]) options[current] = { ...harnessOptions?.[current],
    name: harnessOptions?.[current]?.name ?? runtimeModelId(current) ?? current, hiddenFromPicker: true };
  return Object.keys(options).length ? options : null;
}

/** 一档的组头。某一档空着、清单里没有条目可带组头时(手机新建页要写「这一组为什么空」),也取这一份。 */
export function composerTierLabel(
  tier: ComposerModelSelection['source'],
  agentName: string,
  translate: Translate = translateSessionMessage
): string {
  return tier === 'own'
    ? translate('harnessCatalog.ownModelsGroup', { name: agentName })
    : translate(PLATFORM_GROUP_HEADING_KEY);
}

/**
 * 组头里那个 agent 名字:名单里没有它(刚退役)或名单读不到(`null`)→ id,那是仅剩的线索;没选 agent → `'agent'`。
 *
 * ⚠️ 恒返回非空串:`composerModelOptions` 收到空名就**不给组头** —— 一列模型于是没了「这是谁的」那条界线。
 * 判据在 `composer-model-assembly.test.ts`。
 */
export function composerOwnTierAgentName(
  agents: readonly { id: string; name?: string }[] | null,
  providerId: string | null | undefined
): string {
  if (!providerId) return 'agent';
  return agents?.find((agent) => agent.id === providerId)?.name ?? providerId;
}

/**
 * 要会员那一行上的「开通会员」(#7056 / #7092)⇒ 去网页面板。买会员只在网页面板做
 * (`GUGU_BILLING_URL` 抬头写了为什么),❌ app 里不开第二个购买界面、不报价格。
 * 怎么打开见 `openDashboard`(三端同一条路，带着这里的登录)。
 */
export function openMembershipPage(): void {
  openDashboard();
}

/**
 * 模型面板底部的两条去路(#7056,对齐 Cursor):三个模型菜单(新建页、Chat UI 会话、终端会话)共用这一份。
 *  - 「配置模型」打开设置里的模型列表,是清单的最后一行(跟着清单滚,owner 11-25);
 *  - 「升级解锁更多模型」只给这一档有用不了的模型的人(免费档),悬停列出是哪几个,点了去网页面板。
 * 这一档用不了的模型**不进清单**:列出来点了才说要会员「像是埋雷」(owner 2026-10-10)。
 */
export function composerModelFooter(
  platformModels: readonly PlatformModelRow[],
  machine: string | null,
  translate: Translate = translateSessionMessage
): { onManageModels: () => void; modelUpgrade: ComposerModelUpgrade | null; onModelUpgrade: () => void } {
  const locked = platformModels.filter((model) => model.requiresMembership).map((model) => model.displayName);
  return {
    onManageModels: () => openShellSettings('model', undefined, machine),
    modelUpgrade: locked.length && billingLinksAvailable()
      ? {
          label: translate('composer.platformModelUpgrade'),
          title: translate('composer.platformModelUpgradeTitle'),
          models: locked,
        }
      : null,
    onModelUpgrade: openMembershipPage,
  };
}

/** Desktop import counts use the same read-only list as Settings; phone menus keep their existing footer. */
export function useComposerModelFooter(platformModels: readonly PlatformModelRow[], machine: string | null) {
  const { translate } = useSessionMessages();
  const reading = useReplica(customModels, platform.capabilities.modelSettings ? [machine] : null);
  if (reading.state !== 'value') return composerModelFooter(platformModels, machine, translate);
  const pending = reading.value.filter(model => model.pendingImport).length;
  const review = reading.value.filter(model => !model.pendingImport && !model.confirmedAt).length;
  return { ...composerModelFooter(platformModels, machine, translate),
    manageModelsNotice: pending && review ? translate('customModels.importCounts', { pending, review }) : pending ? translate('customModels.pendingCount', { count: pending }) : review ? translate('customModels.reviewCount', { count: review }) : undefined };
}

/** 一条 option id 指的是哪一路计费。 */
export interface ComposerModelSelection {
  /** `platform` = 咕咕代付、按积分计费;`own` = 用户自己的凭据。 */
  source: 'platform' | 'own';
  /** 脱掉编码之后真正发给 harness / 存进会话记录的那个 id。 */
  modelId: string;
}

/**
 * 下拉给回来的 option id → **它指的是哪一路**。
 *
 * ⚠️ 两路的 id 共用一个空间,前缀是唯一分界(`@/session/shared/platform-model-id` 抬头写了
 * 为什么)。解错的后果不是显示不对,是**错账**:以为选了自己的模型、实际按积分计费。
 * ⇒ 解码只在这里做一次,调用点拿到的已经是分好的两路。
 */
export function composerModelSelection(optionId: string): ComposerModelSelection {
  const platformId = platformModelIdFromOption(optionId);
  return platformId === null
    ? { source: 'own', modelId: optionId }
    : { source: 'platform', modelId: platformId };
}

/**
 * 反过来:**这一路选中的是哪个**,编回下拉认得的 option id。
 *
 * 平台那一路优先 —— 两个 state 同时有值时,能跑起来的是平台那条(spawn 走代付路)。
 * 两个都空就返回 undefined(下拉不高亮任何一条),❌ 不回空串:空串是个合法 id。
 */
export function composerSelectedOptionId(selection: {
  platformModel?: string | null;
  model?: string | null;
  customModel?: CustomModelRef | null;
}): string | undefined {
  if (selection.platformModel) return platformOptionId(selection.platformModel);
  return selection.customModel ? customModelOptionId(selection.customModel) : selection.model ?? undefined;
}
