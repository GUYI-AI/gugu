import { tabFullscreen, WORKSPACE_ANCHOR } from '@renderer/features/tabs/tab-fullscreen';
import { observer } from 'mobx-react-lite';
import { useRef, type CSSProperties, type DragEvent, type RefObject } from 'react';
import { Settings } from '@/lib/icons';
import { groupParticipantPanes } from '@renderer/features/chats/group-participant-panes';
import { participantSplitSizes } from '@renderer/features/chats/group-participant-width';
import { TabKindMark } from '@renderer/features/extensions/extension-mark';
import { ExtensionSharedSlot } from '@renderer/features/extensions/extension-shared-slot';
import { extensionSurfaceStore } from '@renderer/features/extensions/extension-surface-store';
import { useAppPageTab } from '@renderer/features/extensions/extension-tab-provider';
import { Unknown } from '@/components/ui/Unknown';
import { TabBarActionRow } from '@renderer/features/sessions/titlebar-actions';
import type { PaneLayoutNode } from '@renderer/features/tabs/pane-layout-tree';
import { TabStripShell } from '@renderer/features/tabs/tab-bar';
import { TabChip, TabSlot } from '@renderer/features/tabs/tab-bar/tab-chip';
import { shellRestoreLaneTaken } from '@renderer/features/sidebar/inner-sidebar-fold';
import { MenuItem } from '@/components/ui/Menu';
import { TrackCut } from '@renderer/features/tabs/pane-track-cut';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { followLink } from '@/lib/guguLinks';
import {
  closeScreenBlock,
  dropOnScreen,
  focusScreenBlock,
  openInWindow,
  resolveBlockDrop,
  setBlockDropPreview,
  takeAppOffScreen,
  blockMinExtent,
  type MentionDrop,
} from './screen-layout-actions';
import { BlockGrip, CloseSplitBlock } from './block-grip';
import { ChatEmptyContent, ChatPartSlot, ChatSlot } from '@renderer/lib/chat-slot';
import { useChatAgentDirectories } from '@/lib/agentDirectories';
import { useChatHasMessages } from '@/lib/chatSummariesBridge';
import { useComposerVerb } from '@/lib/composerVerbBridge';
import { ChatFolderCard } from '@renderer/features/projects/components/main-panel/chat-folder-card';
import { useFloatingCardKeys, useFloatingCardShown } from './floating-card-keys';
import { ChatTabMenuItems, chatTabHasActions } from '@renderer/features/chats/chat-tab-menu-items';
import { ChatPanes, ChatTabChip } from '@renderer/features/chats/chat-tabs/chat-panes';
import { openPanelItem } from '@renderer/features/chats/chat-tabs/chat-layouts';
import { ComposerVerbDock } from '@renderer/features/sessions/task-dispatch-composer';
import { SampleProjectBlock } from '@renderer/features/sample-project/sample-project-block';
import { screenLayout, type ScreenBlockContent } from './screen-layout';
import { getDraggedScreenContent, hasDraggedScreenContent } from '@renderer/lib/drag-screen-content';

/**
 * 这一屏的骨架(spec session-page「一屏几块」):几块怎么分、分界在哪,每块一个占位。
 *
 * 会话页不在这里面:它们一直活在 Workspace 里同一个位置(@@@retained-session-pages),只是用 CSS 锚点
 * 贴到自己那块的占位上 —— 挪块、换块、拖分界都只改位置,页面不重建,终端、网页、App 都不重载。
 * App 自己占的那块画在占位里:它的页本来就住在根层(extension-view-layer),这里只是一个落点。
 */
export const ScreenFrame = observer(function ScreenFrame() {
  const layout = screenLayout.layout;
  if (!layout) return null;
  return (
    // 工作区的锚点:页签全屏(tab-fullscreen.ts)的那一格贴到这里的四条边上。
    <div className="flex h-full min-h-0 min-w-0 flex-1 bg-[var(--screen-ground,var(--color-background-tertiary))]" data-screen-frame="" style={{ anchorName: WORKSPACE_ANCHOR } as CSSProperties}>
      <BlockCut node={layout.type === 'pane' ? soleBlock(layout) : layout} />
    </div>
  );
});

