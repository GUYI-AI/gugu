import { Button } from '@/components/ui/Button'
import type { CloudComputerTalk } from './talk'

/** 输入框上方那一句。`floating`:浮在输入框上沿,不占对话的高度。 */
export function CloudComputerTalkLine({ talk, floating }: { talk: CloudComputerTalk; floating?: boolean }) {
  return (
    <div className={`flex justify-center px-4 pb-1 ${floating ? 'pointer-events-none absolute inset-x-0 bottom-full' : ''}`}>
      <div role="status" data-testid="cloud-computer-talk" data-kind={talk.kind}
        className="pointer-events-auto flex items-center gap-2 rounded-full bg-[var(--chat-bg)] px-2 text-center text-xs text-foreground-muted">
        <span className="size-[7px] flex-none rounded-full bg-[var(--warn)]" aria-hidden />
        <span>{talk.text}</span>
        {talk.action && <Button size="sm" variant={talk.kind === 'trouble' ? 'secondary' : 'ghost'} onClick={talk.action.run}>{talk.action.label}</Button>}
      </div>
    </div>
  )
}
