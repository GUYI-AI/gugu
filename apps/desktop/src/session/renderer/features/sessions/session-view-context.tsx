import { observable } from 'mobx';
import { observer } from 'mobx-react-lite';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { PageSessionsStore } from '@renderer/features/sessions/page-sessions-store';
import {
  getPageSessions,
  getSessionPageStore,
  getWorkspaceForSession,
  getWorkspaceViewModel as getWorkspaceSurface,
} from '@renderer/features/sessions/stores/session-selectors';
import type { WorkspaceViewModel } from '@renderer/features/sessions/stores/workspace-view-model';
import type { WorkspaceSurface, WorkspaceSurfaceWorkspace } from './workspace-backend/workspace-surface';

interface SessionViewContext {
  summaryHosts?: Map<string, HTMLElement>;
  usageHosts?: Map<string, HTMLElement>;
  settingsHosts: Map<string, HTMLElement>;
  projectId: string;
  sessionId: string;
  /** The workspace ID for this task, or null when not yet registered. */
  workspaceId: string | null;
}

export const SessionViewContext = createContext<SessionViewContext | null>(null);

export const SessionViewWrapper = observer(function SessionViewWrapper({
  children,
  projectId,
  sessionId,
}: {
  children: ReactNode;
  projectId: string;
  sessionId: string;
}) {
  const workspaceId = getSessionPageStore(projectId, sessionId)?.workspaceId ?? null;
  // The value must keep its identity across re-renders: every consumer of this context re-renders
  // when the value changes, and this provider sits above the whole session view — whose contents
  // change constantly (a streaming turn, a refreshed file tree, a recomputed diff). A fresh object
  // per render re-rendered all of them for nothing — most only read `projectId` / `sessionId`,
  // which never change. The three inputs are the whole value.
  const value = useMemo(
    () => ({ projectId, sessionId, workspaceId, summaryHosts: observable.map<string, HTMLElement>(undefined, { deep: false }), usageHosts: observable.map<string, HTMLElement>(undefined, { deep: false }), settingsHosts: observable.map<string, HTMLElement>(undefined, { deep: false }) }),
    [projectId, sessionId, workspaceId],
  );
  return (
    <SessionViewContext.Provider value={value}>
      {children}
    </SessionViewContext.Provider>
  );
});

/**
 * 会话右侧工作区的共用组件用这个(文件、树、审阅、diff、浏览器、终端)—— 不管会话在哪台机器上。
 * 聊天栏那些只有本机任务才有的东西仍用 useWorkspaceViewModel。
 */
export function useWorkspaceSurface(): WorkspaceSurface {
  const { projectId, sessionId } = useSessionViewContext();
  const surface = getWorkspaceSurface(projectId, sessionId);
  if (!surface) throw new Error('useWorkspaceSurface: session is not registered (no view model)');
  return surface;
}

export function useSessionViewContext(): SessionViewContext {
  const context = useContext(SessionViewContext);
  if (!context) {
    throw new Error('useSessionViewContext must be used within a SessionViewContextProvider');
  }
  return context;
}

/** Returns the active workspace (path + git). Throws if the task is not provisioned. */
export function useWorkspace(): WorkspaceSurfaceWorkspace {
  const { projectId, sessionId } = useSessionViewContext();
  const workspace = getWorkspaceForSession(projectId, sessionId);
  if (!workspace) {
    throw new Error('useWorkspace: session is not provisioned (no workspace)');
  }
  return workspace;
}

/** Returns the workspace ID. Throws if the task has no workspace yet. */
export function useWorkspaceId(): string {
  const { workspaceId } = useSessionViewContext();
  if (!workspaceId) throw new Error('useWorkspaceId: session has no workspace');
  return workspaceId;
}

/** Returns the WorkspaceViewModel. Throws if the task is not registered. */
export function useWorkspaceViewModel(): WorkspaceViewModel {
  const { projectId, sessionId } = useSessionViewContext();
  const viewModel = getSessionPageStore(projectId, sessionId)?.viewModel;
  if (!viewModel) {
    throw new Error('useWorkspaceViewModel: session is not registered (no view model)');
  }
  return viewModel;
}

/** Returns the PageSessionsStore for the task. Throws if not registered. */
export function useSessions(): PageSessionsStore {
  const { sessionId } = useSessionViewContext();
  const mgr = getPageSessions(sessionId);
  if (!mgr) {
    throw new Error('useSessions: session is not registered (no session manager)');
  }
  return mgr;
}