/**
 * 只有一块时也画成一刀(一个格子、份额 100):分出第二块、收回一块时,留下的那块还在同一组里同一个 key 下,不重挂。
 * 重挂的代价在对话块:格子换了一个 div,壳画进去的整个对话(落点、消息窗、每条 Markdown)跟着重建。
 */
const soleBlock = (pane: Extract<PaneLayoutNode, { type: 'pane' }>): Extract<PaneLayoutNode, { type: 'split' }> => ({
  type: 'split',
  id: `sole-${pane.paneId}`,
  orientation: 'horizontal',
  children: [pane],
  sizes: [100],
});

/** 一块的占位贴到哪个锚点名上:会话页按这个名字找到自己那块。 */
export const blockAnchorName = (blockId: string) => `--${blockId}`;

/** 一个会话页贴到它那块上:四条边对齐那块的四条边(CSS 锚点定位,跟着分界逐帧走,不用量)。 */
export const anchoredToBlock = (blockId: string): CSSProperties =>
  ({
    position: 'absolute',
    positionAnchor: blockAnchorName(blockId),
    top: 'anchor(top)',
    bottom: 'anchor(bottom)',
    left: 'anchor(left)',
    right: 'anchor(right)',
  }) as CSSProperties;

/** 一块(或一刀下的几块)最少多宽 / 多高:每块按它里面的格子算(blockMinExtent),顺着排的加起来,横着叠的取最大。 */
function blockTreeMin(node: PaneLayoutNode, axis: 'width' | 'height'): number {
  if (node.type === 'pane') return blockMinExtent(node.paneId, axis);
  const inner = node.children.map((child) => blockTreeMin(child, axis));
  const along = (node.orientation === 'horizontal') === (axis === 'width');
  return along ? inner.reduce((sum, value) => sum + value, 0) + (inner.length - 1) : Math.max(...inner);
}

const childPanelId = (node: PaneLayoutNode) => (node.type === 'pane' ? `block-panel-${node.paneId}` : `block-cut-${node.id}`);

const BlockTree = observer(function BlockTree({ node }: { node: PaneLayoutNode }) {
  if (node.type === 'pane') return <BlockSlot blockId={node.paneId} />;
  return <BlockCut node={node} />;
});

/**
 * 块与块之间一根线(和格与格之间同一种)。拖它改份额,双击 = 等分(在轨道的弹簧上走过去)。
 * 份额就是 node.sizes;一个群的参与者那块按它记下的像素宽,换算成这一刀此刻量到的宽里的份额(窗口变宽变窄只改显示的比例)。
 */
const BlockCut = observer(function BlockCut({ node }: { node: Extract<PaneLayoutNode, { type: 'split' }> }) {
  const fullscreen = tabFullscreen.target !== null;
  const pair = groupParticipantPanes.pairIn(node);
  const rightWidth = groupParticipantPanes.rightWidth;
  const along = node.orientation === 'horizontal' ? 'width' : 'height';
  const shares = pair
    ? (span: number) => participantSplitSizes(node, pair.targetIndex, rightWidth, (span * (node.sizes[pair.targetIndex - 1] + node.sizes[pair.targetIndex])) / 100)
    : node.sizes;
  return (
    // 块与块之间就是一根线,和一条会话里格与格之间、会话列表右边那根同一种(1px border 色),❌ 另起一道粗缝
    // (owner 10-09:先是「怎么会没有任何分割线」—— 透明缝在这层皮里和白底同色;改成 6px 灰带又是
    // 「这么粗的线,你是想干啥?不能统一吗」)。线浮在贴在块上的会话页那层上面,左右那几 px 的抓手才抓得到。
    <TrackCut
      axis={node.orientation === 'horizontal' ? 'x' : 'y'}
      shares={shares}
      items={node.children.map((child) => ({ id: childPanelId(child), min: blockTreeMin(child, along), node: <BlockTree node={child} /> }))}
      animate
      disabled={fullscreen}
      onShares={(sizes, span) => {
        screenLayout.setSplitSizes(node.id, sizes);
        if (pair) groupParticipantPanes.rememberWidth((span * sizes[pair.targetIndex]) / 100);
      }}
      onEqualize={() => screenLayout.equalizeSplit(node.id)}
    />
  );
});

