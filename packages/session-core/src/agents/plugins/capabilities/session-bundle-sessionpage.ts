import type { HarnessSessionSurface } from './session-bundle-delivery';

export type SessionpageSessionSurface = Extract<HarnessSessionSurface, 'acp' | 'tui'>;

/**
 * 注入时机档 —— 分界线只有一条:**模型看见这条消息的时刻**(spec session-injection)。
 * `next-tool-call` = 当前循环的下一个工具边界就看见;`idle-only` = 整轮结束后才看见。
 * ❌ 不按"字节被谁收下、排在哪个队列"分档:那是管子,不是可观测行为。
 */
export type SessionpageInjectionTiming = 'next-tool-call' | 'idle-only';

/**
 * 一家 harness 在一个 sessionpage surface 上的注入时机声明。
 *
 * 声明只能来自专项证据(#4472 判据:走 provider 自己的控制通道、不另起 provider 进程、
 * 第一轮里的模型看得见后来消息,三条同时成立),`evidence` 必须是可复核坐标
 * (URL 或 `owner/repo@sha`,见 {@link hasCitedEvidence})——与 `sessionTuiInterrupt` 同一道闸:
 * 填不出出处 = 还没取证 = 这一格不该声明,让它落回缺省的最保守 `idle-only`。
 */
export interface SessionpageInjectionDeclaration {
  timing: SessionpageInjectionTiming;
  evidence: string;
  /**
   * 这一格的**已知偏差** —— 实测到、但两档模型装不下的形状,记在声明上让读者看得见:
   * 例如「稳定晚一个工具边界才可见」(仍属 next-tool-call,但与'下一个边界'的字面有稳定偏差)、
   * 「busy 时第二条 prompt 被 4xx 且 SDK 吞成静默成功 ⇒ ❌ 不可升档」(缺陷,声明必须停在 idle-only)。
   * ⚠️ 它**不是第三档**:分界线只有「模型看见它的时刻」(owner 裁决),路由只读 `timing`;
   * 这一格只是警示标签,防止「droid 的绿」和「claude 的晚一个」在声明面上看起来一样。
   */
  deviations?: string;
}

/**
 * 这家 harness 的**可见终端**对用户键入的解析约束。
 *
 * 一次提交是**两个**用户事件:先是正文,再是提交键。宿主把两者写进 harness 的 stdin 时,如果它们
 * 挨得足够近以至于 harness 一次 read 就全收走,而这家的 TUI 又拿提交键去结算一个尚未收下正文的
 * composer,那么**整条提交就没了 —— 没有报错、没有回显、什么都不留**(Codex,#4525)。反过来也一样:
 * 提交键之后紧跟的输入被并进它要提交的那一行(OpenCode 1.18 键入时,#5588;OpenCode 终端现经 `nativeInput` 进消息,不再键入)。所以提交键与**两边**相邻的写入都
 * 保持这个间隔。这不是投递层的忙闲探测,也不是「等它准备好」:其余字节照旧立即写出,只是让提交键
 * 保持成一个可分辨的事件。
 *
 * 缺席 = 这家没有这条约束 ⇒ 零延迟,与今天逐字节直写完全一致。**❌ 不给通用默认值**:没有哪家
 * 该为别家的解析缺陷付延迟,谁量到谁声明。
 */
interface SessionpageTerminalInputDeclaration {
  /**
   * 提交键与它前后相邻写入之间必须保持的最小间隔(毫秒)。取值要**大于实测的失败上界**,
   * 并把测量本身写进 `evidence`。
   */
  submitSeparationMs: number;
  /** 可复核坐标(URL 或 `owner/repo@sha`),与 injection 同一道闸。 */
  evidence: string;
  /** 阈值是怎么量出来的、怎么重量 —— 一个带出处的常数是工程,一个裸 sleep 是迷信。 */
  measurement: string;
}

/**
 * The terminal leg takes Gugu's messages through the harness's own input API instead of typed keys: an extension
 * loaded into the harness holds a long poll on the host's hook server and submits each message it is handed
 * (contract: `agents/native-input.ts`). With it nothing is written to the PTY, so a person's half-typed line and a
 * delivered message never meet.
 */
interface SessionpageNativeInputDeclaration {
  channel: 'harness-extension';
  /** 可复核坐标(URL 或 `owner/repo@sha`):这家的扩展能在 TUI 那条会话里提交一条消息、并拿回接纳回执。 */
  evidence: string;
}

