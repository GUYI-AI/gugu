import { i18n } from '@/i18n/runtime';
import { translateSessionMessage } from '@renderer/localization/locale-store';
// All user-facing failures share the reason catalog and redacted first-line exit below.
import { guguReasonDetailInText, guguReasonInText, type GuguCatalogReason } from '@gugu/session-core/session-record/contract';
import type { SessionMessageKey } from '@renderer/localization/messages';
import { assistantFileFailure, type AssistantFileOperation } from '@gugu/core/shared/assistantFileError';
import { billingLinksAvailable } from '@/lib/appLinks';
import { errorSentence } from '@gugu/session-shared';

/** 原因上的那一个按钮(规格原因表的按钮列);`null` = 只说一句(没有动作能改变它)。 */
type GuguReasonAction = 'retry' | 'switch-model' | 'join-membership' | 'sign-in' | 'model-settings' | null;

type GuguReasonCopy = {
  copy: SessionMessageKey;
  /** 能说出是哪个咕咕模型时用的那一句(`{model}` = 「咕咕 X」,照模型按钮上的叫法)。 */
  named?: SessionMessageKey;
  action: GuguReasonAction;
};

/** Gugu is named only when Gugu answered; `unknown` blames nobody. */
const GUGU_REASONS: Record<GuguCatalogReason, GuguReasonCopy> = {
  'not-routable': { copy: 'guguCatalog.reason.not-routable', action: null },
  'no-identity-chat': { copy: 'guguCatalog.reason.no-identity-chat', action: null },
  'no-identity-terminal': { copy: 'guguCatalog.reason.no-identity-terminal', action: null },
  'runtime-not-connected': { copy: 'guguCatalog.reason.runtime-not-connected', action: null },
  'host-not-ready': { copy: 'guguCatalog.reason.host-not-ready', action: 'retry' },
  'none-for-agent': { copy: 'guguCatalog.reason.none-for-agent', action: null },
  'signed-out': { copy: 'guguCatalog.reason.signed-out', action: 'sign-in' },
  'previous-terminal-stopped': { copy: 'sessionError.previousTerminalStopped', action: 'retry' },
  'previous-terminal': { copy: 'guguCatalog.reason.previous-terminal', action: 'retry' },
  'service-unavailable': { copy: 'guguCatalog.reason.service-unavailable', action: 'retry' },
  'refused': { copy: 'guguCatalog.reason.refused', action: 'retry' },
  'local-failure': { copy: 'guguCatalog.reason.local-failure', action: 'retry' },
  'host-failure': { copy: 'guguCatalog.reason.host-failure', action: 'retry' },
  'conversion-add-provider-timeout': { copy: 'guguCatalog.reason.conversion-add-provider-timeout', action: 'retry' },
  'conversion-switch-provider-timeout': { copy: 'guguCatalog.reason.conversion-switch-provider-timeout', action: 'retry' },
  'conversion-listen-timeout': { copy: 'guguCatalog.reason.conversion-listen-timeout', action: 'retry' },
  'conversion-start-failed': { copy: 'guguCatalog.reason.conversion-start-failed', action: 'retry' },
  'unreachable': { copy: 'guguCatalog.reason.unreachable', action: 'retry' },
  'membership-required': {
    copy: 'guguCatalog.reason.membership-required',
    named: 'guguCatalog.namedReason.membership-required',
    action: 'join-membership',
  },
  'model-unavailable': {
    copy: 'guguCatalog.reason.model-unavailable',
    named: 'guguCatalog.namedReason.model-unavailable',
    action: 'switch-model',
  },
  'unknown': { copy: 'guguCatalog.reason.unknown', action: 'retry' },
  'team-monthly-cap-reached': { copy: 'transcript.allowanceReached', action: null },
  'team-credits-exhausted': { copy: 'transcript.sharedCreditsExhausted', action: null },
  'key-rejected': { copy: 'guguCatalog.reason.key-rejected', action: 'model-settings' },
  'key-missing': { copy: 'customModels.saveRefused.keyMissing', action: 'model-settings' },
  'key-unreadable': { copy: 'guguCatalog.reason.key-unreadable', action: 'model-settings' },
  'connection-removed': { copy: 'guguCatalog.reason.connection-removed', action: 'retry' },
};

export function guguReasonCopy(kind: GuguCatalogReason): GuguReasonCopy {
  if (kind === 'membership-required' && !billingLinksAvailable()) {
    return { ...GUGU_REASONS[kind], copy: 'guguCatalog.reason.membership-required-readonly',
      named: 'guguCatalog.namedReason.membership-required-readonly' };
  }
  return GUGU_REASONS[kind];
}

