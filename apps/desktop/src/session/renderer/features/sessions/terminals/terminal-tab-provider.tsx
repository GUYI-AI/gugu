import { Terminal } from '@/lib/icons'
import { computed, makeObservable, reaction } from 'mobx';
import { observer } from 'mobx-react-lite';
import type { ResolvedTab, TabBarItemProps, TabEntry, TabHandle, TabProvider, TabResource, TabViewContext } from '@renderer/features/tabs/core/tab-provider';
import { createTabProvider } from '@renderer/features/tabs/core/tab-provider-registry';
import { registeredTabView } from '@renderer/features/tabs/core/tab-views';
import type { SessionTabContext } from '@renderer/features/tabs/core/session-tab-context';
import { GenericTabDragPreview, GenericTabItem } from '@renderer/features/tabs/tab-bar/generic-tab-item';
import type { PtySession } from '@renderer/lib/pty/pty-session';
import { terminalRegistry, type TerminalFolder } from '../stores/terminal-registry';
import { workspaceBackend } from '../workspace-backend/workspace-backend';
import type { WorkspaceTerminalRecord, WorkspaceTerminals } from '../workspace-backend/workspace-terminal-backend';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';

// 终端页签只有这一种:终端跑在它所在的那台机器上(本机 pty;别的机器上的经 rpc 路由过去,照 VS Code 远程终端),
// 视图是同一个。在会话的工作区里,或(对话的页签条里)在群的一个文件夹里 —— 都是 TerminalManagerStore。

interface TerminalTabState {
  terminalId: string;
  /** 在群的这个文件夹里开的(没有就是这条会话的)。 */
  folder?: TerminalFolder;
  /** 那条连接活不过应用重启(别的机器上的终端):❌ 从快照里复活一格连着空气的终端。 */
  ephemeral?: true;
}

interface TerminalTabOpenArgs {
  terminalId: string;
  folder?: TerminalFolder;
}

/** Where a terminal tab's terminals come from: the group folder it opened in, or its session's. */
function terminalsOf(state: TerminalTabState, ctx: TabViewContext): WorkspaceTerminals | null {
  if (state.folder) return terminalRegistry.folder(state.folder);
  const sessionCtx = ctx as SessionTabContext;
  return workspaceBackend(sessionCtx.projectId).terminal.terminals(sessionCtx);
}

export interface TerminalTabResourceView extends TabResource {
  readonly terminalId: string;
  readonly terminal: WorkspaceTerminalRecord | undefined;
  readonly session: PtySession | null;
  /** 它那一组终端已经读到了(没有这条 = 它已被移除)。 */
  readonly isLoaded: boolean;
  /** 开不出来时的那一句(别的机器上的终端);其余 = null。 */
  readonly failure: string | null;
  retry(): void;
  /** 那头 exit 了:正常退出(人敲了 exit)= 结束,连同记录带走页签;异常退出由宿主重启。 */
  exited(info: { exitCode: number | undefined; signal?: number }): void;
}

class TerminalTabResource implements TerminalTabResourceView {
  private readonly disposeStaleReaction: () => void;
  private isDisposed = false;

  constructor(
    readonly terminalId: string,
    private readonly terminalManager: WorkspaceTerminals,
    private readonly handle: TabHandle
  ) {
    makeObservable(this, {
      terminal: computed,
      failure: computed,
    });

    this.disposeStaleReaction = reaction(
      () => ({
        isLoaded: this.terminalManager.isLoaded,
        hasTerminal: this.terminalManager.terminals.has(this.terminalId),
      }),
      ({ isLoaded, hasTerminal }) => {
        if (isLoaded && !hasTerminal) {
          setTimeout(() => void this.handle.close({ force: true }), 0);
        }
      },
      { fireImmediately: true }
    );
  }

  get terminal(): WorkspaceTerminalRecord | undefined {
    return this.terminalManager.terminals.get(this.terminalId);
  }

  get session() {
    return this.terminalManager.sessions.get(this.terminalId) ?? null;
  }

  get isLoaded(): boolean {
    return this.terminalManager.isLoaded;
  }

  get failure(): string | null {
    return this.terminalManager.failure?.(this.terminalId) ?? null;
  }

