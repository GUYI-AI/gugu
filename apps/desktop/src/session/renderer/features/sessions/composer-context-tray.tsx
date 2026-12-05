import { Users } from '@/lib/icons'
import { sessionComposerTrayTriggerClassName } from './session-composer-styles';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

/**
 * 这次建的 agent 进哪个群(在群里派任务 / 群成员里点的「新建 Agent」):建好就进群,结果回这个群。
 * gugu-dev#181:❌「不加入」—— 不进群,结果就回不来。只是一枚说明,不是选择。
 * 读成「加入：群名」(#2548 mock v33 派智能体)。
 */
export function ComposerBirthGroupChip({ name }: { name: string }) {
  const { translate } = useSessionMessages();
  return (
    <span className={sessionComposerTrayTriggerClassName} title={translate('newAgent.birthGroupHint')} data-testid="composer-birth-group">
      <Users className="size-3 shrink-0" />
      <span className="max-w-[200px] truncate">{translate('newAgent.birthGroup', { name })}</span>
    </span>
  );
}
