import type { SerializedError } from '@gugu/session-shared';

/**
 * ACP 协议规定的「要先登录」错误码(`RequestError.authRequired` → -32000)。
 * 出处:https://agentclientprotocol.com —— `authenticate` 一节与 RFD `logout-method`
 * (「Subsequent authentication-requiring requests should return `auth_required` error」);
 * SDK 里是 `static authRequired(data, msg) { return new RequestError(-32000, 'Authentication required…', data) }`。
 * claude-agent-acp 在一轮因登录失败时正是用它拒掉 `session/prompt`(`acp-agent.js` 的 `AUTH_REQUIRED_CODE`)。
 */
export const ACP_AUTH_REQUIRED_CODE = -32000;

/**
 * codex app-server 的 `TurnError.codexErrorInfo` 里表示「凭据不被接受」的那一格。
 *
 * 咕咕自己的 codex 桥(`codex-app-server-acp.mjs` 的 `settleAcpIds`)把失败回合的 `turn.error`
 * 原样放进 JSON-RPC 错误的 `data`,于是这一格一路到得了这里。判据与 OpenAI 官方的 codex-acp 同一条
 * (`isAuthenticationRequiredError`: `error === "unauthorized" || httpStatusCode === 401`)。
 * 真机读数(d22,2026-09-24,refresh token 已失效):
 * `{ code: -32603, data: { message: "Your access token could not be refreshed…", codexErrorInfo: "unauthorized" } }`。
 */
const CODEX_UNAUTHORIZED = 'unauthorized';

/**
 * claude-agent-acp 在一轮因 API 报错结束时,用 `-32603` 拒掉 `session/prompt`,并把 Claude Agent SDK 自己的错误类别
 * 原样放进 `data.errorKind`(与终端腿 StopFailure 的 `error` 同一个词表,见 claude/hooks.ts)。这两类是「这份登录不能用了」,
 * 桥自己也把它们归成 `auth_required`;`verification_required` / `cloud_credential_error` 桥明说 `/login` 修不好,不认。
 * 真机读数(mac1,2026-09-30,F83):`{ code: -32603, message: "Internal error: Failed to authenticate. API Error: 403 Request not allowed",
 * data: { errorKind: "authentication_failed" } }`。
 */
const CLAUDE_SIGN_IN_ERROR_KINDS: ReadonlySet<string> = new Set(['authentication_failed', 'oauth_org_not_allowed']);

/**
 * codex 0.156 起,会话开口前先做一次「工作区路由发现」(`wham/accounts/check`,app-server README
 * 「Selected workspace routing」)。那一步被 401 拒时,codex **自己没有**给结构化分类 ——
 * 实测(gugu-walk,codex 0.156.1,本地假端点回 401):
 * `{ code: -32603, data: { message: "workspace routing discovery unauthorized (401)", codexErrorInfo: "other" } }`。
 * 没有结构化信号可用时,只认 codex 这句话里它自己写出的 HTTP 状态「unauthorized (401)」,
 * ❌ 不认「log out」「sign in again」这类会漂的说法。
 */
const CODEX_UNCLASSIFIED_401 = /\bunauthorized \(401\)/i;

const AUTH_ERROR_TYPE = /auth|credential|sign.?in|login/i;

/** The same 401 when it refuses a request instead of a turn: the message alone, with no classification beside it. */
export function isCodexRoutingRefused(cause: SerializedError): boolean {
  return /^workspace routing discovery unauthorized \(401\)$/i.test(cause.message);
}

/** Codex can report this refresh failure without an HTTP/auth classification. */
export function isCodexRefreshTokenRevoked(cause: SerializedError): boolean {
  const data = cause.data;
  const message = data && typeof data === 'object' && !Array.isArray(data)
    ? (data as Record<string, unknown>).message : undefined;
  return [cause.message, message].some(value => typeof value === 'string' && /\brefresh token (?:was |has been )?revoked\b/i.test(value));
}

/**
 * The ACP code, unless the harness names another error in `data.errorType`: Kiro uses -32000 for its own typed failures
 * too (`ModelRegistryUnavailableError`, `McpServersNotReadyError`, ...), while its sign-in refusal carries no `data`.
 * A type that names authentication is still a sign-in failure, whichever harness sent it.
 */
export function isAcpAuthRequired(cause: { code?: unknown; data?: unknown }): boolean {
  if (cause.code !== ACP_AUTH_REQUIRED_CODE) return false;
  const errorType = (cause.data as { errorType?: unknown } | null | undefined)?.errorType;
  return typeof errorType !== 'string' || AUTH_ERROR_TYPE.test(errorType);
}

/**
 * 这次被拒是不是「这家在这台机器上的登录不能用了」(#6264)—— 优先认结构化信号。
 * codex 未分类时,只认明确的 unauthorized (401) 或 refresh token revoked;不泛猜登录指令。
 *
 * 句子会漂(同一件事 codex 有「could not be refreshed」「was already used」等说法,
 * claude 有「Not logged in」「Session expired」),而协议码与错误分类是对方明确给出的契约。
 */
export function isSignInFailure(cause: SerializedError): boolean {
  if (isCodexRefreshTokenRevoked(cause) || isCodexRoutingRefused(cause)) return true;
  if (isAcpAuthRequired(cause)) return true;
  const data = cause.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const record = data as Record<string, unknown>;
  if (typeof record.errorKind === 'string' && CLAUDE_SIGN_IN_ERROR_KINDS.has(record.errorKind)) return true;
  if (record.codexErrorInfo === CODEX_UNAUTHORIZED) return true;
  if (record.codexErrorInfo === 'other' && typeof record.message === 'string' && CODEX_UNCLASSIFIED_401.test(record.message)) {
    return true;
  }
  // 序列化只留一层原始值(`toSerializedError`),嵌套的 `{ httpConnectionFailed: { httpStatusCode: 401 } }`
  // 到不了这里;平铺出来的状态码照认。
  return record.httpStatusCode === 401;
}

/**
 * #3939 Whether the address refused the key this turn carried (HTTP 401/403). It only means something for a key the person typed
 * (a custom model): there is no sign-in to this harness to renew, only the key to change. The signals are structured, as in
 * `isSignInFailure`: the ACP auth code, Claude's SDK error kind, or the HTTP status that Gugu's Codex bridge lifts to
 * `data.httpStatusCode` (`withCodexHttpStatus`).
 */
export function isKeyRefusal(cause: SerializedError): boolean {
  if (isAcpAuthRequired(cause)) return true;
  const data = cause.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const record = data as Record<string, unknown>;
  if (record.httpStatusCode === 401 || record.httpStatusCode === 403) return true;
  return record.errorKind === 'authentication_failed';
}
