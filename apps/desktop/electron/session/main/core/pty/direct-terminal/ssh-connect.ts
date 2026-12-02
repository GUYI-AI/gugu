/**
 * #6264 经 SSH 直连那台机器(端口转发)时,宿主给的「怎么连」与 ssh 问人的通道(askpass)。
 * 实现见 electron/server/ssh-machines.ts(连法)与 electron/server/ssh-prompts.ts(askpass)。
 */
// 形状搬到了 src/session/shared(宿主实现、会话页引擎调用的契约);这里转出,会话页这一侧的引用不变。
export type { DirectTerminalCommand } from '@shared/direct-terminal-link';
export type { DirectTerminalAskpass, SshPromptOutcome } from '@shared/ssh-prompt';
