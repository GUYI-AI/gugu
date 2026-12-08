import type { AgentCapabilities } from '@shared/core/agents/agent-payload';
import type { HarnessCatalogState } from '@renderer/lib/stores/use-harness-model-catalog';

/**
 * 「要不要去登录」的**唯一**一份判据:看这一家模型目录的读数(`auth-required`)。
 *
 * 「没登录」给模型清单里的登录入口(`signIn`);**弹窗**(`prompt`)另要 `vendorAccount === 'required'` ——
 * 那是关于这家的固定事实(给足三方 key 也跑不起来)。
 *  · ❌ 只看「没登录」会误伤:咕咕的平台模型和用户自己的 API key 模型都不走厂商账号。Antigravity 正是活例子:
 *    agy 没登 Google 时,读数是「没登录」,而自定义模型经它的网关照样跑完一轮(`vendorAccount` 那条证据)。
 *    copilot 同理:README 写着要订阅,实测只给 `COPILOT_PROVIDER_*` 照样跑。
 *  · ❌ 只看 `vendorAccount` 会烦人:已经登好的用户每切一次都要被打断一次。
 *  · ⚠️ `unverified` 不弹 —— 但那是「不知道」,不是「不需要」。把一家改成 `required` 或 `not-required`,
 *    都要先拿出一次真跑的读数(`vendor-account-conformance` 那卷钉着)。
 */
type VendorLoginGate = {
  /** 切到这一家时弹一次「需要先登录」。 */
  prompt: boolean;
  /** 模型清单里给一条「去登录」的入口。 */
  signIn: boolean;
  /** 提示里列出的登录方式名。 */
  methodNames: string[];
};

export function resolveVendorLoginGate(input: {
  capabilities: AgentCapabilities | null | undefined;
  catalogState: HarnessCatalogState;
  /** 这一家能在咕咕里发起的登录方法;没有就不给入口。 */
  signInMethod: { name: string } | null;
}): VendorLoginGate {
  const { capabilities, catalogState, signInMethod } = input;
  const authRequired = catalogState.kind === 'auth-required';
  return {
    prompt: capabilities?.vendorAccount?.kind === 'required' && authRequired,
    signIn: authRequired && signInMethod !== null,
    methodNames: authRequired ? catalogState.authMethods.map((method) => method.name) : [],
  };
}