/** 一块的占位。会话块是空的(会话页贴在它上面);App 块、对话块在这里画它那条页签条和它的页。 */
const BlockSlot = observer(function BlockSlot({ blockId }: { blockId: string }) {
  const block = screenLayout.blocks.get(blockId);
  return (
    <div
      className="relative flex h-full w-full min-h-0 min-w-0 flex-1 flex-col bg-[var(--screen-ground,var(--color-background))]"
      style={{ anchorName: blockAnchorName(blockId) } as CSSProperties}
      data-screen-block={blockId}
      onPointerDownCapture={() => focusScreenBlock(blockId)}
    >
      {block?.kind === 'app' ? <AppBlock blockId={blockId} tabKind={block.tabKind} /> : null}
      {block?.kind === 'sample-project' ? (
        <SampleProjectBlock blockId={blockId} />
      ) : null}
      {block?.kind === 'chat' ? <ChatBlock blockId={blockId} chatId={block.chatId} /> : null}
      {block?.kind === 'chat-app' ? <ChatAppBlock blockId={blockId} content={block} /> : null}
    </div>
  );
});

/**
 * 对话块(gugu-dev#181:对话也是一块,⌘ 点拼到右边):和会话块同一条页签条,第一枚是这个对话(头像 + 名字,关不掉);
 * 对话由壳画进格子,头像和名字、右端那排图标(搜索、群文件夹、成员、历史)也由壳画进页签条留的几格。
 * 公告、设置、在本群打开 App 在这枚页签的右键菜单里(右端没有 ⋯)。屏上不止一块时左上是它的 ⋮⋮(BlockGrip)。
 */
const ChatBlock = observer(function ChatBlock({ blockId, chatId }: { blockId: string; chatId: string }) {
  const { translate } = useSessionMessages();
  const corners = screenLayout.corners(blockId);
  const focused = screenLayout.focusedBlockId === blockId;
  const dockRef = useRef<HTMLDivElement>(null);
  const actions = <ChatPartSlot chatId={chatId} part="actions" className="flex items-center" />;
  return (
    <ChatPanes
      chatId={chatId}
      blockId={blockId}
      leading={<BlockGrip blockId={blockId} content={{ kind: 'chat', chatId, title: '' }} label={translate('screen.gripApp')} />}
      reserveShellRestoreLane={corners.topLeft && shellRestoreLaneTaken()}
      actionsSlot={<TabBarActionRow>{actions}<CloseSplitBlock blockId={blockId} /></TabBarActionRow>}
      chip={({ tab, host }) => (
        <ChatTabChip
          tab={tab}
          host={host}
          focused={focused}
          data-chat-block-tab={chatId}
          label={translate('sidebar.chats')}
          labelSlot={<ChatPartSlot chatId={chatId} part="title" className="flex min-w-0 flex-1" />}
          menu={chatTabHasActions(chatId) ? <ChatTabMenuItems chatId={chatId} /> : null}
        />
      )}
      body={
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <ChatSlot chatId={chatId} className="flex min-h-0 min-w-0 flex-1 flex-col" />
          {/* 还没有消息的对话:我的 agent 在这里用着的文件夹卡在正中(壳留的那一格,ChatAreaPanel)。 */}
          <ChatEmptyContent chatId={chatId}>
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-4"><ChatFolderCard chatId={chatId} /></div>
          </ChatEmptyContent>
          <ChatTaskCard chatId={chatId} dockRef={dockRef} />
          {/* 对话的输入框选了「新任务 / 定时任务」:那个框收起,这里换上对应的框(结果回这个对话)。 */}
          <div ref={dockRef} className="relative z-30"><ComposerVerbDock chatId={chatId} /></div>
        </div>
      }
    />
  );
});