interface SessionpagePromptInputDeclaration {
  multiline: 'bracketed-paste' | 'plain';
  evidence: string;
}

export interface SessionpageSessionIntegration {
  identity: 'addressable' | 'none';
  messageTransport: 'router' | 'local-session' | 'none';
  /**
   * 入站可达性 —— 这条腿**收不收得进**消息。与 `identity`(给不给身份)和出站能力(MCP 工具进没进
   * 模型的工具表)**正交**:三者可以任意组合,而此前的词表说不出「有身份 · 能往外发 · 收不进来」那一格。
   *
   * 为什么必须单独一轴,而不是把 `messageTransport` 改成 `'none'`:后者被
   * `canProvisionSessionpageAgent` 同时读着,一说"无入站"就连**身份供给**一起否掉,
   * 把 #4403 买到的 MCP 载体与身份自述一并丢掉(kimi tui 实例,#4670)。
   *
   * 也不能从 `capabilities.prompt.kind === 'none'` **推**出来:那是 provider 级的**启动首句**通道声明,
   * 而这一轴是 per-surface 的入站事实;`none` 有两种成因(无状态一次性引擎 / 实测没有非-PTY 通道),
   * 其中前者并不蕴含"收不进"。跨轴推断正是本仓在注入档位上明令禁止的那种(spec session-injection)。
   *
   * 缺席 = `'deliverable'`。⚠️ 这条默认与本仓「缺席 = 最保守」的惯例**相反**,是有依据的:
   * 现存 51 个 `addressable` 格的入站早已被各自的投递读数证实,把它们一律降成"收不进"才是编造。
   * 由 meta 判据钉住:声明 `'none'` 的格必须是显式写下的。
   */
  inbound?: 'deliverable' | 'none';
  hostAdapter?: Exclude<SessionpageHostAdapter, 'provider-session-bundle'>;
  /** 见 {@link SessionpageTerminalInputDeclaration};只有可见终端(tui)这一行用得上。 */
  terminalInput?: SessionpageTerminalInputDeclaration;
  /** 见 {@link SessionpageNativeInputDeclaration}:有它,这条腿就不再往 PTY 打字;与 `terminalInput` 互斥。 */
  nativeInput?: SessionpageNativeInputDeclaration;
  /** 多行正文在可见终端中的编码；缺席保持 bracketed-paste 兼容默认。 */
  promptInput?: SessionpagePromptInputDeclaration;
  /**
   * 消息注入时机 —— 与 identity/messageTransport 同一张每家一行的表的第三轴:
   * 前两轴回答「能不能被寻址/能不能收消息」,这一轴回答「模型什么时候看见」。
   * 缺席 = 未判定 → 内核按最保守的 `idle-only` 处理(❌ 不推断升档)。
   * 升档 = 改这一格并携证据,内核与注入下水道零 diff(spec session-injection 的加家判据)。
   */
  injection?: SessionpageInjectionDeclaration;
  /**
   * 这一格为什么关着 —— provider 自述的一句原因。它从前接在对话页创建的 fail-loud 口(`messageTransportError`)
   * 后面;那条入口随 gugu-dev#181 收成会话页后已删,此刻没有界面读它。
   *
   * 为什么是**自由字符串**而不是复用 units 的结构化 {@link Degradation}:格的关闭跨了 code 枚举
   * 说不出的类别。grok 就是活证——tui 那格是「未从发布源实测过」(≈unverified),而 acp
   * 那格能力齐备(mcp/model/autonomy/promptBlocks 全 native),只是首轮路由还没接、要与 #4653 链
   * 一起落地,是**被门控**而非 unverified/upstream-broken。硬套 code 只能撒谎。⇒ 单元用 code、
   * 格用一句话,是两笔不同的账,❌ 别把 unit 的词表铺过来。
   */
  reason?: string;
}

/** Host transport topology for a session-TUI session; provider selection remains in the registry. */
export type SessionTuiHostAdapter =
  | 'provider-session-bundle'
  | 'claude-rendezvous-v1'
  | 'codex-app-server-v1'
  | 'kimi-web-rest-v1'
  | 'droid-daemon-v1'
  | 'opencode-serve-attach-v1';

export type SessionpageHostAdapter = SessionTuiHostAdapter;

export type SessionTuiDeliveryToolNames = {
  message: string;
};