  retry(): void {
    this.terminalManager.retry?.(this.terminalId);
  }

  exited({ exitCode, signal }: { exitCode: number | undefined; signal?: number }): void {
    if (exitCode === 0 && signal === undefined) void this.terminalManager.deleteTerminal?.(this.terminalId).catch((error: unknown) => log.error('Failed to end the exited terminal', { terminalId: this.terminalId, error }));
  }

  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this.disposeStaleReaction();
    this.session?.dispose();
  }

  onActivateIntent(): void {
    const session = this.session;
    if (session?.status === 'disconnected') void session.connect();
  }
}

class MissingTerminalTabResource implements TerminalTabResourceView {
  constructor(readonly terminalId: string) {}

  get terminal(): WorkspaceTerminalRecord | undefined {
    return undefined;
  }

  get session() {
    return null;
  }

  readonly isLoaded = true;

  readonly failure = null;

  retry(): void {}

  exited(): void {}

  dispose(): void {}

  onActivateIntent(): void {}
}

function TerminalIcon() {
  return <Terminal className="size-4 shrink-0" />;
}

const TerminalTabBarItem = observer(function TerminalTabBarItem({
  tab,
  host,
  ctx,
}: TabBarItemProps<TerminalTabResourceView>) {
  const { translate } = useSessionMessages();
  const terminal = tab.resource.terminal;
  // 终端名字是用户可改的数据；只有还没命名时才落到本地化外壳。
  const label = terminal?.data.name ?? translate('workspace.terminal');

  return (
    <GenericTabItem tab={tab} host={host} ctx={ctx} label={label} preSlot={<TerminalIcon />} />
  );
});

const TerminalTabBarItemDragPreview = observer(function TerminalTabBarItemDragPreview({
  tab,
}: {
  tab: ResolvedTab<TerminalTabResourceView>;
}) {
  const { translate } = useSessionMessages();
  const label = tab.resource.terminal?.data.name ?? translate('workspace.terminal');
  return <GenericTabDragPreview preSlot={<TerminalIcon />} label={label} />;
});

export const terminalTabProvider: TabProvider<
  'terminal',
  TerminalTabState,
  TerminalTabResourceView,
  TerminalTabOpenArgs
> = createTabProvider({
  kind: 'terminal',

  resourceKey: (state: TerminalTabState) => state.terminalId,
  // Every open is a new terminal: where it shows is remembered for the kind, not for one id that will never open again.
  placementKey: () => 'terminal',
  reopenable: false,
  isPersistent: (state: TerminalTabState) => !state.ephemeral,

  onBeforeOpen(args: TerminalTabOpenArgs, ctx: TabViewContext): TerminalTabState | null {
    if (args.folder) return { terminalId: args.terminalId, folder: args.folder };
    const sessionCtx = ctx as SessionTabContext;
    const backend = workspaceBackend(sessionCtx.projectId).terminal;
    if (!backend.terminals(sessionCtx)) return null;
    return backend.persistent ? { terminalId: args.terminalId } : { terminalId: args.terminalId, ephemeral: true };
  },

  initialize(
    entry: TabEntry<TerminalTabState>,
    handle: TabHandle,
    ctx: TabViewContext
  ): TerminalTabResourceView {
    const terminalManager = terminalsOf(entry.state, ctx);
    if (!terminalManager) {
      setTimeout(() => void handle.close({ force: true }), 0);
      return new MissingTerminalTabResource(entry.state.terminalId);
    }
    return new TerminalTabResource(entry.state.terminalId, terminalManager, handle);
  },

  dispose(_entry: TabEntry<TerminalTabState>, resource: TerminalTabResourceView): void {
    resource.dispose();
  },

  // Closed = the shell ends with it. Nothing else can reach a terminal without a tab; disposing a view (a restart) keeps it.
  closed(_tabId, ctx, states) {
    for (const state of states) {
      const { terminalId } = state;
      void terminalsOf(state, ctx)?.deleteTerminal?.(terminalId).catch((error: unknown) => log.error('Failed to end the closed terminal', { terminalId, error }));
    }
  },

  TabBarItem: TerminalTabBarItem,
  TabBarItemDragPreview: TerminalTabBarItemDragPreview,
  TabContent: registeredTabView('terminal'),
});
