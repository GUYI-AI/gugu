import type { AuthStatusModelState } from '@gugu/session-core/workspace-server/agent-config';
import {
  agentAccountForm,
  type AgentCapabilities,
  type AgentPayload,
  type OfferedAgent,
  type DependencyStatus,
} from '@shared/core/agents/agent-payload';

type AuthMethod = Extract<AgentCapabilities['auth'], { kind: 'supported' }>['methods'][number];

/**
 * 产品里真能发起登录的两种方法:
 *  · `cli-login` —— 起一个终端跑厂商的 `<cli> login`(`plugin-host.ts` 的 `buildLoginCommand`);
 *  · `acp-authenticate` —— 起它的 ACP 进程发 `authenticate`,浏览器由厂商自己拉起(#6335)。
 * `api-key` 不在其列:咕咕没有填 key 的界面。
 */
type SignInMethod = Extract<AuthMethod, { kind: 'cli-login' | 'acp-authenticate' }>;

/**
 * 「这一家能不能在咕咕里登录」——**唯一**一份判据。
 *
 * 从前 composer(`initial-session-section.tsx`)和会话页(`acp-chat-panel.tsx`)各写了一遍
 * 同一个 find,空值还一个给 `null` 一个给 `undefined`。现在抽屉的 Account 行是第三处消费者,
 * 再抄一遍就是三种脾气。
 *
 * ⚠️ 判据是「声明了一种**能跑**的登录方法」,❌ 不是「声明了 auth」:只写 `api-key` 的家在产品里
 *    **没有任何可达的登录动作**,给它画一颗「登录」按钮就是 fake。
 * ⚠️ 声明了好几种时取**声明顺序里的第一个** —— 插件把它最推荐的那种写在前面。几种都是同一家的不同账号体系
 *    (CodeBuddy 国际版 / 中国版)时由用户挑,挑的那一步在登录弹窗里(`AgentSignInModal`),读的是下面那份全集。
 */
export function resolveSignInMethod(capabilities: AgentCapabilities | null | undefined): SignInMethod | null {
  return resolveSignInMethods(capabilities)[0] ?? null;
}

/** 这一家能在咕咕里发起的**全部**登录方法,按声明顺序。 */
export function resolveSignInMethods(capabilities: AgentCapabilities | null | undefined): SignInMethod[] {
  // `auth?.` 而不是 `auth.` —— payload 里这一格总在,但调用点拿到的可能是一份**部分**
  // capabilities(测试夹具、以及 providerError 时被刻意打成 null 的那条路)。少了这个 `?`
  // 整个 composer 会在渲染里摔掉。
  if (capabilities?.auth?.kind !== 'supported') return [];
  return capabilities.auth.methods.filter(
    (m): m is SignInMethod => m.kind === 'cli-login' || m.kind === 'acp-authenticate'
  );
}

/**
 * Account 行的四态。
 *
 * `checking` 与 `unknown` **不是**一回事,所以没有合成一个:前者是「还没读到」(探测在途),
 * 后者是「读了,但判不出」(harness 自己答 unknown / CLI 解析不出 / 配置根被挪走)。
 * 把在途渲染成「未知」= 拿一个没有的读数冒充读数。
 */
type AccountStatus = 'signed-in' | 'signed-out' | 'expired' | 'unknown' | 'checking';

export type AccountRow = {
  method: SignInMethod;
  status: AccountStatus;
  /** harness 自报的账号标识。不是每家都给,给不出就是 null,❌ 不编一个。 */
  account: string | null;
  /** harness 自己那句原话(为什么没登上 / 为什么判不出)。 */
  message: string | null;
  /** 没装的家登录跑不起来(`hostCli` 解析不出) ⇒ 按钮不给点,并说清先装。 */
  canSignIn: boolean;
};

/** 这一家能在咕咕里登录的那一份:方法,与这一家装没装(没装就登不了)。 */
type AccountTarget = {
  method: SignInMethod;
  installStatus: DependencyStatus | undefined;
};

