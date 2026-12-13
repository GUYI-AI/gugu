import type { HarnessSessionSurface } from './session-bundle-delivery';

/**
 * Static provider capability for short-lived platform credentials.
 *
 * This is deliberately separate from the host runtime lease record: it says how a harness
 * consumes a credential and which recovery shape is supported, never whether a token is valid.
 */
export type SessionCredentialLifecycle = {
  /**
   * How the harness gets its gateway credential — always from the host, per request, so a lease is renewed or
   * rotated behind the live process and never needs a reopen.
   * `credential-proxy` = the harness sends its requests to the host's loopback relay with the host secret.
   * `credential-helper` = the harness talks to the gateway itself and runs a ticket command before a request once
   *   its last ticket is due (for a harness that treats a loopback base URL as a local model server: hermes).
   */
  delivery: 'credential-proxy' | 'credential-helper';
  recovery: 'reopen' | 'none';
  inferenceOwner: 'provider-process' | 'app-server-process-thread' | 'serve-process-descendants';
  reopenEntry: 'host-session-reload';
  /**
   * What a cross-billing model reload does with the native provider session.
   * `preserve` = 原样续接同一条原生会话。
   * `replace` = 原生会话记着的模型在另一条计费路上断言不掉,只能换一条新的原生会话;历史仍在咕咕的会话记录里,
   *   harness 自己的上下文从零开始。
   * `fork` = 原生会话不能换路续接,但能在新路的进程里分叉出一条带着全部历史的新原生会话(同一个 agent,
   *   上下文都在);此后这条会话就续接分叉出来的那条。
   */
  sourceChangeSession: 'preserve' | 'replace' | 'fork';
};

/**
 * ACP 腿跑在一份咕咕自有的配置根上 —— 环境变量名 + 相对 `GUGU_HOME` 的路径段。
 *
 * 声明它的家,ACP 腿看见什么(provider、模型声明、登录态)由这份根决定,而不是用户自己的默认根;
 * 所以「这条腿能选哪些模型」的目录探针也必须指到这里,两处读的是同一个事实。
 */
export type AcpConfigRoot = {
  envVar: string;
  guguHomePath: readonly string[];
};

export type SessionCredentialLifecycleBySurface = Partial<
  Record<HarnessSessionSurface, SessionCredentialLifecycle>
>;
