import type { AgentCapabilities } from '@shared/core/agents/agent-payload';
import type { HarnessCatalogState } from '@renderer/lib/stores/use-harness-model-catalog';

/**
 * 这条腿上「要不要去登录」的**唯一**一份判据(#6335)—— 按**这条腿跑的那个程序**问。
 *
 * 一家的两条腿可以是两个不共享登录的程序(Antigravity:通用模式 `agy_acp_server`、编程模式 `agy`)。
 * 模型目录探针起的是主程序,它的 `auth-required` 说的是**主程序**登没登 —— 拿它去拦编程模式,
 * 就是「聊天面板没登 ⇒ 让你去登终端那个」或「终端那个没登却一声不吭」,两头都错。
 *
 *  · 这条腿由一个声明了自己登录的伴随程序跑(`target.program` 在场)⇒ 「没登录」只看**那个程序**的读数:
 *    明确读到「没登录」才算,`unknown` / 在途一律不算 —— 判不出不是没登录。
 *  · 否则是主程序的目录读数(`auth-required`)。
 *
 * 「没登录」给模型清单里的登录入口(`signIn`);**弹窗**(`prompt`)另要 `vendorAccount === 'required'` ——
 * 那是关于这家的固定事实(给足三方 key 也跑不起来),两条腿同一个判据。
 *  · ❌ 只看「没登录」会误伤:咕咕的平台模型和用户自己的 API key 模型都不走厂商账号。Antigravity 正是活例子:
 *    agy 没登 Google 时,读数是「没登录」,而自定义模型经它的网关照样跑完一轮(`vendorAccount` 那条证据)。
 *    copilot 同理:README 写着要订阅,实测只给 `COPILOT_PROVIDER_*` 照样跑。
 *  · ❌ 只看 `vendorAccount` 会烦人:已经登好的用户每切一次都要被打断一次。
 *  · ⚠️ `unverified` 不弹 —— 但那是「不知道」,不是「不需要」。把一家改成 `required` 或 `not-required`,
 *    都要先拿出一次真跑的读数(`vendor-account-conformance` 那卷钉着)。
 */
type LegLoginGate = {
  /** 切到这一家时弹一次「需要先登录」。 */
  prompt: boolean;
  /** 模型清单里给一条「去登录」的入口。 */
  signIn: boolean;
  /** 提示里列出的登录方式名。 */
  methodNames: string[];
};

export function resolveLegLoginGate(input: {
  capabilities: AgentCapabilities | null | undefined;
  catalogState: HarnessCatalogState;
  target: { program: string | undefined; method: { name: string } } | null;
  /** `target.program` 那个程序的登录读数(`useAgentAuthStatus(providerId, program)`);主程序那一路不读它。 */
  programStatus: { kind: 'authenticated' | 'unauthenticated' | 'unknown' } | null | undefined;
}): LegLoginGate {
  const { capabilities, catalogState, target, programStatus } = input;
  const vendorRequired = capabilities?.vendorAccount?.kind === 'required';
  if (target && target.program !== undefined) {
    const signedOut = programStatus?.kind === 'unauthenticated';
    return { prompt: vendorRequired && signedOut, signIn: signedOut, methodNames: signedOut ? [target.method.name] : [] };
  }
  const authRequired = catalogState.kind === 'auth-required';
  return {
    prompt: vendorRequired && authRequired,
    signIn: authRequired && target !== null,
    methodNames: authRequired ? catalogState.authMethods.map((method) => method.name) : [],
  };
}