/**
 * 对话里开新任务(gugu-dev#181「输入框」):有消息的对话里,我的 agent 在这里用着的文件夹卡浮到对话上面 —— 整片统一淡下去
 * (只淡不虚:整栏的模糊每帧都要重算),卡和新任务的框在最上面。点一张文件夹 = 新任务从那里开工,卡让开;按 Esc 卡也让开。
 * 打字不让开(owner 10-26)。点卡旁边的空白不让开(owner 10-23)。我在这里一个 agent 都没有 = 不浮卡,只有新任务的框。
 */
const ChatTaskCard = observer(function ChatTaskCard({ chatId, dockRef }: { chatId: string; dockRef: RefObject<HTMLDivElement | null> }) {
  const verb = useComposerVerb(chatId);
  const hasMessages = useChatHasMessages(chatId);
  const folders = useChatAgentDirectories(chatId);
  const [cardShown, hideCard] = useFloatingCardShown(chatId);
  const floating = verb === 'task' && cardShown && hasMessages === true && folders.length > 0;
  useFloatingCardKeys(floating, hideCard, dockRef);
  if (!floating) return null;
  return (
    <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-(--em-surface-base)/65 px-4 pb-32" data-chat-task-card="">
      <ChatFolderCard chatId={chatId} floating onChosen={hideCard} />
    </div>
  );
});

/**
 * App 自己占一块:顶上一条页签条,只有它一枚(名字 + 图标 + ×),下面就是它的页。⋮⋮ 按住 = 这一块挪走;
 * × = 收起它(App 照常启用,点左栏它的图标整页打开)。
 */
const AppBlock = observer(function AppBlock({ blockId, tabKind }: { blockId: string; tabKind: string }) {
  const { translate } = useSessionMessages();
  const { contribution, label, tooltip, unknown, failed } = useAppPageTab(extensionSurfaceStore.said(null, `screen:${blockId}`), tabKind);
  const corners = screenLayout.corners(blockId);
  const focused = screenLayout.focusedBlockId === blockId;
  const takeAway = () => takeAppOffScreen(tabKind);
  return (
    <>
      <TabStripShell
        reserveShellRestoreLane={corners.topLeft && shellRestoreLaneTaken()}
        leadingSlot={
          <BlockGrip
            blockId={blockId}
            content={{ kind: 'app', tabKind, title: label }}
            label={translate('screen.gripApp')}
            menu={<>
              <MenuItem onClick={() => openInWindow({ kind: 'app', tabKind })}>{translate('screen.openInWindow')}</MenuItem>
              {contribution ? <MenuItem onClick={() => void followLink({ kind: 'app-detail', extensionId: contribution.extensionId })}>{translate('extensions.appSettings')}</MenuItem> : null}
            </>}
          />
        }
        actionsSlot={
          <TabBarActionRow>
            {contribution ? (
              <button type="button" aria-label={translate('extensions.appSettings')} title={translate('extensions.appSettings')} data-testid="app-block-settings"
                className="flex size-6 items-center justify-center rounded-md text-foreground-muted hover:bg-row-hover hover:text-foreground"
                onClick={() => void followLink({ kind: 'app-detail', extensionId: contribution.extensionId })}>
                <Settings className="size-3.5" />
              </button>
            ) : contribution === null && !failed ? <Unknown className="size-6" /> : null}
          </TabBarActionRow>
        }
      >
        <TabSlot data-app-block-tab={tabKind}>
          <TabChip
            isActive
            isFocusedPane={focused}
            label={label}
            title={tooltip}
            labelSlot={unknown ? <Unknown className="w-20" /> : undefined}
            preSlot={<TabKindMark kind={tabKind} />}
            closeLabel={translate('task.closeTab', { label })}
            onClose={takeAway}
          />
        </TabSlot>
      </TabStripShell>
      <div className="min-h-0 flex-1">
        <ExtensionSharedSlot tabKind={tabKind} tabId={`screen:${blockId}`} />
      </div>
    </>
  );
});

