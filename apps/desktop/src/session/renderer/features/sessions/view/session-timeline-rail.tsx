import { ChevronDown, ChevronUp } from '@/lib/icons';
import { formatNumber, metadataSeparator } from '@/i18n/format'
import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { HoverCard } from '@/components/ui/RowHoverCard';
import { useProbedRef } from '@/lib/overlayOcclusion';
import { cn } from '@renderer/utils/utils';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import {
  ITEM_SIZE,
  PILL_WIDTH,
  markerWidth,
  railCapacity,
  turnsPerTick,
} from './session-timeline-geometry';
import { ticksFromTurns, type TimelineSender, type TimelineTurn } from './session-timeline-turns';
import { chatDisplayName } from '@renderer/lib/chat/chat-name';
import type { useOutline } from './session-timeline-outline';

/**
 * The rail itself: ticks, lens and preview cards, given the turns. Split from
 * `SessionTimeline` (which owns the store reads and the reading line) so
 * 「一条 260 轮的会话画成什么样」判得起来 —— 疏密与框内框外都是**布局**属性,
 * 只有真 Chromium 说得清,而挂 `SessionTimeline` 要连上 sessionRegistry
 * 与整条 transcript。判据在 `tests/browser/session-timeline-overflow-5456.test.tsx`。
 */
type Translate = ReturnType<typeof useSessionMessages>['translate'];

/** `chat`: the group's name as the rail read it this render (`chatDisplayName`), null when it has none. */
function senderLabel(sender: TimelineSender | undefined, chat: string | null, translate: Translate): string {
  if (!sender) return translate('session.timelineYou');
  switch (sender.kind) {
    case 'gugu':
      return translate('transcript.deliveryLegacySender');
    case 'session':
      return `${sender.name}${metadataSeparator()}${translate('transcript.deliveryViaSession')}`;
    case 'extension':
      return `${sender.name}${metadataSeparator()}${translate('transcript.deliveryViaExtension')}`;
    case 'group':
      return `${sender.name}${metadataSeparator()}${chat ? translate('transcript.deliveryViaGroup', { chat }) : translate('transcript.deliveryViaUnnamedGroup')}`;
    case 'chat':
      return `${sender.name}${metadataSeparator()}${translate('transcript.deliveryViaChat')}`;
  }
}