/**
 * 这家**对外提供**终端腿吗 —— 即 `buildPromptCommand` 会不会真的替它拉起一条 pty。
 *
 * ⚠️ 判据不是「有没有 `behavior.prompt.buildCommand` 这个函数」。两者会分叉:一个家可以
 *    留着构造函数(登录那条路要用、或那条腿是**暂不开启**的特性)却不声明这条腿,此时
 *    `PluginHost.buildPromptCommand` 会先 `capability-unsupported` 挡回去,那个函数
 *    **运行期永远不会被调用**。拿「函数在不在」当判据,就会去要求一条到不了的腿。
 *
 * 只此一处定义:这条规则此前在 plugin-host / registry / capability-bundle / 各测试里各写一遍,
 * 抄漏一处就是判据与运行时说两套话。
 */
/**
 * 这一格声明的注入时机 —— 「忙时这家能不能把一句话插进当前回合」的**唯一**读取口:投递、扩展插话、
 * 排队提示的立即发送都读它(#6574)。声明缺席 = 未判定 ⇒ 最保守的 `idle-only`,❌ 从别的格推断升档。
 * 这家具体怎么插(原生 steering、并发 prompt、工具边界打断)是运行时的事,不在这里分。
 */
export function declaredInjectionTiming(
  integration: Pick<SessionpageSessionIntegration, 'injection'> | undefined,
): SessionpageInjectionTiming {
  return integration?.injection?.timing ?? 'idle-only';
}

export function declaresSessionTuiLeg(descriptor: {
  surfaces: readonly string[];
  sessionpage: Record<string, unknown>;
}): boolean {
  if (descriptor.surfaces.includes('tui')) return true;
  // app-server 那类家没有独立的 'tui' surface,终端腿挂在 sessionpage 上。
  return descriptor.surfaces.includes('app-server') && Boolean(descriptor.sessionpage['tui']);
}

/**
 * TUI 腿的中断键 —— 宿主往 pty 写的原始字节。
 *
 * ⚠️ 三级术语不许混(见 `SessionCoexistence.pause` 的注释):这里做的是**暂停** —— agent 停下
 * 手里的活,进程活着、会话还在、能接着说。它**不是** `stopSession`(进程没了),更不是删除。
 *
 * ⚠️ 键位是**厂商事实**,必须逐家取证再填:各家把 Esc / Ctrl-C 绑到了不同语义上 —— 有的家单按
 * Esc 只清输入框、双击才中断,有的家 Ctrl-C 直接退进程。填错的代价不是「没反应」,是**把用户
 * 的会话杀了**却在界面上报「已暂停」。因此本类型强制带 `evidence`:填不出出处 = 还没取证 =
 * 这一家不该声明 `pause`。
 */
export interface SessionTuiInterrupt {
  /** 原始字节序列。ESC = `'\u001b'`,Ctrl-C = `'\u0003'`。 */
  sequence: string;
  /** 连按次数。缺省 1;>1 用于「单按只清输入框、双击才中断」的家。 */
  presses?: number;
  /** 连按之间的间隔(毫秒)。`presses > 1` 时必填 —— 连着写两个字节多半会被当成一次按键。 */
  intervalMs?: number;
  /**
   * 这个键位的**厂商出处**:官方文档 URL / 键位表 / 源码位置,外加取证日期。
   *
   * 不是形式主义:护栏里写死的外部事实会过期(上游改键位不会通知我们),留出处才让下一个人
   * 有得核。❌ 不许填「实测」「应该是」这类无从复核的话。
   */
  evidence: string;
}

/**
 * 终端里的原生提问选择器能从咕咕的提问卡回答(#6798、#7035):宿主往 pty 写一次 `cancel` 关掉选择器,
 * 等记录里这道题有了结果,再把用户的回答当一条普通消息发给 agent。拒答 = 只关掉选择器。
 * 终端前的人照旧用原生选择器,这条路不碰它。
 *
 * 只声明一个键:取消的语义每家都有,按键的布局才是各家各样的 —— ❌ 再按选项去编键序。
 */
export interface SessionTuiQuestionAnswer {
  /** 关掉选择器的那个键的字节(Claude 是 Esc)。 */
  cancel: string;
  /** 写完取消键后,终端连续这么久没有新输出才算重画完(毫秒)。 */
  settleMs: number;
  /** 最多等这么久的重画(毫秒);等不到 ⇒ 报错,不发回答。 */
  maxWaitMs: number;
  /** 取消键的厂商出处,规则同 `SessionTuiInterrupt.evidence`。 */
  evidence: string;
}
