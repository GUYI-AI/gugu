/** @jsxImportSource solid-js */
/**
 * 后台任务那一句和它展开的单子 —— 两处共用:挂在末尾那条回复的过程行上(`ConversationMessage`),
 * 或者没有可挂的回复时单独一行贴在列表最后(`background-tasks.def.tsx`)。
 *
 * 画法沿用原来「输出」卡里后台命令 / 子智能体那两节(同一套密度面板、同一套图标和措辞),只是从浮层挪进了列表。
 */
import { chatThemeStyle, useTheme } from '@session-chat/components/contexts/ThemeContext';
import { useViewShown } from '@session-chat/view-visibility';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { IconSquareTerminal, IconStop, IconUser, IconX } from '@session-chat/components/primitives/icons';
import type { BackgroundCommandEntry } from '@session-chat/lib/background-command-roster';
import { formatElapsed } from '@session-chat/lib/format-elapsed';
import type { SubagentRosterEntry } from '@session-chat/lib/subagent-roster';
import { useChatTranslator, type ChatTranslator } from '@session-chat/localization';
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { MeasureCtx } from '@session-chat/core/define';
import { applySoftWraps, measureSoftWrap } from '@session-chat/core/measure/soft-wrap';
import { backgroundCommandToggleId } from '@session-chat/state/flatten';
import { readableLabel, rowTranslator } from '../readable-label';
import { SubagentProgress } from './SubagentProgress';
import {
  backgroundTaskButton,
  backgroundTaskCommand,
  backgroundTaskDismiss,
  backgroundTaskIcon,
  backgroundTaskLine,
  backgroundTaskMeta,
  backgroundTaskName,
  backgroundTaskToggle,
  backgroundTaskRow,
  backgroundTasksList,
  backgroundTaskStop,
  subagentPanel,
  subagentPanelElapsed,
  subagentPanelEmpty,
  subagentPanelMeta,
  subagentPanelModel,
  subagentPanelName,
} from './background-tasks.css';

/** 单子的行距、内距和与上面那一行的空隙。 */
const ROW_GAP = 4;
const LIST_PAD = 4;
const LIST_TOP = 4;
const AGENT_META_W = 104;
const AGENT_META_FONT_SIZE = 12;
const AGENT_META_LINE_H = 20;

/** 名字那一格的宽:list padding 8、row padding 16、icon 20,其余每一项前面一个 8px 的空。 */
function nameWidth(ctx: MeasureCtx, controls: number): number {
  return Math.min(600, ctx.width) - 52 - controls;
}

function backgroundTaskNameLayout(name: string, ctx: MeasureCtx, controls = 0) {
  return readableLabel(name, ctx, nameWidth(ctx, controls), 14, 20);
}

/**
 * 一段多行字按行各自排换行再拼回去(执行卡片 `layoutExecuteLines` 同一个做法)。
 * ❌ 整段交给 `measureSoftWrap`:它把原有的硬换行也报成一个换行点,`applySoftWraps` 再插一个 ⇒ 每个硬换行
 * 画成一行空行,行数比量出来的多 —— 原来整条命令铺开时就是这么多出来的。
 */
function wrapByLine(text: string, wrapLine: (line: string) => { text: string; lines: number }) {
  const lines = text.split('\n').map(wrapLine);
  return { text: lines.map((line) => line.text).join('\n'), lines: lines.reduce((sum, line) => sum + line.lines, 0) };
}

/**
 * 一条后台命令在单子里怎么写(owner 2026-11-12:「命令行怎么是全部内容展示,不渐进披露吗」)。
 *
 * - 收着:一行。有供应商给的短说明就写说明,没有就写命令的第一行;放不下省略号收尾 —— 高度恒为一行,
 *   ❌ 把整条命令折成七八行铺在单子里。
 * - 有东西藏着(有说明 ⇒ 命令藏着;命令不止一行或一行放不下)那一行才是开关;点开就地写全:上面一行是开关
 *   (说明;没说明就是「后台命令」,与执行卡片「执行」+ 命令同一个样子),下面是整条命令(代码字体)。
 *   整条命令 ❌ 放进开关按钮里:按钮里的字选不中、复制不了,读屏会把整条命令当按钮的名字念出来。
 *
 * 量和画读同一份:Render 直接把这里排好换行的字贴上去,❌ 让浏览器自己再排一遍。
 */
