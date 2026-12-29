import type { sessionpageLegForCreation } from './initial-session-derive';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { useEffect, useRef } from 'react';
import type { useEffectiveProvider } from '@renderer/features/sessions/use-effective-provider';
import type { useShowModal } from '@renderer/lib/modal/modal-provider';
import type { resolveVendorLoginGate } from './vendor-login-prompt';
import { codexNeedsUpgrade, isCodexStartupFailure, sessionStartupFailureCopy } from '../session-input-failure-copy';
import { useSessionInputNotice } from '../session-input-notice';
import { log } from '@renderer/utils/logger';
import type { harnessCatalogNotice } from './harness-model-field';
import { type useHarnessModelCatalog, forceRefreshHarnessModelCatalog } from '@renderer/lib/stores/use-harness-model-catalog';
import type { resolveSignInMethod } from '@renderer/features/settings/agents-page/agent-account';
import type { useAgents } from '@renderer/lib/stores/use-agents';
import { agentsMetadata, harnessModelCatalog } from '@renderer/lib/stores/agent-replicas';
import { useTranslation } from 'react-i18next';
import { openAgentAppDetail } from '@renderer/features/apps/agent-app-detail-navigation';
import type { useNavigate } from '@renderer/lib/layout/navigation-provider';
import { type AgentPayload } from '@shared/core/agents/agent-payload';
import { guguReasonInText } from '@gugu/session-core/session-record/contract';
import { guguCatalogNotice, type usePlatformModelCatalog } from './platform-model-catalog';
import type { SessionTranslate } from '@renderer/localization/use-session-messages';

export function useInitialSessionVendorLoginNotice({
  providerId,
  needsVendorLogin,
  agentDisplayName,
  agents,
  setProviderOverride,
  showHarnessLoginRequired,
  signInMethod,
  openAgentAccount,
  vendorLoginMethods,
}: {
  providerId: AgentProviderId | null;
  needsVendorLogin: boolean;
  agentDisplayName: string;
  agents: AgentPayload[] | undefined;
  setProviderOverride: ReturnType<typeof useEffectiveProvider>['setProviderOverride'];
  showHarnessLoginRequired: ReturnType<typeof useShowModal<'harnessLoginRequiredModal'>>;
  signInMethod: ReturnType<typeof resolveSignInMethod>;
  openAgentAccount: () => void;
  vendorLoginMethods: ReturnType<typeof resolveVendorLoginGate>['methodNames'];
}): void {
  // 上一家 —— 取消时回到它。用 ref 而不是 state:它只在切换发生时被读,不该驱动重渲染。
  const previousProviderRef = useRef<AgentProviderId | null>(null);
  // 同一家只提示一次,别在 catalog 每次刷新时重弹。
  const promptedProviderRef = useRef<AgentProviderId | null>(null);
  useEffect(() => {
    if (!providerId) return;
    if (!needsVendorLogin) {
      // 这一家现在不需要提示了(登上了 / 换成了别家)——把它从「已提示」里放出来,
      // 否则用户登录后又退出登录,第二次就不会再被提醒。
      if (promptedProviderRef.current === providerId) promptedProviderRef.current = null;
      previousProviderRef.current = providerId;
      return;
    }
    if (promptedProviderRef.current === providerId) return;
    promptedProviderRef.current = providerId;
    const previous = previousProviderRef.current;
    const previousName = previous
      ? agents?.find((agent) => agent.id === previous)?.name ?? previous
      : null;
    showHarnessLoginRequired({
      harnessName: agentDisplayName,
      previousHarnessName: previous && previous !== providerId ? previousName : null,
      authMethods: vendorLoginMethods,
      signInMethod: signInMethod
        ? {
            id: signInMethod.id,
            ...(signInMethod.description ? { description: signInMethod.description } : {}),
          }
        : null,
      onSuccess: (result) => {
        // 「去登录」把人送到抽屉的「账号」那一行(#6100) —— ❌ 不在这里再弹一个登录终端。
        if (result.action === 'sign-in') {
          openAgentAccount();
          return;
        }
        if (result.action !== 'revert') return;
        if (!previous || previous === providerId) return;
        setProviderOverride(previous);
      },
    });
  }, [
    providerId,
    needsVendorLogin,
    agentDisplayName,
    agents,
    setProviderOverride,
    showHarnessLoginRequired,
    signInMethod,
    openAgentAccount,
    // 数组每次渲染都是新对象，进依赖表会每渲染都重跑；join 成一个字符串比的才是内容。
    vendorLoginMethods.join('\u0000'),
  ]);
}