export function resolveAccountTarget(
  agent: Pick<OfferedAgent, 'capabilities' | 'status'>
): AccountTarget | null {
  const method = resolveSignInMethod(agent.capabilities);
  return method ? { method, installStatus: agent.status } : null;
}

/**
 * 这一家在「连接」里有没有一条能走通的路(owner 2026-11-12:「任意 agent 都能有登录选项」)——
 * 资源库详情的「连接」一节、订阅页那一行、新建任务的「去登录」与会话的「重新登录」都问这一处。
 *  · 有连接可管:Claude / Codex 的多账号,或声明了 API Key 连接的家;
 *  · 或能在咕咕里登录它 CLI 自己那一份(`cli-login` / `acp-authenticate`)。
 * 两样都没有 ⇒ false:❌ 摆一颗点了登不上的按钮。
 */
export function agentOffersConnections(
  agent: Pick<OfferedAgent, 'id' | 'capabilities' | 'status'> | null | undefined
): boolean {
  return agentAccessMethods(agent).length > 0;
}

/**
 * The engine's only account is its CLI's own sign-in: no accounts kept side by side (Claude / Codex / Antigravity) and
 * no API key. Then there is nothing to choose between, so the panel is one row with one button, and "go sign in"
 * opens the sign-in itself.
 */
export function agentSignsInOnly(
  agent: Pick<OfferedAgent, 'id' | 'capabilities' | 'status'> | null | undefined
): boolean {
  return !!agent && agentAccountForm(agent) === null && resolveAccountTarget(agent) !== null;
}

/** The ways the connection panel offers, in its order; empty = no panel. */
function agentAccessMethods(
  agent: Pick<OfferedAgent, 'id' | 'capabilities' | 'status'> | null | undefined
): Array<'account' | 'api-key'> {
  if (!agent) return [];
  const form = agentAccountForm(agent);
  const methods: Array<'account' | 'api-key'> = [];
  if (form?.accounts || resolveAccountTarget(agent)) methods.push('account');
  if (form?.vendorKey) methods.push('api-key');
  return methods;
}

export function accountRowOf(
  target: AccountTarget,
  auth: AuthStatusModelState | null | undefined
): AccountRow {
  const base = { method: target.method };
  const canSignIn = target.installStatus === 'available';
  const status = auth?.status;
  if (!status) return { ...base, status: 'checking', account: null, message: null, canSignIn };
  switch (status.kind) {
    case 'authenticated':
      return { ...base, status: 'signed-in', account: status.account ?? null, message: null, canSignIn };
    case 'unauthenticated':
      return {
        ...base,
        // #6264 凭据还在、真用时被拒了:「登录已失效」,❌ 与「没登录过」说成一回事。
        status: status.reason === 'expired' ? 'expired' : 'signed-out',
        account: null,
        message: status.message ?? null,
        canSignIn,
      };
    case 'unknown':
      return { ...base, status: 'unknown', account: null, message: status.message ?? null, canSignIn };
  }
}

/**
 * 这条登录方法在这份 CLI 上跑不通(`unsupportedFrom`)时，让人自己在终端里敲的那条命令;跑得通(或版本读不出)为 null。
 * 版本是这一家的安装读数，与资源库里显示的是同一个。
 */
export function signInManualCommand(
  method: SignInMethod | undefined,
  agent: Pick<AgentPayload, 'version' | 'command' | 'id'> | null | undefined
): { command: string; version: string } | null {
  if (method?.kind !== 'cli-login' || !method.unsupportedFrom || !agent?.version) return null;
  if (compareVersions(agent.version, method.unsupportedFrom) < 0) return null;
  const cli = agent.command?.split(/[\\/]/).filter(Boolean).pop() || agent.id;
  return { command: [cli, ...(method.manualArgs ?? [])].join(' '), version: agent.version };
}

/** `x.y.z` 逐段比数值;读不出的段当 0。 */
function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.replace(/^v/, '').split(/[.-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i += 1) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
