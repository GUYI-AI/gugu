import { observer } from 'mobx-react-lite';
import { useEffect, useRef } from 'react';
import { focusSessionComposer } from '@renderer/features/sidebar/session-keyboard-nav';
import { getProjectStore, projectViewKind } from '@renderer/features/projects/stores/project-selectors';
import { projectDraftKey } from '@renderer/features/sessions/composer-drafts';
import {
  sessionComposerDockBandClassName,
  sessionComposerDockedWidthClassName,
} from '@renderer/features/sessions/session-composer-styles';
import { AgentCreationComposer, useAgentCreationTarget } from '@renderer/features/sessions/agent-creation-block';
import { openGroupFolder } from '@renderer/features/sessions/group-agent-folder';
import { accountProjectsStore } from '@renderer/features/projects/stores/account-projects-store';
import { sidebarStore } from '@renderer/lib/stores/app-state';
import { useProjectFolderStage } from './project-folder-stage';
import type { ShownFolder } from './project-folders';
import { composerVerbLook } from '@renderer/features/sessions/composer-verb-tag';
import type { ComposerVerbLook } from '@renderer/features/sessions/session-config/initial-session-section';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

/**
 * 项目首页(product spec「项目首页」,#7341):上面是这个项目的文件夹卡,下面是输入框
 * (owner 2026-10-17 从三个方向里选 B,取代「居中一句欢迎语 + 输入框」;那句话挪进输入框当提示)。
 * 卡片上点中的文件夹 = 新 agent 从哪开工,与托盘上的文件夹选择器是同一个选择。
 * 这一页只能开新任务(gugu-dev#181 ⑧):框就是「新任务」的样子,标签不带 ×。
 */
export const ProjectHome = observer(function ProjectHome({ projectId }: { projectId: string }) {
  const { translate } = useSessionMessages();
  const task = useProjectSession(projectId);
  // 上面是文件夹卡(在剩下的空间里居中,上方留出摊开的余地),输入框贴在底部 —— 与会话页聊天的输入框
  // 同一个位置、同样宽(product spec「项目首页」)。
  return (
      <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col">

        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-4 pt-24 pb-6">
          {task.stage.card}
        </div>

        <ProjectSessionComposer
          projectId={projectId}
          task={task}
          verb={composerVerbLook('task', { label: translate('sessionDispatch.task') })}
          placeholder={translate('projects.home.hero', { projectName: task.stage.displayName })}
        />
      </div>
  );
});

/**
 * 项目群里建 agent 的那一套:文件夹卡 + 托盘上的电脑和文件夹。项目群也是群:托盘就是群里建 Agent 那一套
 * (useAgentCreationTarget,按群记上次),卡上点中一张 = 托盘选中同一个文件夹。
 */
export function useProjectSession(projectId: string, { floating = false, onChosen }: { floating?: boolean; onChosen?: (folder: ShownFolder) => void } = {}) {
  const { translate } = useSessionMessages();
  const chatId = accountProjectsStore.projectOfLocal(sidebarStore.rowProjectIdOf(projectId))?.chatId ?? null;
  const target = useAgentCreationTarget({
    memoryKey: chatId ?? '',
    bound: chatId ? accountProjectsStore.project(chatId)?.bindings ?? [] : [],
    openFolder: (machine, path) => chatId ? openGroupFolder(chatId, machine, path) : Promise.reject(new Error('The project group is not ready yet')),
    lastUsedLabel: translate('groupAgent.lastUsed'),
  });
  const stage = useProjectFolderStage(projectId, {
    floating,
    chosen: target.choice === undefined ? undefined : target.choice?.workspaceId ?? null,
    onChosen: (folder) => {
      const deviceId = folder.deviceId ?? accountProjectsStore.localDeviceId;
      if (deviceId) target.pick({ deviceId, projectId: folder.projectId, workspaceId: folder.workspaceId, path: folder.path });
      onChosen?.(folder);
    },
  });
  return { chatId, target, stage };
}

export type ProjectSession = ReturnType<typeof useProjectSession>;

/**
 * 在项目里开新任务的那个框:托盘(电脑 · 文件夹)+ 新建框。项目首页摆着它;群里已有消息时,项目块里点「新任务」
 * 换上来的也是它(gugu-dev#181 ⑦ ⑧ 同一个样子),❌ 另画一份。首句落成项目群里的一张任务卡,发完人留在项目块里。
 */
export const ProjectSessionComposer = observer(function ProjectSessionComposer({
  projectId,
  task,
  verb,
  placeholder,
  onSessionCreated,
  focusOnOpen = false,
}: {
  projectId: string;
  task: ProjectSession;
  /** 换上来就把光标放进框里(群里 / 会话里点了「新任务」):直接打字就是在写这件任务。 */
  focusOnOpen?: boolean;
  verb: ComposerVerbLook;
  placeholder: string | ((agentName: string) => string);
  onSessionCreated?: (result: { projectId: string; sessionId: string }) => void;
}) {
  const { translate } = useSessionMessages();
  const { chatId, target } = task;
  // gugu #2328: 挂载中页面已上屏,发送等项目挂上之后解锁;这行小字是发送暂不可用的唯一提示(安静补齐,❌ 显眼 loading)。
  const isBootstrapping = projectViewKind(getProjectStore(projectId)) === 'bootstrapping';
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusOnOpen && boxRef.current) focusSessionComposer(boxRef.current);
  }, [focusOnOpen]);
  return (
        <div className={sessionComposerDockBandClassName}>
        <div ref={boxRef} className={sessionComposerDockedWidthClassName} data-testid="project-home-composer">
          {/* 项目群还没建好(项目块正在补建):先不摆框,❌ 建一个进不了群的 agent。 */}
          {chatId ? (
            <AgentCreationComposer
              target={target}
              draftKey={projectDraftKey(projectId)}
              composer={{ placeholder, verb, taskChatId: chatId, birthChatId: chatId }}
              onCreated={onSessionCreated}
            />
          ) : null}
          {(isBootstrapping || !chatId) && (
            <p className="mt-2 px-1 text-tiny text-foreground-passive">
              {translate('projects.home.connecting')}
            </p>
          )}
        </div>
        </div>
  );
});