export function initialSessionPlatformNotice(
  platformCatalog: ReturnType<typeof usePlatformModelCatalog>,
  harnessCatalogState: ReturnType<typeof useHarnessModelCatalog>['state'],
  machineUnreachable: boolean,
  translate: SessionTranslate,
) {
  // 一行说明,不是弹窗也不是阻断:分组为什么不在,用户有权知道 —— 主进程给原因码,这里翻成人话。
  // ❌ 不再原样转达主进程的原话:mac1 实测它可以是 `net::ERR_PROXY_CONNECTION_FAILED`(#6473 后续)。
  //
  // owner 2026-08-21:平台分组**没给这个引擎**时原先直接返回 null —— 一句解释都没有。可模型本
  // 就分「本地配的」和「咕咕提供的」两类(product spec「模型来源与 UI」),两类都拿
  // 不出来却一声不吭,用户看到的只是「模型选择器不见了」,读上去像界面坏了。所以分组不在时一定有
  // 一句定性 ——「没给这个引擎」也是宿主报的一个原因码(`not-routable`)。
  // ❌ 别再在这里自己编一句「咕咕模型尚未对 X 开通」:原来「已安排」那一面关掉分组时就这么写,
  //    而那时咕咕的模型明明对 X 开着,是界面自己没去读。
  // 宿主报的是原因码,这里按界面语言说成人话;认不出的原文(老版本宿主)❌ 上屏。
  // 机器没连上时同理:咕咕模型的目录也是问那台机器要的,问不到是机器离线的结果,❌ 说成「模型列表尚未就绪」再给个「重试」。
  // The sentence explains an empty picker. A harness with its own models and no Gugu group (Kiro, Antigravity) is not one.
  const ownModelsOnly = guguReasonInText(platformCatalog.catalogError ?? '') === 'not-routable'
    && harnessCatalogState.kind === 'ready' && harnessCatalogState.models.length > 0;
  const platformCatalogNotice = machineUnreachable || ownModelsOnly ? null : guguCatalogNotice(platformCatalog.catalogError, translate);
  const platformNotice = platformCatalogNotice?.text ?? null;
  return { platformCatalogNotice, platformNotice };
}

function initialSessionHarnessNoticeAction({
  navigate,
  providerId,
  machine,
  upgradeCodex,
  harnessNoticeMessage,
  harnessSignIn,
  agentDisplayName,
  sessionpageSurface,
  translate,
}: {
  navigate: ReturnType<typeof useNavigate>['navigate'];
  providerId: AgentProviderId | null;
  machine: string | null;
  upgradeCodex: boolean;
  harnessNoticeMessage: ReturnType<typeof harnessCatalogNotice>;
  harnessSignIn: (() => void) | null;
  agentDisplayName: string;
  sessionpageSurface: ReturnType<typeof sessionpageLegForCreation>;
  translate: SessionTranslate;
}) {
  const openInstaller = () => {
    if (!providerId) return;
    openAgentAppDetail(navigate, providerId);
  };
  const harnessAction = upgradeCodex || harnessNoticeMessage?.action === 'install'
    ? (!machine && providerId ? { label: translate('sessionError.runtimeUpgradeOpenInstaller', { harnessName: agentDisplayName }), onClick: openInstaller } : undefined)
    : harnessNoticeMessage?.action === 'login'
      ? (harnessSignIn ? { label: translate('harnessLogin.signIn'), onClick: () => harnessSignIn() } : undefined)
      : harnessNoticeMessage?.action === 'retry' && providerId
        ? { label: translate('harnessCatalog.retry'), onClick: () => { void forceRefreshHarnessModelCatalog(providerId, sessionpageSurface, machine).catch((error: unknown) => log.error('Model catalog retry failed', { error })); } }
        : undefined;
  return harnessAction;
}

