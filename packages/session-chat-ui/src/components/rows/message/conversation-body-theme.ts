import { buildChatTheme } from '@session-chat/core/config';
import type { MeasureCtx } from '@session-chat/core/define';

/** Second level of the run log: its rows start where the tally's words start (chevron 12 + gap 8 past the bubble's text inset). */
export const PROCESS_TEXT_X = { desktop: 16, phone: 12 } as const;
export const PROCESS_CHILD_X = { desktop: 36, phone: 32 } as const;
export const surfaceOf = (ctx: Pick<MeasureCtx, 'theme'>) => ctx.theme.layout?.phone ? 'phone' as const : 'desktop' as const;
export const PROCESS_CHILD_ROW_H = { desktop: 26, phone: 32 } as const;
export const PROCESS_CHILD_GAP = { desktop: 0, phone: 4 } as const;
export const PROCESS_CHILD_PANEL_PAD = 12;
/** A row and its box fit the 252 window together, clear of both fades. */
export const PROCESS_CHILD_PANEL_LINES = { desktop: 9, phone: 8 } as const;
const themes = new WeakMap<object, MeasureCtx['theme']>();

/** Never larger than the tally above it: names 13/20, code 12/18. */
export function processChildTheme(ctx: Pick<MeasureCtx, 'theme'>): MeasureCtx['theme'] {
  const known = themes.get(ctx.theme);
  if (known) return known;
  const { config, layout } = ctx.theme;
  const role = (name: 'body' | 'inline-code' | 'code', size: number, lineHeight: number) => ({ ...config.roles[name], size, lineHeight });
  const theme = buildChatTheme({ ...config, roles: { ...config.roles, body: role('body', 13, 20),
    'inline-code': role('inline-code', 12, 20), code: role('code', 12, 18) } }, layout);
  themes.set(ctx.theme, theme);
  return theme;
}
