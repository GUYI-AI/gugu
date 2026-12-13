import type { Degradation, UnitDelivery } from './session-bundle-delivery';

/**
 * 共处能力 —— 一个会话**已经跑起来之后**,咕咕能不能看住它、打断它、读回它。
 *
 * 与 `units` 的分界:`units` 建模的是咕咕往引擎里**推**什么(MCP、env、模型、提示块的投递通道);
 * 这八条建模的是咕咕对一个活着的会话**能做什么**。两者语义不同,混进同一个字段会让「通道」
 * 和「能力」互相冒充。
 *
 * 为什么八条一起建:它们不是八件事,是同一件事(咕咕的 harness 抽象只覆盖了接入、没覆盖共处)
 * 的八个切面。分期补,等于把「抽象不完备」分八次暴露 —— 那正是要解决的问题本身(#3889)。
 *
 * ⚠️ 声明的是**咕咕接没接通**,不是**厂商有没有**。厂商侧的事实是外部证据,不在本声明里
 * (来自 #3889 的 36 家官方调研)。对照这两者:
 * - 厂商有、咕咕 `none + unverified` = 待办(诚实)
 * - 厂商有、咕咕 `none + unsupported-channel` = **把「我们没接」说成「它做不到」**,违规
 * - 厂商无、咕咕 `native` = 声明了做不到
 */
export interface SessionCoexistence {
  /**
   * 会话暂停 —— agent 停下手里的活,**进程活着、会话还在、能接着说**。
   *
   * ⚠️ 三级术语不许混:暂停(本条)/ 停止(进程没了,输出与状态留着,能否恢复由 history 管)/
   * 移除(全清)。混用会直接导致比错 —— 拿 TUI 的 stopSession 去跟 ACP 的协议 cancel 并排比,
   * 根本不在一级上。
   */
  pause: UnitDelivery<'protocol-cancel' | 'interrupt-key' | 'process-signal'>;

  /**
   * 读侧观测 —— harness 自己报不报「本轮在飞」。
   * 声明的是「咕咕那套会话状态词汇里,哪些它观测得到」,不是「它有没有输出」。
   */
  observability: UnitDelivery<'stream-json' | 'acp-update' | 'event-stream' | 'rpc-stream'>;

  /**
   * 能不能问用户(澄清型) —— agent 想问「选 A 还是 B」时有没有一条通到人的路。
   */
  askUser: UnitDelivery<'mcp-elicitation' | 'native-tool' | 'permission-ask'>;

  /**
   * 能报出什么(MCP / hooks / skill / slash / plugin)。
   * 通道区分获取方式:`config-scan` 扫配置文件(不用启引擎)、`running-engine` 问运行中的引擎
   * (得先开会话)。❌ 读「咕咕注进去的」不等于读「用户自己的」—— 只声明后者。
   */
  introspection: UnitDelivery<'config-scan' | 'running-engine'>;

  /**
   * 历史持久化 —— 咕咕能不能把它的会话历史读回来。
   * ⚠️ 「它自己存到什么程度」(决定 resume 后上下文完不完整)是另一回事,不在本条声明。
   *
   * 唯一判据:core 的 `transcriptSources/` 注册表里有没有它那一份 spec
   * (packages/core/src/local/agent/transcriptSources/index.ts)。声明 native 之前先去加 spec —— 两侧由
   * `tests/unit/core/local/transcriptSources.test.ts` 双向对账,单方面改这一行会红。
   * ⚠️ `'server'` 按 #3889 的口径**不该出现在这里**:云端历史咕咕管不到人家的云,
   * 声明它等于承诺一件做不到的事(纯云端遥控壳那一类就属此列 —— 历史例子 jules 已随 #6097 删)。
   * `'sqlite'` 通用层今天**还没实现**读取路径 —— 声明前先看 core 的
   * `transcriptSource.ts` 里 `TranscriptStorageChannel` 的说明。
   */
  history: UnitDelivery<'jsonl' | 'sqlite' | 'server'>;

  /**
   * 定时自动化 —— 与 hooks 正交(hooks 是「出了 X 就跑」,cron 是「到点就跑」)。
   * ⚠️ `cloud` 对咕咕基本等于没有 —— 咕咕管不到人家的云,声明它只为如实记录,不为依赖。
   */
  cron: UnitDelivery<'local' | 'cloud'>;

  /**
   * 读 agent 的 todo / plan。
   * ⚠️ 结构化数组与纯 markdown 是两回事;另注意「原生有而 ACP 桥不发」的情形确实存在。
   */
  todo: UnitDelivery<'acp-plan' | 'structured-event' | 'markdown'>;

  /**
   * agent memory —— 磁盘上 agent **自己会去读**的文件。
   * ❌ 别跟 `promptBlocks` 混:那是咕咕每次会话注入的提示块,这是引擎自己的记忆文件。
   */
  memory: UnitDelivery<'agents-md' | 'vendor-file'>;
}

export type SessionCoexistenceDimension = keyof SessionCoexistence;

export const SESSION_COEXISTENCE_DIMENSIONS = [
  'pause',
  'observability',
  'askUser',
  'introspection',
  'history',
  'cron',
  'todo',
  'memory',
] as const satisfies readonly SessionCoexistenceDimension[];

const NOT_WIRED: Degradation = {
  code: 'unverified',
  reason: '咕咕尚未接通这一维;厂商侧有没有见 #3889 的官方证据矩阵,勿据本条推断厂商不支持',
};

/**
 * 共处能力的**基类** —— 每一维都是「咕咕还没接」。
 *
 * 这是诚实的默认,不是绿灯:`unverified` 说的是「咕咕没接/没验」,**不是**「厂商做不到」。
 * ❌ 谁都不许把基类里的 `unverified` 改写成 `unsupported-channel` 来「解释」缺失 —— 那正是
 * #3889 方法论红线挡的事:本仓 grep 不到只能证明咕咕没接。
 *
 * 各家适配器只覆盖**自己真接通了**的那几维(`resolveSessionCoexistence` 做合并),
 * 没覆盖的自动落回基类。这样加一维不会同时打破 45 处 descriptor,各家可以各自上线。
 */
export const BASE_SESSION_COEXISTENCE: SessionCoexistence = {
  pause: { kind: 'none', degraded: NOT_WIRED },
  observability: { kind: 'none', degraded: NOT_WIRED },
  askUser: { kind: 'none', degraded: NOT_WIRED },
  introspection: { kind: 'none', degraded: NOT_WIRED },
  history: { kind: 'none', degraded: NOT_WIRED },
  cron: { kind: 'none', degraded: NOT_WIRED },
  todo: { kind: 'none', degraded: NOT_WIRED },
  memory: { kind: 'none', degraded: NOT_WIRED },
};

/** 把某一家的子类声明合到基类上;没声明的维度落回基类(= 尚未接通)。 */
export function resolveSessionCoexistence(
  declared?: Partial<SessionCoexistence>
): SessionCoexistence {
  return { ...BASE_SESSION_COEXISTENCE, ...declared };
}
