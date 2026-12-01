import type { AcpStartInput } from './types';

/**
 * @@@system-prompt-channel — 会话级平台自述块是**系统提示词**，只能走系统通道。
 *
 * 它曾经被挂在 `hiddenContext` 上随用户消息一起发出（`sessionPromptPending`）。后果是普通用户消息
 * 在 wire 上变成「用户的话 + 8064 字符系统块」融成的**复合 user turn**：
 *   content[0] = "你能干啥"      content[1] = <gugu_platform>…
 * 于是 ① 任何按「一条消息」读取的地方都认不出它；
 *      ② agent 收到的那段话身份是「用户说的」而不是「系统指令」，它照着里面的话去调工具。
 *
 * `hiddenContext` 本身是正当的——它是**这一条消息自己**的附加上下文（issue context、mention）。
 * 会话级的东西借道它，就是把会话级状态伪装成消息内容。这里让系统提示词回到 `_meta.systemPrompt`，
 * 与 claude 适配器既有的 `{ systemPrompt: { append } }` 同一个信封、同一个键名，❌ 不另发明一个。
 *
 * ❌ 不允许在没有系统通道时"退回"塞进用户消息：那会让「这条会话的 agent 没收到平台块」这件事
 * 以「用户消息里多了 8000 字」的形态存活下去，看着正常、无人报错。
 */
export function sessionOpenMeta(input: AcpStartInput): { _meta?: Record<string, unknown> } {
  // ⚠️ 走用户级载体的那一份(behavior `agent-context-injection` 的 ③)**不进这里**。
  //    同一段字节只去一个地方:进了 `_meta` 又进首轮 = 一场会话里说两遍;两边都不进 = 静默
  //    没送到。路由位就是为了让这件事只有一种可能。
  const platform =
    input.sessionPromptCarrier === 'session-context' ? undefined : input.sessionPrompt?.trim();
  if (!input.sessionMeta && !platform) return {};
  const meta: Record<string, unknown> = { ...(input.sessionMeta ?? {}) };
  // Trusted host scheduling policy is not provider configuration or model context.
  delete meta.guguAssistant;
  if (platform) {
    const existing = meta.systemPrompt;
    const append = isRecord(existing) && typeof existing.append === 'string'
      ? `${existing.append}\n\n${platform}`
      : platform;
    meta.systemPrompt = { ...(isRecord(existing) ? existing : {}), append };
  }
  return { _meta: meta };
}

/**
 * The host supplied this session's credential: a Gugu platform ticket, or the person's own key from a model connection.
 * A refusal then speaks about that credential, never about the harness's sign-in on this machine (#6264).
 */
export function usesHostCredentials(input: { platformAccessSessionId?: string; runContext: { customModel?: unknown } }): boolean {
  return Boolean(input.platformAccessSessionId || input.runContext.customModel);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 运行时分叉(侧边聊天)不能在 provider 那边留下会话历史。
 *
 * 这不是自造的规矩 —— 两家 provider 都为它备了一等开关,而咕咕只做过一半:
 *   - codex:`thread/fork` 的 `ephemeral: true`(官方 app-server 文档:"create an in-memory fork
 *     without adding it to stored thread listings")—— 早就在传,见
 *     `electron/runtime/codex-app-server-acp.mjs` 的 `session/fork` 分支。
 *   - claude:Agent SDK 的 `persistSession`(官方文档:`false` = "disables session persistence to
 *     disk. Sessions cannot be resumed later",默认 `true`)—— **漏了**,于是每开一次侧边聊天,
 *     就在 `~/.claude/projects/<cwd>/` 里留下一份真 transcript。
 *
 * 后果不止「多一条历史」:那份 transcript 与来源会话有 uuid 谱系重叠,外部 fork 捕获扫描
 * (fork-capture)会把它判成「用户在产品外面 fork 的」,补登记成一条正式会话 —— 运行时分叉就这样
 * 冒回了会话列表(#4230)。让 artifact 根本不存在,那条判断就无从发生,捕获逻辑一行都不用改。
 *
 * claude 的 ACP 适配器是三方包,够不着它内部,所以按 ACP extensibility 规范走 `_meta` 的厂商命名
 * 空间:`claudeCode.options` 正是 claude-agent-acp 读出来后**整体展开**进 SDK options 的那一格。
 * 对不认这个命名空间的 agent 是惰性的(codex 的 shim 只读 `_meta.systemPrompt.append`)。
 *
 * ❌ 别退化成「只对某个 provider 加」:走到这里的每一条都是运行时分叉(`forkFromSessionId` 只有
 * 侧边聊天会给),没有哪一条 ACP 分叉是该留历史的。
 */
export function ephemeralForkMeta(
  meta: Record<string, unknown> | undefined
): Record<string, unknown> {
  const base = meta ?? {};
  const claudeCode = isRecord(base.claudeCode) ? base.claudeCode : {};
  const options = isRecord(claudeCode.options) ? claudeCode.options : {};
  return {
    ...base,
    claudeCode: {
      ...claudeCode,
      options: {
        ...options,
        persistSession: false,
      },
    },
  };
}

/**
 * 把一家自己的分叉 `_meta` 并进基础 `_meta` —— **`claudeCode.options` 要逐键合并**,
 * ❌ 不能整块覆盖:基础那份带着 `persistSession: false`(分叉不落库),
 * 覆盖掉的话分叉会在用户自己的 harness 里留下一条会话,而没有任何地方会报错。
 */
export function mergeClaudeOptions(
  base: Record<string, unknown>,
  extra: Record<string, unknown>
): Record<string, unknown> {
  const claudeOf = (meta: Record<string, unknown>): Record<string, unknown> =>
    isRecord(meta.claudeCode) ? meta.claudeCode : {};
  const optionsOf = (meta: Record<string, unknown>): Record<string, unknown> => {
    const claude = claudeOf(meta);
    return isRecord(claude.options) ? claude.options : {};
  };
  const baseOptions = optionsOf(base);
  const extraOptions = optionsOf(extra);
  const baseEnv = isRecord(baseOptions.env) ? baseOptions.env : undefined;
  const extraEnv = isRecord(extraOptions.env) ? extraOptions.env : undefined;
  return {
    ...base,
    ...extra,
    claudeCode: {
      ...claudeOf(base),
      ...claudeOf(extra),
      options: {
        ...baseOptions,
        ...extraOptions,
        ...(baseEnv || extraEnv ? { env: { ...baseEnv, ...extraEnv } } : {}),
      },
    },
  };
}