type Translate = (key: SessionMessageKey, values?: Record<string, string>) => string;

/** 那一句话:说得出模型名就点名「咕咕 X」,说不出就用不带名字的那一句。 */
export function guguReasonText(kind: GuguCatalogReason, translate: Translate, modelName?: string | null, detail?: string | null): string {
  if (kind === 'refused') {
    if (!detail) return translate('guguCatalog.reason.refused-bare');
    const shown = detail.replace('/', ' / ');
    return translate(detail.includes('/') ? 'guguCatalog.reason.refused' : 'guguCatalog.reason.refused-uncoded', { code: shown });
  }
  if (kind === 'membership-required' && !billingLinksAvailable()) {
    return modelName
      ? translate('guguCatalog.namedReason.membership-required-readonly', { model: translate('composer.platformModelShortName', { model: modelName }) })
      : translate('guguCatalog.reason.membership-required-readonly');
  }
  const entry = GUGU_REASONS[kind];
  return entry.named && modelName
    ? translate(entry.named, { model: translate('composer.platformModelShortName', { model: modelName }) })
    : translate(entry.copy);
}

/** 各个界面手上真接得上的动作;没给的就不摆那颗按钮(控件要么真生效,要么不渲染)。 */
type GuguReasonHandlers = {
  /** 人点的再试一次(调用方先清这条会话的取票退避,真去问一次)。 */
  retry?: () => void;
  switchModel?: () => void;
  joinMembership?: () => void;
  /** Settings → Models, where a custom model's key is changed (#3939). */
  openModelSettings?: () => void;
};

export type GuguReasonButton = { kind: 'retry' | 'switch-model' | 'join-membership' | 'joined' | 'signed-in' | 'model-settings'; label: string; run: () => void };

/**
 * 原因 → 按钮。规格每个原因一个按钮;要会员的另带一颗「我开好了」(开完回来再起一次,真去问 ——
 * ❌ 让人关掉标签页重开)。登录失效:这几处手上没有咕咕的登录入口(登出时整个应用回登录页),
 * 给「我已登录」—— 在别处登好了回来,清掉退避再起一次。
 */
export function reasonActions(kind: GuguCatalogReason, handlers: GuguReasonHandlers, translate: Translate): GuguReasonButton[] {
  const { retry, switchModel, joinMembership, openModelSettings } = handlers;
  switch (GUGU_REASONS[kind].action) {
    case 'join-membership':
      if (!billingLinksAvailable()) {
        return retry ? [{ kind: 'retry', label: translate('sessionError.sessionStartRetry'), run: retry }] : [];
      }
      return [
        ...(joinMembership ? [{ kind: 'join-membership' as const, label: translate('chat.membershipJoin'), run: joinMembership }] : []),
        ...(retry ? [{ kind: 'joined' as const, label: translate('chat.membershipJoined'), run: retry }] : []),
      ];
    case 'switch-model':
      return switchModel ? [{ kind: 'switch-model', label: translate('chat.membershipSwitchModel'), run: switchModel }] : [];
    case 'model-settings':
      // The key is changed there; the start that failed on it is tried again here.
      return [
        ...(openModelSettings ? [{ kind: 'model-settings' as const, label: translate(modelSettingsLabel(kind)), run: openModelSettings }] : []),
        ...(retry ? [{ kind: 'retry' as const, label: translate('sessionError.sessionStartRetry'), run: retry }] : []),
      ];
    case 'sign-in':
      return retry ? [{ kind: 'signed-in', label: translate('chat.signInDone'), run: retry }] : [];
    case 'retry':
      return retry ? [{ kind: 'retry', label: translate('sessionError.sessionStartRetry'), run: retry }] : [];
    default:
      return [];
  }
}

function modelSettingsLabel(kind: GuguCatalogReason): SessionMessageKey {
  return kind === 'key-missing' ? 'chat.recoveryOpenModelSettings' : 'chat.openModelSettings';
}

const MAX_FAILURE_LINE_LENGTH = 280;

/** No answer from a service: the app's own request error, which names the endpoint (`EgressError`), alone or inside another error's words. */
const EGRESS_FAILURE = /(?:^|: )egress (connect|proxy|proxy-auth|tls|timeout): /;
const BROWSER_NETWORK_FAILURE = /^(?:TypeError: )?(?:Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.|Network request failed)$/;

/** Our own deadline on a REST request (lib/account/authBoundedFetch), as raised or as postgrest-js wraps it. */
const REST_DEADLINE_FAILURE = /^(?:TimeoutError: )?REST request timed out after \d+ ms$/;