function backgroundCommandLayout(entry: BackgroundCommandEntry, ctx: MeasureCtx, controls = 0) {
  const width = nameWidth(ctx, controls);
  // CRLF 的 \r 量的时候不算一个字、画的时候 pre-wrap 下另算 ⇒ 一进来就收成 \n。
  const name = entry.name.replace(/\r\n?/g, '\n');
  const summary = entry.summary?.replace(/\r\n?/g, '\n');
  const first = summary ?? name.split('\n')[0];
  const expandable = summary !== undefined || first !== name || readableLabel(first, ctx, width, 14, 20).width > width;
  if (!expandable || !entry.open) return { expandable, open: false as const, line: first, command: null, codeLineHeight: 0, height: 20 };
  const head = wrapByLine(summary ?? rowTranslator(ctx)('transcript.backgroundCommand'), (part) => {
    const laid = readableLabel(part, ctx, width, 14, 20);
    return { text: laid.text, lines: laid.height / 20 };
  });
  const code = ctx.theme.fonts.code;
  const command = wrapByLine(name, (part) => {
    const wrap = measureSoftWrap(part, Math.max(1, width), code.font);
    return { text: applySoftWraps(part, wrap.softWrapOffsets), lines: wrap.visualLineCount };
  });
  return {
    expandable,
    open: true as const,
    line: head.text,
    command: command.text,
    codeLineHeight: code.lineHeight,
    height: head.lines * 20 + command.lines * code.lineHeight,
  };
}

const commandControls = (ctx: { commands?: MeasureCtx['commands'] }): number =>
  (ctx.commands?.onStopBackgroundTask ? 32 : 0) + (ctx.commands?.onDismissBackgroundTask ? 32 : 0);

function backgroundTaskMetaText(agent: SubagentRosterEntry, translate: ChatTranslator, elapsed: string): string {
  return [
    agent.completedSteps > 0
      ? translate(agent.completedSteps === 1 ? 'transcript.backgroundTasks.stepsOne' : 'transcript.backgroundTasks.steps', { count: agent.completedSteps })
      : '',
    elapsed,
  ].filter(Boolean).join(translate('metadata.separator'));
}

/** 量高用的最坏单位串:秒/分的任何实时值都不会比 `00m00s` 宽,小时不会比 `00h00m` 宽(评审)。 */
const worstElapsed = (ms: number): string => (ms >= 3_600_000 ? '00h00m' : '00m00s');

/** 元数据按实际的等宽小字量好并写入同一组换行，避免浏览器另换一遍后把行撑高。
 *  文案用实时值、量高按本单位的最坏串预留(评审):行内计时器每秒都在跳,预留高度必须覆盖本单位的任何一跳
 *  (9m59s → 10m00s 那一跳换行也顶不出去),否则外层固定高度会在某一跳把行裁掉。 */
export function backgroundTaskMetaLayout(agent: SubagentRosterEntry, ctx: MeasureCtx, elapsed = formatElapsed(agent.elapsedMs)) {
  const translate = rowTranslator(ctx);
  const font = `400 ${AGENT_META_FONT_SIZE}px ${ctx.theme.config.fonts.mono.join(', ')}`;
  const text = backgroundTaskMetaText(agent, translate, elapsed);
  const wrap = measureSoftWrap(text.replace(/\d/g, '0'), AGENT_META_W, font);
  // 没有时长的行不给量高编一个:预留串与文案同形。
  const reserved = measureSoftWrap(backgroundTaskMetaText(agent, translate, elapsed ? worstElapsed(agent.elapsedMs) : elapsed).replace(/\d/g, '0'), AGENT_META_W, font);
  return {
    text: applySoftWraps(text, wrap.softWrapOffsets),
    height: reserved.visualLineCount * AGENT_META_LINE_H,
  };
}

