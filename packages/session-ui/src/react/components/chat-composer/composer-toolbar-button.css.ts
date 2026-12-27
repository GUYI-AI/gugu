import { style } from '@vanilla-extract/css';
import { vars } from '@session-ui/theme/core/contract/contract.css';
import { tokenVars } from '@session-ui/theme/tokens.css';

/**
 * 附件键 —— 静止时退到次级灰(与同排触发器同一档,见 `agentTrigger` 抬头)。
 * ghost 变体本身不定颜色,不写这一条它就继承正文色,在整排压灰之后反而成了最黑的那个。
 *
 * ⚠️ 形见 @@@bottom-row-shape:2026-09-22 起它不再是正圆,与同排触发器一起走 `radiusMd`。
 * (导出名里的 `Round` 是那一版留下的,改名要动消费点,留着并在这里注明。)
 */
export const attachButtonRound = style({
  borderRadius: tokenVars.radiusMd,
  // A tap leaves :hover behind on a touch screen: only a pointer that hovers gets it.
  '@media': { '(hover: hover)': { selectors: { '&&:hover': { color: vars.foreground } } } },
  selectors: {
    '&&': { color: vars.foregroundMuted },
  },
});
