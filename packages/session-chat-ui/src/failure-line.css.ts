import { style } from '@vanilla-extract/css';
import { vars } from '@session-chat/styles/theme.css';

/**
 * @@@failure-line - the one look of a failure, wherever it happens (session rows in Solid, chat rows in React): a 2 px red
 * rule, a red word for what did not happen, the error as the failing side wrote it, at most one action. The raw text is
 * never reworded (the measured session row clamps a long one to two lines and opens it in place). The classes live with
 * the turn outcome row, which drew this first.
 */
export { failureRule, failureBadge } from './components/rows/turn-outcome/turn-outcome.css';

/** The raw error after the red word: muted, so the word reads first. */
export const failureRaw = style({ color: vars.fgMuted });
