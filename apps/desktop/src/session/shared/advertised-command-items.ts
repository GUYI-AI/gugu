import { commandToken } from '@gugu/session-core/acp/commands';
import type { SessionpageAdvertisedCommand } from '@gugu/session-core/session-record/contract';

/**
 * An agent's advertised commands as offered to both renderers (`commandToken`: the text the agent has to receive).
 *
 * A name is offered once, as first advertised. A harness may advertise a name more than once: Antigravity lists a skill
 * from `config/skills/` and again from each `config/plugins/<p>/skills/` (mostly the same file, sometimes another skill).
 * Whichever line is picked, the agent receives the same `/name` and its model picks among the copies itself, so one line
 * per name is all the menu can offer; the first is the one the agent lists first. The name is also the line's id, and two
 * lines with one id share a row key in the menu's list.
 */
export function advertisedCommandItems(commands: readonly { name: string; description: string; inputHint?: string }[]): SessionpageAdvertisedCommand[] {
  const offered = new Set<string>();
  const firsts = commands.filter((command) => {
    if (offered.has(command.name)) return false;
    offered.add(command.name);
    return true;
  });
  return firsts.map((command) => ({
    name: command.name,
    // 发出去的原文由 ACP 领域规则算:裸名配 `/`,自带 sigil 的(codex 的 `$skill`)原样。
    // 编辑器只负责把这个字符串插进去,❌ 它不许自己拼前缀。
    token: commandToken(command.name),
    description: command.description,
    // reducer 早就把 `input.hint` 采下来了(acp/reducer/reducer.ts);缺席就是「不吃参数」。
    ...(command.inputHint ? { inputHint: command.inputHint } : {}),
  }));
}