export const egressFailureKind = (message: string): string | null => EGRESS_FAILURE.exec(message)?.[1] ?? null;
/** The network's own words mean nothing to a person: every surface says it could not connect instead. */
export const isConnectionFailure = (message: string): boolean =>
  EGRESS_FAILURE.test(message) || BROWSER_NETWORK_FAILURE.test(message) || REST_DEADLINE_FAILURE.test(message);

/** 拒绝方原话的那一句(`errorSentence` 后的第一行):保留它说的事,去掉路径、profile、令牌与栈。 */
export function safeFailureLine(message: string): string {
  // These host-authored failures contain a repair path, not settings or provider output.
  if (assistantFileFailure(message)) return message.replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^Error:\s*/, '');
  const said = message
    .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
    .replace(/^Error:\s*/, '');
  if (isConnectionFailure(said)) return i18n.t('errors.offline', { ns: 'common' });
  if (said.startsWith('[session] host bridge unavailable:')) return translateSessionMessage('sessionError.hostUnavailable');
  // A database rule's own words (table and constraint names) mean nothing to a person.
  if (/\bviolates (?:check|foreign key|unique|not-null|exclusion) constraint\b/.test(said)) return translateSessionMessage('sessionError.serverRefused');
  // A structured payload (a ZodError's issues JSON) opens with a bare `[`: say its first issue, not the bracket.
  const firstLine = errorSentence(said)
    .split(/\r?\n/, 1)[0]!
    .replace(/(?:\/Users\/|\/home\/|[A-Za-z]:\\)[^\s,)]+/g, '[path]')
    .replace(/(?:eyJ[A-Za-z0-9._-]+|(?<![A-Za-z0-9])(?:sk-|ghp_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]+)/g, '[redacted token]')
    // 宿主的错误多以「session <uuid>」开头(说的是哪一条):读的人就在这条会话里,id 对他是噪音。
    .replace(/^session [0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:?(?=\s)/i, 'This session')
    .trim();
  if (firstLine === 'Wire transport disconnected') return translateSessionMessage('sessionError.connectionLost');
  return firstLine.slice(0, MAX_FAILURE_LINE_LENGTH);
}

/** 这次失败带没带咕咕这一侧的原因码;null = 咕咕以外的失败,说拒绝方的原话。 */
export function failureReason(message: string): GuguCatalogReason | null {
  return guguReasonInText(message);
}

/**
 * 一次失败给人看的那一句 —— 起任务那一页、通用形态起会话那一行、私聊横幅、弹窗都经这里,说话规则只有这一份:
 * 带原因码(咕咕这一侧,主进程在那一层按错误类型打好)按原因表说;不带码的是拒绝方的原话(harness / provider),
 * 一行、去敏;原话是空的就是没人说清 ⇒「咕咕这边出错了」。
 */
export function failureText(message: string, translate: Translate, modelName?: string | null): string {
  const file = assistantFileFailure(message);
  if (file) {
    const copy: Record<AssistantFileOperation, SessionMessageKey> = {
      invalid: 'sessionError.assistantFileInvalid', read: 'sessionError.assistantFileRead',
      backup: 'sessionError.assistantFileBackup', write: 'sessionError.assistantFileWrite',
    };
    return translate(copy[file.operation], { path: file.path });
  }
  const reason = failureReason(message);
  if (reason) return guguReasonText(reason, translate, modelName, guguReasonDetailInText(message));
  return safeFailureLine(message) || guguReasonText('unknown', translate);
}

/**
 * What a session that could not start says: a Gugu-side reason or a repairable assistant file the same as failureText;
 * anything else is the error exactly as it was raised, paths and all (owner 12-02 msg:d7980b6d, msg:54458bdc).
 * `device`: the other computer the session runs on, whose key it is; null = this one. While it is `offline`, its key can
 * be neither entered nor tried again: the line says so.
 */
export function startFailureText(message: string, translate: Translate, device: string | null = null, offline = false): string {
  if (device && failureReason(message) === 'key-unreadable') return translate(offline ? 'guguCatalog.reason.key-unreadable-offline' : 'guguCatalog.reason.key-unreadable-on', { device });
  // The start page's one button is 重试: nothing there can be sent again.
  const reason = failureReason(message);
  if (reason === 'unknown') return translate('guguCatalog.reason.unknown-start');
  if (reason === 'local-failure' || reason === 'host-failure') return translate(`guguCatalog.reason.${reason}-start`);
  if (reason || assistantFileFailure(message)) return failureText(message, translate);
  return message.trim() || translate('guguCatalog.reason.unknown-start');
}