/**
 * 一个对话里的一张 App 页单独占一块(存下来的摆法里有;页签不再开出新的一块):和 App 那一块一样摆,
 * 页仍是那个对话的那张(context 里还是那个群,一辈子不换群,摩擦单 F48)。× = 放回那个对话的页签条。
 */
const ChatAppBlock = observer(function ChatAppBlock({ blockId, content }: { blockId: string; content: Extract<ScreenBlockContent, { kind: 'chat-app' }> }) {
  const { translate } = useSessionMessages();
  const { chatId, tabKind, itemId, title } = content;
  const slot = `screen:${blockId}`;
  const { label, tooltip, unknown } = useAppPageTab(extensionSurfaceStore.said(null, slot), tabKind, itemId ? title : undefined, title);
  const corners = screenLayout.corners(blockId);
  const putBack = () => {
    closeScreenBlock(blockId);
    openPanelItem(chatId, { kind: tabKind, title, ...(itemId ? { itemId, fileName: title } : {}) });
  };
  return (
    <>
      <TabStripShell
        reserveShellRestoreLane={corners.topLeft && shellRestoreLaneTaken()}
        leadingSlot={<BlockGrip blockId={blockId} content={content} label={translate('screen.gripApp')} />}
        actionsSlot={<TabBarActionRow />}
      >
        <TabSlot data-chat-app-block-tab={tabKind}>
          <TabChip
            isActive
            isFocusedPane={screenLayout.focusedBlockId === blockId}
            label={label}
            title={tooltip}
            labelSlot={unknown ? <Unknown className="w-20" /> : undefined}
            preSlot={<TabKindMark kind={tabKind} />}
            closeLabel={translate('task.closeTab', { label })}
            onClose={putBack}
          />
        </TabSlot>
      </TabStripShell>
      <div className="min-h-0 flex-1">
        <ExtensionSharedSlot tabKind={tabKind} tabId={slot} chatId={chatId} {...(itemId ? { itemId } : {})} />
      </div>
    </>
  );
});

/**
 * 原生拖放(左边一行、⋮⋮)落在这屏上:一块的边归分块(这里在捕获阶段收走);会话落在另一条会话的正中或输入框上 = 插 @
 * (聊天区、输入框、终端自己收,这里只把落点画出来);App 落在会话中间归那一格。
 */
export function screenDropHandlers(enabled: boolean) {
  const inComposer = (target: EventTarget | null) => target instanceof Element && target.closest('[data-slot="composer-bar"]') !== null;
  /** 指针下是另一条会话的输入面(聊天区 / 终端,`data-session-chat-surface`):松手由它自己插 @。 */
  const mentionAt = (event: DragEvent<HTMLElement>): MentionDrop | null => {
    const dragged = getDraggedScreenContent(event.dataTransfer);
    const surface = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-session-chat-surface]') : null;
    const blockId = surface?.closest('[data-screen-page]')?.getAttribute('data-screen-page');
    const sessionId = surface?.dataset.sessionChatSessionId;
    if (dragged?.kind !== 'session' || !blockId || !sessionId || sessionId === dragged.sessionId) return null;
    return { blockId, mention: { sessionId } };
  };
  const resolve = (event: DragEvent<HTMLElement>) => {
    const content = getDraggedScreenContent(event.dataTransfer);
    if (!content || (content.kind !== 'app' && inComposer(event.target))) return null;
    const drop = resolveBlockDrop(event.clientX, event.clientY, content);
    return drop ? { drop, content } : null;
  };
  return {
    onDragOverCapture: (event: DragEvent<HTMLElement>) => {
      if (!enabled || !hasDraggedScreenContent(event.dataTransfer)) return;
      const hit = resolve(event);
      setBlockDropPreview(hit?.drop ?? mentionAt(event));
      if (!hit) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'move';
    },
    onDropCapture: (event: DragEvent<HTMLElement>) => {
      if (!enabled || !hasDraggedScreenContent(event.dataTransfer)) return;
      const hit = resolve(event);
      setBlockDropPreview(null);
      if (!hit) return;
      event.preventDefault();
      event.stopPropagation();
      dropOnScreen(hit.drop, hit.content);
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setBlockDropPreview(null);
    },
  };
}
