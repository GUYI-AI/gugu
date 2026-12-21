import type { MeasureCtx } from '@session-chat/core/define';
import type { ChatTranslator } from '@session-chat/localization';
import type { AgentActivityGroup } from '@session-chat/state/agent-activity';
import { activityTotals } from '@session-chat/state/activity-summary';
import { activityLines } from './activity-lines';

export function activityLabel(group: AgentActivityGroup, t: ChatTranslator, ctx: MeasureCtx) {
  return activityLines([activityTotals(group, t)], ctx);
}