export function useInitialSessionHarnessNotice({
  harnessCatalogState,
  harnessNoticeMessage,
  harnessNotice,
  guguRouteUnknown,
  navigate,
  providerId,
  machine,
  harnessSignIn,
  agentDisplayName,
  sessionpageSurface,
  translate,
}: {
  harnessCatalogState: ReturnType<typeof useHarnessModelCatalog>['state'];
  harnessNoticeMessage: ReturnType<typeof harnessCatalogNotice>;
  harnessNotice: string | null;
  guguRouteUnknown: boolean;
  navigate: ReturnType<typeof useNavigate>['navigate'];
  providerId: AgentProviderId | null;
  machine: string | null;
  harnessSignIn: (() => void) | null;
  agentDisplayName: string;
  sessionpageSurface: ReturnType<typeof sessionpageLegForCreation>;
  translate: SessionTranslate;
}) {
  const harnessNoticeDetail = harnessCatalogState.kind === 'unavailable' ? harnessCatalogState.reason : null;
  // The catalog carries the verified failure fact; provider identity cannot diagnose its cause.
  const catalogStartupFailure = harnessCatalogState.kind === 'unavailable' && isCodexStartupFailure(harnessCatalogState);
  const upgradeCodex = catalogStartupFailure && codexNeedsUpgrade(harnessCatalogState);
  const harnessAction = initialSessionHarnessNoticeAction({
    navigate, providerId, machine, upgradeCodex, harnessNoticeMessage, harnessSignIn,
    agentDisplayName, sessionpageSurface, translate,
  });
  useSessionInputNotice(`session-catalog:${machine ?? 'local'}:${providerId ?? 'none'}:${sessionpageSurface}`, guguRouteUnknown
    ? undefined
    : !harnessNoticeMessage ? null
    : harnessCatalogState.kind === 'unknown' ? undefined : {
      title: catalogStartupFailure ? sessionStartupFailureCopy(harnessCatalogState, translate) : harnessNotice ?? undefined,
      ...(harnessNoticeMessage.cause ? { description: harnessNoticeMessage.cause } : {}),
      ...(harnessNoticeDetail ? { detail: { label: translate('harnessCatalog.causeDetail'), text: harnessNoticeDetail } } : {}),
      tier: 'error', action: harnessAction,
      diagnostic: harnessNoticeDetail ?? undefined,
    });
}

export function useInitialSessionReadNotices({
  machine,
  providerId,
  sessionpageSurface,
  platformCatalog,
  platformCatalogNotice,
  platformNotice,
  providerError,
  agentsReading,
  harnessCatalog,
  translate,
}: {
  machine: string | null;
  providerId: AgentProviderId | null;
  sessionpageSurface: ReturnType<typeof sessionpageLegForCreation>;
  platformCatalog: ReturnType<typeof usePlatformModelCatalog>;
  platformCatalogNotice: ReturnType<typeof guguCatalogNotice>;
  platformNotice: string | null;
  providerError: ReturnType<typeof useEffectiveProvider>['error'];
  agentsReading: ReturnType<typeof useAgents>;
  harnessCatalog: ReturnType<typeof useHarnessModelCatalog>;
  translate: SessionTranslate;
}): void {
  useSessionInputNotice(`session-platform-catalog:${machine ?? 'local'}:${providerId ?? 'none'}:${sessionpageSurface}`,
    platformCatalogNotice?.retryable ? {
      title: platformNotice ?? undefined, diagnostic: platformCatalog.catalogError,
      action: { label: translate('harnessCatalog.retry'), onClick: () => platformCatalog.retry() },
    } : null);
  useSessionInputNotice(`session-provider:${machine ?? 'local'}:${providerId ?? 'none'}`, providerError ? {
    title: providerError,
  } : null);
  // The agents offered and this agent's model list stay what was read before when their re-read fails: said with a retry
  // (❌ the old list as current). Not read at all is the provider / catalog notices above.
  const { t: common } = useTranslation('common');
  // A harness re-read failure already raised the Gugu-models retry notice above (its catalog counts the harness): said once.
  const keptReadFailure = (agentsReading.state === 'value' ? agentsReading.error : null)
    ?? (platformCatalogNotice?.retryable ? null : harnessCatalog.refreshFailed);
  useSessionInputNotice(`session-kept-reads:${machine ?? 'local'}:${providerId ?? 'none'}:${sessionpageSurface}`, keptReadFailure ? {
    title: common('staleRead.failed'), tier: 'warning', diagnostic: keptReadFailure.message,
    action: { label: common('staleRead.retry'), onClick: () => {
      void agentsMetadata.refresh(machine);
      if (providerId) void harnessModelCatalog.refresh(machine, providerId, sessionpageSurface);
    } },
  } : null);
}
