import { codexStartupKind, isCodexProviderStartupKind, type CodexStartupKind } from '@gugu/core/local/codex-startup-failure.mjs';
import { AcpStartError } from '@renderer/lib/acp/acp-live-session';
import { isAgentHomeImportCode } from '@gugu/session-core/workspace-server/agent-config';
import { isCodexRefreshTokenRevoked } from '@gugu/session-core/acp/client';

export type AcpLoadError =
  | { kind: 'agent_home_import'; message: string }
  | { kind: 'auth_required'; message: string; signInReason?: 'revoked' }
  | { kind: 'adapter_lost'; message: string }
  | { kind: 'history_unavailable'; message: string }
  | { kind: 'provider_session_missing'; message: string }
  | { kind: 'harness_not_installed'; message: string }
  /**
   * #5173 — the harness is on disk but mid-replacement (a self-update or reinstall), so
   * `which` refuses it for the few seconds the package manager needs. Unlike
   * `harness_not_installed` nothing is missing and no user action repairs it faster than
   * waiting. Keeping the two apart is the whole point — the install prompt is the wrong
   * instruction for a harness that is already installed.
   */
  | { kind: 'harness_updating'; message: string }
  /**
   * #5047 — the model chosen in the composer cannot be applied on this provider connection
   * (runtime `set_config_failed` at start). `message` is the runtime's sentence: provider,
   * chosen model id, and the provider's own reason verbatim. The exit is a new session on a
   * model the provider can run (the Gugu-provided group), so the panel keeps this out of the
   * generic "failed to load" copy.
   */
  | { kind: 'model_unavailable'; message: string; explanation?: AcpErrorExplanation }
  /**
   * 这一家的版本低于这一版客户端要的下界(#6341 的同一件事,聊天腿)。两个数由运行时原样带过来
   * (`source.ts` 把它们放在 spawn_failed 的 `cause.data`);界面照终端腿那份提示说,给更新入口与重试。
   */
  | { kind: 'runtime_upgrade'; message: string; installedVersion: string; supportedFloor: string; unsupportedFrom?: string; unsupportedHintKey?: string }
  /**
   * 起会话途中,到这条会话所在那台机器(`deviceId`)的线断了:换通道(开机时先走咕咕云、隧道通了改走隧道)、
   * 对面重启、网断。引擎那边没坏,这一侧也没有可说的病因 —— ❌ 说成「引擎没能启动」。
   * 线一通就自己再开一次(acp-chat-store `_watchMachineLink`)。只认别的机器上的会话:本机会话没有这条线。
   */
  | { kind: 'connection_lost'; message: string; deviceId: string }
  | { kind: 'generic'; message: string; startupReason?: CodexStartupKind; explanation?: AcpErrorExplanation };

/**
 * What the harness says a failure means (`IAcpBehavior.explainError`): a key of the session catalog and its
 * parameters, carried on the failure's `data.explanation`. The panel shows it in the UI's language.
 */
export type AcpErrorExplanation = { key: string; params?: Record<string, string> };

function explanationOf(error: unknown): AcpErrorExplanation | undefined {
  const cause = error instanceof AcpStartError ? error.runtimeError.cause : undefined;
  const data = cause && typeof cause === 'object' ? (cause as { data?: unknown }).data : undefined;
  const raw = data && typeof data === 'object' ? (data as { explanation?: unknown }).explanation : undefined;
  if (!raw || typeof raw !== 'object' || typeof (raw as { key?: unknown }).key !== 'string') return undefined;
  const params = (raw as { params?: unknown }).params;
  const stringParams = params && typeof params === 'object'
    ? Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    : undefined;
  return { key: (raw as { key: string }).key, ...(stringParams ? { params: stringParams } : {}) };
}

// @@@fail-loud error text (#4657) — 任何到达用户的错误文案都必须携带可归因的真因。
// 结构化错误(BaseError/RPC error)按 message → cause 链 → type → JSON 逐级取真话,
// 不存在压成通用兜底串的路径。cause 链深度有界,防循环引用。
const MAX_CAUSE_DEPTH = 5;

function errorText(error: unknown, depth = 0): string {
  if (error instanceof Error) return error.message || String(error);
  if (typeof error === 'object' && error !== null) {
    const { message, type, cause } = error as {
      message?: unknown;
      type?: unknown;
      cause?: unknown;
    };
    if (typeof message === 'string' && message) return message;
    const tag = typeof type === 'string' && type ? type : undefined;
    if (cause !== undefined && cause !== null && depth < MAX_CAUSE_DEPTH) {
      const causeText = errorText(cause, depth + 1);
      return tag ? `${tag}: ${causeText}` : causeText;
    }
    if (tag) return tag;
    try {
      const json = JSON.stringify(error);
      if (json && json !== '{}') return json;
    } catch {
      // 不可序列化(循环引用等)——落到下面的 String(error),仍然不是通用文案
    }
  }
  return String(error);
}

