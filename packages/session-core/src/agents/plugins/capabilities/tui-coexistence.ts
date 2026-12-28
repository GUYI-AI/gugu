/**
 * TUI 腿的共处通道 —— 与 ACP 腿那条协议通道对称的那一根。
 *
 * 为什么要有这个文件:八维共处能力(见 `session-bundle.ts` 的 `SessionCoexistence`)几乎全建
 * 在 ACP 腿上 —— 走 ACP 的家,`pause` / `observability` / `askUser` 三维由**同一套**协议机制
 * 一次点亮,各家的声明可以照抄同一段依据(见 `impl/cline/index.ts:28` 那段注释)。TUI 腿没有
 * 这样一根主干:回传是有的,但散在各家的 `hooks.ts` / `plugin-file.ts` 里,descriptor 层看不见,
 * 于是「这家到底接没接通」只能靠人肉比对,声明与实现随时会漂。
 *
 * 这里放**中断键**这一条(`SessionTuiInterrupt` + `tuiInterruptWrites`):宿主往 pty 写这一家
 * 自己的中断字节。它是 TUI 腿**唯一**的 `pause` 来源,通道名 `interrupt-key`。
 *
 * ⚠️ 它声明的是「咕咕接没接通」,不是「厂商有没有」。厂商侧归 #3889 的官方证据矩阵。
 */

import type {
  SessionCoexistence,
  SessionTuiInterrupt,
} from './session-bundle';

/** 一次中断要往 pty 写的动作序列(按顺序执行,`delayMs` 是写这一笔**之前**的等待)。 */
export type TuiInterruptWrite = { data: string; delayMs: number };

/**
 * 把中断声明展开成 pty 写入序列。
 *
 * 单独抽出来是为了让「连按几次、隔多久」这件事只有一份实现:宿主那一侧只负责按拍子调
 * `pty.write`,不负责理解某一家的键位语义。
 */
export function tuiInterruptWrites(interrupt: SessionTuiInterrupt): readonly TuiInterruptWrite[] {
  const presses = interrupt.presses ?? 1;
  if (presses < 1) {
    throw new Error(`tui interrupt declares presses=${presses}; must be at least 1`);
  }
  if (presses > 1 && !interrupt.intervalMs) {
    throw new Error('tui interrupt declares presses > 1 but no intervalMs');
  }
  return Array.from({ length: presses }, (_, index) => ({
    data: interrupt.sequence,
    delayMs: index === 0 ? 0 : (interrupt.intervalMs ?? 0),
  }));
}

/** 声明了中断键时 `pause` 该长的样子 —— 各家不要自己手写这个字面量。 */
export const TUI_INTERRUPT_PAUSE: SessionCoexistence['pause'] = {
  kind: 'native',
  channel: 'interrupt-key',
};

/*
 * `askUser` 在 TUI 腿上**没有**对应的主干 —— 这里不给函数,是结论不是遗漏。
 *
 * 这一维要的是**往返**:agent 抛出一个带选项的问题 → 送到界面 → 用户选 → 答案回到 agent。
 * TUI 腿两头都断:
 * - 去程只有一个**布尔通知**。hook 载荷里能表达的只有 `notification_type`
 *   (`helpers/hooks.ts:118 makeNotificationHookCommand` 只造 `idle_prompt` / `permission_prompt`),
 *   问题正文与选项集全在 pty 的像素里,没有结构化出口。旧枚举值全仓
 *   **零生产者**,只是类型里的一个位置。
 * - 回程没有绑定。`sendInput` 能往 pty 写任意字节,但它写的是**终端**,不是某个待决请求 ——
 *   没有 requestId,答案落在哪一问上无从对账;而同一时刻用户自己也在这个终端里打字。
 *
 * 对照 ACP 腿:`acp-agents/session/cell.ts` 的 requestPermission 生成带 options 的**待决请求**,
 * UI 结算后 resolvePermission 按 id 回填 —— 往返是有主体的。TUI 腿缺的正是这个主体。
 *
 * 所以各家的 `askUser` 一律落回 `BASE_SESSION_COEXISTENCE`。
 * ❌ 不许因为「收得到 permission_prompt 通知」就声明 `permission-ask`:那是单向的「它在等人」,
 * 不是「咕咕问得到、答得回」。
 */