export function measuredBackgroundListHeight(commands: readonly BackgroundCommandEntry[], agents: readonly SubagentRosterEntry[], ctx: MeasureCtx): number {
  const rows = [
    ...commands.map(entry => backgroundCommandLayout(entry, ctx, commandControls(ctx)).height + 8),
    ...agents.map(entry => {
      const nameH = backgroundTaskNameLayout(entry.name, ctx,
        (ctx.width < 360 ? 0 : AGENT_META_W + 8) + (entry.canCancel && ctx.commands?.onStopBackgroundTask ? 32 : 0) + (ctx.commands?.onDismissBackgroundTask ? 32 : 0)).height;
      const metaH = backgroundTaskMetaLayout(entry, ctx).height;
      return (ctx.width < 360 ? nameH + metaH : Math.max(nameH, metaH)) + 8;
    }),
  ];
  return rows.length ? LIST_TOP + LIST_PAD * 2 + rows.reduce((a, b) => a + b, 0) + (rows.length - 1) * ROW_GAP : 0;
}

/** 「后台 · 2 条命令 · 1 个子智能体」。 */
export function backgroundTasksLabel(
  translate: ChatTranslator,
  commandCount: number,
  agentCount: number
): string {
  const parts: string[] = [];
  if (commandCount > 0)
    parts.push(translate(commandCount === 1 ? 'transcript.backgroundTasks.commandsOne' : 'transcript.backgroundTasks.commands', { count: commandCount }));
  if (agentCount > 0)
    parts.push(translate(agentCount === 1 ? 'transcript.backgroundTasks.subagentsOne' : 'transcript.backgroundTasks.subagents', { count: agentCount }));
  return translate('transcript.backgroundTasks.label', { parts: parts.join(translate('metadata.separator')) });
}

/** 悬停开 / 离开关的延时(原来摘要卡同一对):扫过去不闪,从行挪到浮层上的那一下不关。 */
const OPEN_DELAY_MS = 220;
const CLOSE_DELAY_MS = 160;
/** 浮层与行之间的空、与窗口边的最小距离、浮层宽(= css 里的 320)。 */
const PANEL_GAP = 6;
const VIEWPORT_PAD = 8;
const PANEL_W = 320;

/**
 * 浮层放哪:窗口够宽就贴在行右边、与行顶对齐;不够就放到行下方(下面放不下翻到上方)、与行**右**对齐 ——
 * 留出左边那一列名字,鼠标往下挪到下一行不会先撞上这张浮层。上下都放不下时贴着窗口底;始终夹在窗口里。
 * 纯函数,便于单测 —— 量好的矩形进、`top/left` 出。
 */
export function placeSubagentPanel(
  anchor: { top: number; bottom: number; left: number; right: number },
  panel: { width: number; height: number },
  viewport: { width: number; height: number },
  previous?: { top: number; left: number }
): { top: number; left: number } {
  const clampTop = (top: number): number => Math.max(VIEWPORT_PAD, Math.min(top, viewport.height - VIEWPORT_PAD - panel.height));
  const clampLeft = (left: number): number => Math.max(VIEWPORT_PAD, Math.min(left, viewport.width - VIEWPORT_PAD - panel.width));
  // 内容展开时只把原位置夹回窗口内,不翻到行的另一侧把静止的指针留在卡外。
  if (previous) return { top: clampTop(previous.top), left: clampLeft(previous.left) };
  const beside = anchor.right + PANEL_GAP;
  if (beside + panel.width <= viewport.width - VIEWPORT_PAD) return { top: clampTop(anchor.top), left: beside };
  const below = anchor.bottom + PANEL_GAP;
  const above = anchor.top - PANEL_GAP - panel.height;
  const top =
    below + panel.height <= viewport.height - VIEWPORT_PAD ? below : above >= VIEWPORT_PAD ? above : clampTop(below);
  return { top, left: clampLeft(anchor.right - panel.width) };
}

