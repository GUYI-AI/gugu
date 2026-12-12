import { Monitor, Server } from '@/lib/icons';
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/lib/ui/tooltip';
import { cn } from '@renderer/utils/utils';

// owner 10-28:会话列表不标机器(机器只在悬停卡里写)。这里只剩群文件夹里的文件存在哪台机器上(FileHostMark)。

/**
 * The machine mark itself, wherever something says which machine it is on (a task's row, a file kept on a machine): an icon
 * only, in the faintest ink — Monitor for this computer, Server for another — and everything else said on hover.
 */
export function HostMark({ local = false, label, dimmed = false, long = false, ...data }: {
  local?: boolean; label: string; dimmed?: boolean; /** A sentence rather than a name: the hover wraps. */ long?: boolean;
} & { [key: `data-${string}`]: string }) {
  const Icon = local ? Monitor : Server;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span {...data} aria-label={label} className="text-foreground-tertiary-passive flex shrink-0 items-center">
            <Icon className={cn('size-3', dimmed && 'opacity-60')} />
          </span>
        }
      />
      <TooltipContent className={long ? 'max-w-72' : 'whitespace-nowrap'}>{label}</TooltipContent>
    </Tooltip>
  );
}
