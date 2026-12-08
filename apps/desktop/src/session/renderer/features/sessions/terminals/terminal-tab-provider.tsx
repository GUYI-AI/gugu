import { Terminal } from '@/lib/icons'
import { computed, makeObservable, reaction } from 'mobx';
import { observer } from 'mobx-react-lite';
import type { ResolvedTab, TabBarItemProps, TabEntry, TabHandle, TabProvider, TabResource, TabViewContext } from '@renderer/features/tabs/core/tab-provider';
import { createTabProvider } from '@renderer/features/tabs/core/tab-provider-registry';
import { registeredTabView } from '@renderer/features/tabs/core/tab-views';
import type { SessionTabContext } from '@renderer/features/tabs/core/session-tab-context';
import { GenericTabDragPreview, GenericTabItem } from '@renderer/features/tabs/tab-bar/generic-tab-item';
import type { PtySession } from '@renderer/lib/pty/pty-session';
import { workspaceBackend } from '../workspace-backend/workspace-backend';
import { chatFolderTerminals } from './folder-terminals';
import type { WorkspaceTerminalRecord, WorkspaceTerminals } from '../workspace-backend/workspace-terminal-backend';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';

// 终端页签只有这一种:任务页里是这条会话的终端(本机 pty;别的机器上的经 rpc 路由到那台机器上的 pty,照 VS Code
// 远程终端 —— 终端跑在那台机器上,视图是同一个),对话的页签条里是在群文件夹里开的终端(folder-terminals)。
// 终端从哪来只在 terminalsOf 分一次。

/** Where a terminal tab's terminals come from: its session's, or — in a chat's strip — the ones opened in its group's folders. */
export function terminalsOf(ctx: TabViewContext): WorkspaceTerminals | null {
  if (ctx.place?.kind === 'chat') return chatFolderTerminals(ctx.place.chatId);
  const sessionCtx = ctx as SessionTabContext;
  return workspaceBackend(sessionCtx.projectId).terminal.terminals(sessionCtx);
}

interface TerminalTabState {
  terminalId: string;
  /** 没有能活过应用重启的记录(群文件夹里开的终端):❌ 从快照里复活一格连着空气的终端。 */
  ephemeral?: true;
}

interface TerminalTabOpenArgs {
  terminalId: string;
}

export interface TerminalTabResourceView extends TabResource {
  readonly terminalId: string;
  readonly terminal: WorkspaceTerminalRecord | undefined;
  readonly session: PtySession | null;
  /** 开不出来时的那一句(群文件夹里开的终端);其余 = null。 */
  readonly failure: string | null;
  retry(): void;
  /** 那头 exit 了:没有记录的这条(closeTerminal)就此结束;有记录的正常退出(人敲了 exit)= 结束,异常退出由宿主重启。两种结束都带走页签。 */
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

  get failure(): string | null {
    return this.terminalManager.failure?.(this.terminalId) ?? null;
  }

  retry(): void {
    this.terminalManager.retry?.(this.terminalId);
  }

  exited({ exitCode, signal }: { exitCode: number | undefined; signal?: number }): void {
    if (this.terminalManager.closeTerminal) this.terminalManager.closeTerminal(this.terminalId);
    else if (exitCode === 0 && signal === undefined) void this.terminalManager.deleteTerminal?.(this.terminalId).catch((error: unknown) => log.error('Failed to end the exited terminal', { terminalId: this.terminalId, error }));
  }

  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this.disposeStaleReaction();
    this.session?.dispose();
    this.terminalManager.closeTerminal?.(this.terminalId);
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
    if (!terminalsOf(ctx)) return null;
    // A folder terminal has no record to come back to after a restart, as one on another machine has no connection.
    const persistent = ctx.place?.kind !== 'chat' && workspaceBackend((ctx as SessionTabContext).projectId).terminal.persistent;
    return persistent ? { terminalId: args.terminalId } : { terminalId: args.terminalId, ephemeral: true };
  },

  initialize(
    entry: TabEntry<TerminalTabState>,
    handle: TabHandle,
    ctx: TabViewContext
  ): TerminalTabResourceView {
    const terminalManager = terminalsOf(ctx);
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
    const terminals = terminalsOf(ctx);
    for (const { terminalId } of states) {
      void terminals?.deleteTerminal?.(terminalId).catch((error: unknown) => log.error('Failed to end the closed terminal', { terminalId, error }));
    }
  },

  TabBarItem: TerminalTabBarItem,
  TabBarItemDragPreview: TerminalTabBarItemDragPreview,
  TabContent: registeredTabView('terminal'),
});