/** 展开的单子:一行一个任务 —— 图标、名字、(子智能体)步数与时长、停止、×(只收起,❌ 不停)。 */
export function BackgroundTasksList(props: {
  commands: readonly BackgroundCommandEntry[];
  subagents: readonly SubagentRosterEntry[];
  measureCtx: () => MeasureCtx;
  /** 单子住在哪一行(那一行的 unit id):点开一条命令时 ChatRoot 把这一行钉在原处,❌ 在读者眼皮底下跳。 */
  anchorId?: string;
}) {
  const translate = useChatTranslator();
  const commands = useCommands();

  // 单子挂着才数秒:收着时屏上没有跟着时间走的数(与原来那张卡「开着才跳」同一条)。
  // Tasks are stamped on the session's machine: count on that clock (`conversationClock`).
  const clock = () => commands().conversationClock?.() ?? Date.now();
  const [now, setNow] = createSignal(clock());
  createEffect(() => {
    setNow(clock());
    const timer = setInterval(() => setNow(clock()), 1000);
    onCleanup(() => clearInterval(timer));
  });
  // 后台命令不画时长:它的起点没记在调用上,❌ 为了对称编一个(原来那张卡同一条)。
  const elapsed = (startedAt?: number): string =>
    startedAt === undefined ? '' : formatElapsed(Math.max(0, now() - startedAt));

  const stop = (event: MouseEvent, stopId: string): void => {
    event.stopPropagation();
    commands().onStopBackgroundTask?.({ stopId });
  };
  const dismiss = (event: MouseEvent, entryId: string): void => {
    event.stopPropagation();
    commands().onDismissBackgroundTask?.({ entryId });
  };
  const DismissButton = (p: { entryId: string }) => (
    <Show when={commands().onDismissBackgroundTask}>
      <button
        type="button"
        class={`${backgroundTaskButton} ${backgroundTaskDismiss}`}
        title={translate('transcript.backgroundTasks.dismiss')}
        aria-label={translate('transcript.backgroundTasks.dismiss')}
        onClick={(event) => dismiss(event, p.entryId)}
      >
        <IconX />
      </button>
    </Show>
  );

  // 悬停子智能体那一行 → 它的工具时间线。状态按 id 记在单子上,❌ 记在行里:名单每来一次更新条目都是新对象,
  // <For> 会把行换掉,记在行里浮层就跟着每次更新闪一下。
  const shown = useViewShown();
  const anchors = new Map<string, HTMLElement>();
  const [hoveredId, setHoveredId] = createSignal<string | null>(null);
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (id: string | null, delay: number): void => {
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => setHoveredId(id), delay);
  };
  createEffect(() => {
    if (shown()) return;
    clearTimeout(hoverTimer);
    setHoveredId(null);
  });
  onCleanup(() => clearTimeout(hoverTimer));
  const hovered = createMemo(() => {
    const id = hoveredId();
    return id === null ? undefined : props.subagents.find((agent) => agent.id === id);
  });

  return (
    <div class={backgroundTasksList} style={{ 'margin-top': `${LIST_TOP}px` }} data-slot="background-tasks-list">
      <For each={props.commands}>
        {(command) => {
          const layout = createMemo(() => backgroundCommandLayout(command, props.measureCtx(), commandControls({ commands: commands() })));
          return (
            // 收着时悬停给整条命令(桌面上瞄一眼);点开后整条已经写在行里,不再叠一个系统提示。
            <div class={backgroundTaskRow} data-slot="background-task" data-task-kind="command" data-open={layout().open ? '' : undefined}
              title={layout().open ? undefined : command.name}>
              <span class={backgroundTaskIcon}>
                <IconSquareTerminal />
              </span>
              <Show when={layout().expandable} fallback={<span class={`${backgroundTaskName} ${backgroundTaskLine}`}>{layout().line}</span>}>
                <span class={backgroundTaskName}>
                  {/* 开关走 ChatRoot 既有的 `data-collapse-id` 点击委派(与「后台 · …」那一句同一条),❌ 自己再挂一套开合状态。
                      只挂在这一行上:停止 / × 与点开后的整条命令都在它外面 —— 点它们不会顺带开合,命令也选得中。 */}
                  <button
                    type="button"
                    class={`${backgroundTaskToggle}${layout().open ? '' : ` ${backgroundTaskLine}`}`}
                    data-slot="background-task-toggle"
                    data-collapse-id={backgroundCommandToggleId(command.id)}
                    data-collapse-anchor={props.anchorId}
                    aria-expanded={layout().open}
                  >
                    {layout().line}
                  </button>
                  <Show when={layout().command}>
                    {(full) => <span class={backgroundTaskCommand} data-slot="background-task-command" style={{ 'line-height': `${layout().codeLineHeight}px` }}>{full()}</span>}
                  </Show>
                </span>
              </Show>
            <Show when={commands().onStopBackgroundTask}>
                <button
                  type="button"
                  class={`${backgroundTaskButton} ${backgroundTaskStop}`}
                  title={translate('transcript.backgroundTasks.stopCommand')}
                  aria-label={translate('transcript.backgroundTasks.stopCommand')}
                  onClick={(event) => stop(event, command.taskId)}
                >
                  <IconStop />
                </button>
              </Show>
              <DismissButton entryId={command.id} />
            </div>
          );
        }}
      </For>
      <For each={props.subagents}>
        {(agent) => {
          // 量出来的字与预留的高读同一份;计时器每秒跳一次,只算一遍。
          const meta = createMemo(() => backgroundTaskMetaLayout(agent, props.measureCtx(), elapsed(agent.startedAt)));
          return (
            // ❌ 原生 title:悬停已经弹出写全名字的浮层,再叠一个系统提示会盖在它上面(原卡同一条)。
            <div
              ref={(el) => anchors.set(agent.id, el)}
              class={backgroundTaskRow}
              data-slot="background-task"
              data-task-kind="subagent"
              onMouseEnter={() => schedule(agent.id, hoveredId() === null ? OPEN_DELAY_MS : 0)}
              onMouseLeave={() => schedule(null, CLOSE_DELAY_MS)}
            >
              <span class={backgroundTaskIcon}>
                <IconUser />
              </span>
              <span style={{ display: 'flex', 'flex-direction': props.measureCtx().width < 360 ? 'column' : 'row', gap: props.measureCtx().width < 360 ? '0' : '8px', flex: 1, 'min-width': 0 }}>
              <span class={backgroundTaskName}>{backgroundTaskNameLayout(agent.name, props.measureCtx(), (props.measureCtx().width < 360 ? 0 : AGENT_META_W + 8) + (agent.canCancel && commands().onStopBackgroundTask ? 32 : 0) + (commands().onDismissBackgroundTask ? 32 : 0)).text}</span>
              {/* 量高按最坏串预留了行数(`backgroundTaskMetaLayout`),画也占满这些行:❌ 只画实时文案那一行,
                  行比量的矮,单子底下空出一截。用 min-height 不用 height:真比预留还宽时照样长高,❌ 裁字。 */}
              <span class={backgroundTaskMeta} data-slot="background-task-meta" style={{ width: `${AGENT_META_W}px`, 'white-space': 'pre-wrap',
                'min-height': `${meta().height}px` }}>
                {meta().text}
              </span>
              </span>
              <Show when={agent.canCancel && commands().onStopBackgroundTask}>
                <button
                  type="button"
                  class={`${backgroundTaskButton} ${backgroundTaskStop}`}
                  title={translate('transcript.backgroundTasks.stopSubagent')}
                  aria-label={translate('transcript.backgroundTasks.stopSubagent')}
                  onClick={(event) => stop(event, agent.launchToolCallId)}
                >
                  <IconStop />
                </button>
              </Show>
              <DismissButton entryId={agent.id} />
            </div>
          );
        }}
      </For>
      <Show when={shown() && hovered()}>
        {(agent) => (
          <SubagentPanel
            agent={agent()}
            anchor={() => anchors.get(agent().id)}
            elapsed={agent().startedAt === undefined ? formatElapsed(agent().elapsedMs) : elapsed(agent().startedAt)}
            onEnter={() => schedule(agent().id, 0)}
            onLeave={() => schedule(null, CLOSE_DELAY_MS)}
          />
        )}
      </Show>
    </div>
  );
}

