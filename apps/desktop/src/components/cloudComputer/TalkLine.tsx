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

/** 会话还没读到那台上去(它停着)时,正文位置的那一段:是什么事、能办什么。 */
export function CloudComputerHelp({ talk }: { talk: CloudComputerTalk }) {
  return (
    <div role="note" data-testid="cloud-computer-help" className="m-6 flex max-w-md flex-col items-start gap-3 text-sm text-foreground-muted">
      <p>{talk.text}</p>
      {talk.action && <Button size="sm" variant="secondary" onClick={talk.action.run}>{talk.action.label}</Button>}
    </div>
  )
}
