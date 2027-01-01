/**
 * Vendored from assistant-ui Elements（`thread.tsx` 的 `ThreadScrollToBottom`）。
 *
 * ⛔ 上游把它包在 `<ThreadPrimitive.ScrollToBottom asChild>` 里,由 `ThreadPrimitive.Viewport`
 * 推导贴底状态。**这里不引入 Viewport**(理由见本目录 README):`atBottom` 由宿主既有的
 * `onAtBottomChange` 单向喂进来,点击也只回调出去,这个组件自己不读也不写 scrollTop。
 *
 * 保留上游的 `disabled` + `disabled:invisible`(而不是条件挂载):按钮常驻 DOM,
 * 贴底时只是不可见不可点。这样 a11y 名字稳定,也不会在贴底边界上反复 mount/unmount。
 */
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator';
import { ArrowDownIcon } from '@/lib/icons'
import { Hint, Tooltip } from '@/components/ui/Tooltip';
import type { FC } from 'react';
import { Button } from '@renderer/lib/ui/button';
import { BoundShortcut } from '@renderer/lib/ui/shortcut';
import { cn } from '@renderer/utils/utils';
import { composerBandClearance } from './thread-scroll-to-bottom.css';

type ThreadScrollToBottomProps = {
  /** 视口是否已在末尾。true ⇒ 按钮 disabled 且不可见。 */
  atBottom: boolean;
  onScrollToBottom: () => void;
  /** tooltip 与 sr-only 名字(宿主提供已翻译文案)。 */
  label: string;
  syncLabel?: string;
  className?: string;
};

export const ThreadScrollToBottom: FC<ThreadScrollToBottomProps> = ({
  atBottom,
  onScrollToBottom,
  label,
  syncLabel,
  className,
}) => (
  <>
    {/* Anchor both overlays to the composer so showing the arrow never moves the sync status. */}
    {syncLabel && (
      <span data-testid="session-history-sync" role="status" className="pointer-events-none absolute right-0 bottom-full mb-2 flex max-w-[calc(50%-1.5rem)] items-center gap-2 rounded-2xl bg-[var(--chat-bg)] px-2 py-1 text-xs text-foreground-muted">
        <LoadingIndicator size="inline" />
        <span className="min-w-0 [overflow-wrap:anywhere]">{syncLabel}</span>
      </span>
    )}
    <div
      data-slot="aui-thread-scroll-to-bottom"
      className={cn(
        'pointer-events-none absolute inset-x-0 bottom-full z-1 flex justify-center',
        !atBottom && '-mb-4',
        composerBandClearance,
        className
      )}
    >
      <Tooltip.Provider delay={0}>
        <Hint label={<>{label} <BoundShortcut commandId="chat.scrollToBottom" /></>} side={syncLabel ? 'left' : 'top'} sideOffset={4}>
          <Button variant="outline" size="icon-md" disabled={atBottom} onClick={onScrollToBottom}
            className="aui-button-icon active:scale-90 aui-thread-scroll-to-bottom pointer-events-auto shadow-lift disabled:invisible disabled:hidden">
            <ArrowDownIcon />
            <span className="sr-only">{label}</span>
          </Button>
        </Hint>
      </Tooltip.Provider>
    </div>
  </>
);