export function SessionTimelineRail({
  turns,
  currentTurnId,
  onJump,
  railRef,
  outline,
}: {
  turns: TimelineTurn[];
  /** The turn under the reading line; its tick is drawn solid. */
  currentTurnId: string | null;
  onJump: (anchorItemId: string) => void;
  /** `SessionTimeline` reads the reading line off this node's parent. */
  railRef?: React.RefObject<HTMLElement | null>;
  outline?: ReturnType<typeof useOutline>;
}) {
  const { translate } = useSessionMessages();
  const ownRef = useRef<HTMLElement | null>(null);
  const navRef = railRef ?? ownRef;
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  // 轨高只有量出来才知道 —— 它跟着窗口、侧栏、工作区面板一起变,而一格代表几轮全看它。
  // ⚠️ 用 layout effect 先量一次:量到之后才知道格数,放到 useEffect 里就会先按 `MAX_TICKS`
  // 画一帧,矮的窗口那一帧是真的溢出。依赖写 `hasTurns` —— 轨是从 0 轮长出来的,`[]` 会让
  // observer 永远挂不上后来才出现的那个 nav。
  const [railHeight, setRailHeight] = useState(0);
  // A tick draws again only when what it shows changed (`TimelineTick`); the jump it calls is always the latest one.
  const latestJump = useRef(onJump);
  latestJump.current = onJump;
  const jump = useCallback((anchorItemId: string) => latestJump.current(anchorItemId), []);
  const hasTurns = turns.length > 0 || Boolean(outline?.page.older || outline?.page.newer);
  useLayoutEffect(() => {
    const rail = navRef.current;
    if (!rail) return;
    setRailHeight(rail.clientHeight);
    const observer = new ResizeObserver((entries) => {
      setRailHeight(entries[entries.length - 1]?.contentRect.height ?? 0);
    });
    observer.observe(rail);
    return () => observer.disconnect();
  }, [navRef, hasTurns]);

  if (!hasTurns) return null;

  const paging = Number(Boolean(outline?.page.older)) + Number(Boolean(outline?.page.newer));
  const capacity = railCapacity(railHeight - paging * ITEM_SIZE);
  let stride = turnsPerTick(turns.length, capacity);
  let ticks = ticksFromTurns(turns, stride, paging > 0);
  // Keeping the page and the loaded end apart can cost one tick: take the next stride rather than overflow the column.
  while (ticks.length > capacity && stride < turns.length) ticks = ticksFromTurns(turns, ++stride, true);
  const currentIndex = currentTurnId ? turns.findIndex((turn) => turn.id === currentTurnId) : -1;

  return (
    <nav
      ref={navRef}
      data-region="session-timeline"
      data-timeline-stride={stride}
      aria-label={translate('session.timelineLabel')}
      aria-busy={outline?.asking}
      // inset-y-0 + justify-center:轨道**就是**这一列的高度,格数由它算出来,所以永远落在框内。
      // ❌ top-1/2 + -translate-y-1/2 —— 那是让一条「内容高度」的轨从中点往两头长,越长越出框。
      // 轨占满整列后自己不吃指针事件,否则那 36px 宽的空白车道会替 transcript 挡掉点击。
      className="pointer-events-none absolute inset-y-0 left-3 z-10 flex flex-col items-start justify-center"
    >
      {outline?.page.older && <OutlinePageButton direction="older" outline={outline} />}
      {ticks.map((tick, index) => (
        <TimelineTick
          key={tick.turn.id}
          turn={tick.turn}
          from={tick.from}
          to={tick.to}
          delivered={tick.delivered}
          // Read here, every render: a group renamed redraws its tick (the turn object does not change for a rename).
          chat={tick.turn.sender?.kind === 'group' && tick.turn.sender.chatId ? chatDisplayName(tick.turn.sender.chatId) : null}
          index={index}
          isCurrent={currentIndex >= 0 && currentIndex + 1 >= tick.from && currentIndex + 1 <= tick.to}
          width={markerWidth(index, hoveredIndex)}
          onHover={setHoveredIndex}
          onJump={jump}
        />
      ))}
      {outline?.page.newer && <OutlinePageButton direction="newer" outline={outline} />}
    </nav>
  );
}

function OutlinePageButton({ direction, outline }: { direction: 'older' | 'newer'; outline: ReturnType<typeof useOutline> }) {
  const { translate } = useSessionMessages();
  const Icon = direction === 'older' ? ChevronUp : ChevronDown;
  const label = translate(direction === 'older' ? 'session.timelineOlderPage' : 'session.timelineNewerPage');
  return (
    <button type="button" className="pointer-events-auto shrink-0 rounded-sm text-foreground-muted hover:text-foreground"
      style={{ width: ITEM_SIZE, height: ITEM_SIZE }} aria-label={label} title={label} disabled={outline.asking}
      onClick={() => outline.move(direction)}>
      <Icon size={ITEM_SIZE} aria-hidden="true" />
    </button>
  );
}

/**
 * One tick. Its labels (sender, range, jump) are put into words when the tick changes, not on every render of the rail:
 * a message arriving redraws the rail, and the turns it draws keep their objects (`useTranscriptTimeline`). What a label
 * reads beyond its props is the language (`useSessionMessages`, which redraws it); a group's name comes in as `chat`.
 */