export function resultError(error: unknown): Error {
  return error instanceof Error ? error : new Error(errorText(error));
}

/**
 * 线断了的那几种失败:session-wire 在线断开时拒掉在途的问(`WireError` `DISCONNECTED`),
 * 或那台机器此刻够不着、开线当场被拒(session-host-client 的 `unreachable`)。
 * 按字段认,❌ `instanceof`:错误可能来自另一份打包进来的 session-wire。
 */
export function isConnectionLostError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  return (name === 'WireError' && code === 'DISCONNECTED') || code === 'unreachable' || code === 'server_outdated';
}

/** @param machine 这条会话所在的那台别的机器;本机会话 = null(线断了照旧按原话说)。 */
export function toLoadError(error: unknown, machine: string | null = null): AcpLoadError {
  const message = errorText(error);
  if (machine && isConnectionLostError(error)) {
    return { kind: 'connection_lost', message, deviceId: machine };
  }
  if (error instanceof AcpStartError && error.errorType === 'auth_required') {
    const cause = error.runtimeError.cause;
    return { kind: 'auth_required', message,
      ...(cause && isCodexRefreshTokenRevoked(cause) ? { signInReason: 'revoked' as const } : {}) };
  }
  if (error instanceof AcpStartError && error.errorType === 'provider_session_missing') {
    return { kind: 'provider_session_missing', message };
  }
  const providerReason = codexStartupKind(error);
  if (isCodexProviderStartupKind(providerReason)) {
    return { kind: 'generic', message, startupReason: providerReason };
  }
  const explanation = explanationOf(error);
  if (error instanceof AcpStartError && error.errorType === 'set_config_failed') {
    return { kind: 'model_unavailable', message, ...(explanation ? { explanation } : {}) };
  }
  const cause = error instanceof AcpStartError ? error.runtimeError.cause : undefined;
  if (cause && typeof cause === 'object' && 'code' in cause && isAgentHomeImportCode(cause.code)) {
    return { kind: 'agent_home_import', message };
  }
  const upgrade = cause && typeof cause === 'object' && (cause as { code?: unknown }).code === 'runtime-version-unsupported'
    ? (cause as { data?: { installedVersion?: unknown; supportedFloor?: unknown; unsupportedFrom?: unknown; unsupportedHintKey?: unknown } }).data
    : undefined;
  if (
    error instanceof AcpStartError
    && error.errorType === 'spawn_failed'
    && typeof upgrade?.installedVersion === 'string'
    && typeof upgrade.supportedFloor === 'string'
  ) {
    return {
      kind: 'runtime_upgrade', message, installedVersion: upgrade.installedVersion, supportedFloor: upgrade.supportedFloor,
      ...(typeof upgrade.unsupportedFrom === 'string' ? { unsupportedFrom: upgrade.unsupportedFrom } : {}),
      ...(typeof upgrade.unsupportedHintKey === 'string' ? { unsupportedHintKey: upgrade.unsupportedHintKey } : {}),
    };
  }
  if (
    error instanceof AcpStartError
    && error.errorType === 'spawn_failed'
    && cause
    && typeof cause === 'object'
    && (
      (cause as { name?: unknown }).name === 'HarnessUpdatingError'
      // `name` does not survive the runtime re-wrap on the way here, so the minted message is
      // the arm that actually fires. It must stay in step with HarnessUpdatingError's prefix.
      || /\bis updating:/i.test((cause as { message?: unknown }).message as string ?? '')
    )
  ) {
    return { kind: 'harness_updating', message };
  }
  if (
    error instanceof AcpStartError
    && error.errorType === 'spawn_failed'
    && cause
    && typeof cause === 'object'
    && (
      (cause as { name?: unknown }).name === 'HarnessNotInstalledError'
      || /\bnot installed:/i.test((cause as { message?: unknown }).message as string ?? '')
    )
  ) {
    return { kind: 'harness_not_installed', message };
  }
  return {
    kind: 'generic', message,
    ...(codexStartupKind(error) ? { startupReason: codexStartupKind(error)! } : {}),
    ...(explanation ? { explanation } : {}),
  };
}
