import type { HarnessPlatform } from '@gugu/session-core/agents/plugins'

/** 平台额度怎么送进这一家(契约见 session-core `HarnessPlatform`)。纯数据:渲染层也 import 它。 */
export const harnessPlatform = {
  kind: 'supported',
  // opencode —— 旋钮是 provider 的 `npm`。它自己文档的原话:「`@ai-sdk/openai-compatible`
  //   (用于 `/v1/chat/completions`);如果模型走 `/v1/responses`,用 `@ai-sdk/openai`」。
  //   实测 opencode 1.18.28 同一份配置只换这一个字段:
  //     `@ai-sdk/openai-compatible` → POST /v1/chat/completions(owner 撞到的那一格)
  //     `@ai-sdk/openai`            → POST /v1/responses
  //   ⇒ 包名由这里的 wireProtocol 查出(helpers/opencode-family-platform-model.ts 的 `OPENCODE_FAMILY_SDK_PACKAGE`)。
  wireProtocol: 'openai-responses',
  protocols: ['openai-responses', 'openai-chat-completions'],
  dialect: 'opencode-config-content',
  injection: {
    tui: {
      // 推理就在用户看的这个进程(2.x 是它自己起的私有子进程)里,配置文档在它 spawn 时进环境 ⇒ 重起就重签。
      credentialSinks: [{ process: 'visibleClient', carrier: 'spawnEnvConfigDocument' }],
      tokenLifetime: 'visibleClient',
      tokenReuseProbe: 'none',
      modelSlots: ['main'],
      wired: true,
    },
    cui: {
      credentialSinks: [{ process: 'acpAdapter', carrier: 'spawnEnvConfigDocument' }],
      tokenLifetime: 'acpAdapterProcess',
      tokenReuseProbe: 'heldRecord',
      modelSlots: ['main'],
      wired: true,
    },
  },
} as const satisfies HarnessPlatform