/**
 * 子智能体的浮层:名字、模型与时长、它自己跑过的每一步(原来摘要卡里那张,停止与 × 已经长在行上,这里不再重复)。
 *
 * ⚠️ 这些调用**不**在主消息列表里出现,这儿是唯一能看到它们的地方 —— ❌ 嫌长截掉几条,太长给滚动。
 *
 * Use the host’s existing popup layer: fixed positioning inside a transcript pane does not escape its stacking context.
 * Carry the transcript’s typography; inherit light/dark tokens from the host layer.
 */
function SubagentPanel(props: {
  agent: SubagentRosterEntry;
  anchor: () => HTMLElement | undefined;
  elapsed: string;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const translate = useChatTranslator();
  const commands = useCommands();
  const theme = useTheme();
  const [pos, setPos] = createSignal<{ top: number; left: number } | null>(null);
  let panelEl: HTMLDivElement | undefined;
  let placementKey: string | undefined;

  const place = (): void => {
    const anchor = props.anchor();
    if (!anchor || !panelEl || !anchor.isConnected) return;
    const rect = anchor.getBoundingClientRect();
    const nextKey = [rect.top, rect.bottom, rect.left, rect.right, window.innerWidth, window.innerHeight].join(',');
    setPos(
      placeSubagentPanel(
        rect,
        { width: panelEl.offsetWidth || PANEL_W, height: panelEl.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        nextKey === placementKey ? untrack(pos) ?? undefined : undefined
      )
    );
    placementKey = nextKey;
  };
  // 步数变了浮层会长高,重新放一次;滚动(行跟着虚拟列表挪)与窗口变化也一样。
  createEffect(() => {
    void props.agent.calls.length;
    void props.agent.id;
    place();
  });
  const onScrollOrResize = (): void => place();
  onMount(() => {
    const observer = new ResizeObserver(place);
    observer.observe(panelEl!);
    const anchor = props.anchor();
    if (anchor) observer.observe(anchor);
    onCleanup(() => observer.disconnect());
  });
  window.addEventListener('scroll', onScrollOrResize, true);
  window.addEventListener('resize', onScrollOrResize);
  onCleanup(() => {
    window.removeEventListener('scroll', onScrollOrResize, true);
    window.removeEventListener('resize', onScrollOrResize);
  });

  const mount = (): Node => commands().popupContainer?.() ?? props.anchor()?.ownerDocument.body ?? document.body;

  return (
    <Portal mount={mount()}>
      <div
        ref={(el) => {
          panelEl = el;
          queueMicrotask(place);
        }}
        class={subagentPanel}
        data-slot="subagent-hover-panel"
        data-chat-overlay=""
        style={{
          ...chatThemeStyle(theme()),
          top: `${pos()?.top ?? 0}px`,
          left: `${pos()?.left ?? 0}px`,
          // 量好位置之前先不露:第一帧在 (0,0) 闪一下。
          visibility: pos() ? 'visible' : 'hidden',
        }}
        onMouseEnter={() => props.onEnter()}
        onMouseLeave={() => props.onLeave()}
      >
        <span class={subagentPanelName}>{props.agent.name}</span>
        <div class={subagentPanelMeta}>
          <Show when={props.agent.model}>
            <span class={subagentPanelModel}>{props.agent.model}</span>
          </Show>
          <span class={subagentPanelElapsed}>{props.elapsed}</span>
        </div>
        <Show
          when={props.agent.calls.length > 0}
          fallback={<span class={subagentPanelEmpty}>{translate('transcript.backgroundTasks.noSteps')}</span>}
        >
          <SubagentProgress calls={props.agent.calls} />
        </Show>
      </div>
    </Portal>
  );
}