const TimelineTick = memo(function TimelineTick({ turn, chat, from, to, delivered, index, isCurrent, width, onHover, onJump }: {
  turn: TimelineTurn;
  chat: string | null;
  from: number;
  to: number;
  delivered: boolean;
  index: number;
  isCurrent: boolean;
  width: number;
  onHover: (index: number | null) => void;
  onJump: (anchorItemId: string) => void;
}) {
  const { translate } = useSessionMessages();
  const previewRef = useProbedRef<HTMLDivElement>('session-preview-card');
  const spansMany = to > from;
  const label = senderLabel(turn.sender, chat, translate);
  const range = translate('session.timelineTurnRange', { from: formatNumber(from), to: formatNumber(to) });
  // design.md:blue 只表示 live/running/connected/**currently selected**;「这一轮是不是
  // 从别处送进来的」是来源属性,不是活的状态,不该抢那个蓝 —— 2026-09-22 按它改:isCurrent
  // 一件事拿蓝(foreground-info = --live),delivered 只改墨的填充比例(深浅)分来源。
  const tone = isCurrent
    ? 'bg-foreground-info'
    : delivered
      ? 'bg-foreground/70 group-hover:bg-foreground group-kbd-focus:bg-foreground'
      : 'bg-foreground-muted/40 group-hover:bg-foreground-muted group-kbd-focus:bg-foreground-muted';
  const jumpLabel = delivered
    ? translate('session.jumpToDelivery', { sender: label, prompt: [...turn.prompt].slice(0, 50).join('') })
    : translate('session.jumpToTurn', { prompt: [...turn.prompt].slice(0, 50).join('') });
  return (
    <HoverCard.Root>
      <HoverCard.Trigger
        data-slot="preview-card-trigger"
        delay={100}
        closeDelay={100}
        render={
          <button
            type="button"
            // 一格代表多轮时读屏也要说清它覆盖了哪几轮 —— 否则「跳到这一轮」这句是假的。
            aria-label={spansMany ? `${range}${metadataSeparator()}${jumpLabel}` : jumpLabel}
            aria-current={isCurrent ? 'location' : undefined}
            data-tick-index={index}
            data-tick-span={`${from}-${to}`}
            data-tick-current={isCurrent ? 'true' : undefined}
            data-tick-sender={turn.sender?.kind}
            className="group pointer-events-auto flex items-center rounded-sm outline-none"
            style={{ height: ITEM_SIZE, width: ITEM_SIZE }}
            onMouseEnter={() => onHover(index)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(index)}
            onBlur={() => onHover(null)}
            onClick={() => onJump(turn.anchorItemId)}
          />
        }
      >
        <span
          data-slot="tick"
          className={cn(
            'pointer-events-none rounded-full transition-[width,background-color] duration-[var(--dur-med)] ease-out motion-reduce:transition-none',
            tone
          )}
          style={{ width, height: PILL_WIDTH }}
        />
      </HoverCard.Trigger>
      <HoverCard.Content ref={previewRef} data-slot="preview-card-content" align="center" side="right" sideOffset={8} surfaceClassName="flex w-72 flex-col gap-1 p-3">
        <div
          data-slot="preview-sender"
          className={cn(
            'flex items-center gap-1 text-xs',
            // 同一条法:delivered 是来源,不是活的,不拿蓝 —— 用墨深浅(见上方 tone)。
            delivered ? 'text-foreground' : 'text-foreground-muted'
          )}
        >
          {delivered && <span aria-hidden="true" className="size-1.5 rounded-full bg-foreground" />}
          <span className="truncate">{label}</span>
          {/* 这一格代表多轮时才写出轮次区间:一格一轮的会话不该多出一行没用的元信息。 */}
          {spansMany && (
            <span data-slot="preview-range" className="ml-auto shrink-0 tabular-nums">
              {range}
            </span>
          )}
        </div>
        <p className="line-clamp-2 text-sm font-medium">{turn.prompt}</p>
        {turn.reply && <p className="line-clamp-4 text-xs text-foreground-muted">{turn.reply}</p>}
      </HoverCard.Content>
    </HoverCard.Root>
  );
});
