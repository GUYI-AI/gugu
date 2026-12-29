import { useMemo, useState } from 'react';
import { useSessionSettings } from '@renderer/features/sessions/hooks/useSessionSettings';
import type { LinkedIssue } from '@shared/core/linked-issue';
import type { PullRequest } from '@shared/core/pull-requests/pull-requests';
import { randomSessionName } from '@shared/core/sessions/random-session-name';
import { getIssueSessionName } from './issue-session-name';
import { useSessionName } from './use-session-name';
import { useWorkspaceConfig } from './use-workspace-config';

type LinkedType = 'issue' | 'pr' | null;

export type CreateSessionState = ReturnType<typeof useCreateSessionState>;

export function useCreateSessionState(
  projectId: string | undefined,
  repositoryWorkspaceId: string | null | undefined,
  initialPR?: PullRequest,
  opts?: {
    /**
     * Callers that render no task-name input (新建任务 整页 composer) must always get a
     * generated name. `autoGenerateName` defaults to false and only means "pre-fill the
     * modal's name field" — with no field to fill, honouring it leaves effectiveSessionName
     * permanently '' → isValid false → 发送键永远置灰、回车无反应 (owner: 对话都没法对话).
     */
    requireGeneratedName?: boolean;
    /**
     * 会话直接跑在项目目录里,不替它另开 worktree(owner: session 就是 task,不用在外面多套
     * 一层;各家 agent 自己会开 worktree,gugu 再 fork 一层是重复劳动)。
     * 走 repo-root 预设 = git kind 'none' + 项目自己的 repository-instance,于是分支冲突、
     * 空仓库无法建分支这些创建前置校验全部不存在 —— 创建这个动作不再可能失败。
     */
    runInProjectDir?: boolean;
  }
) {
  const { settings } = useSessionSettings();
  const autoGenerateName: boolean | null = opts?.requireGeneratedName === true ? true : settings.state === 'value' ? settings.value.autoGenerateName : null;

  const [linkedType, setLinkedTypeRaw] = useState<LinkedType>(initialPR ? 'pr' : null);
  const [linkedIssue, setLinkedIssueRaw] = useState<LinkedIssue | null>(null);
  const [linkedPR, setLinkedPRRaw] = useState<PullRequest | null>(initialPR ?? null);
  const [prevProjectId, setPrevProjectId] = useState(projectId);

  // Reset linked state when project changes.
  if (projectId !== prevProjectId) {
    setPrevProjectId(projectId);
    setLinkedTypeRaw(null);
    setLinkedIssueRaw(null);
    setLinkedPRRaw(null);
  }

  // A plain task's name is drawn here, once per box: it needs no host. Asking the host for it left send greyed out
  // with no reason whenever that one call failed (the 新建智能体 page has no name field to fill instead).
  const randomName = useMemo(() => randomSessionName(), []);

  // Issue-derived name (Linear can derive directly from branchName); every other task gets the drawn one.
  const directIssueSessionName = getIssueSessionName(linkedIssue);
  const generatedName = autoGenerateName !== true
    ? undefined
    : linkedType === 'issue' && directIssueSessionName !== null ? directIssueSessionName : randomName;
  // Not read yet: pending. Once read, the name is there (or the input is left to fill) — nothing is waited on.
  const isPending = autoGenerateName === null;

  const sessionName = useSessionName({
    generatedName,
    isPending,
    resetKey: projectId,
  });

  const workspaceConfig = useWorkspaceConfig({ repositoryWorkspaceId });

  // Switching linked type clears the selection for the previous type.
  const setLinkedType = (type: LinkedType) => {
    setLinkedTypeRaw(type);
  };

  const setLinkedIssue = (issue: LinkedIssue | null) => {
    setLinkedIssueRaw(issue);
  };

  const setLinkedPR = (pr: PullRequest | null) => {
    setLinkedPRRaw(pr);
  };

  // Issue/PR selection is optional enrichment — not required for creation.
  const isValid =
    sessionName.effectiveSessionName.trim().length > 0 && !sessionName.isPending && workspaceConfig.isValid;

  return {
    linkedType,
    setLinkedType,
    linkedIssue,
    setLinkedIssue,
    linkedPR,
    setLinkedPR,
    sessionName,
    workspaceConfig,
    isValid,
  };
}
