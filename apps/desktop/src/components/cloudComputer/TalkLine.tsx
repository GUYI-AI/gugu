import type { CloudComputerTalk } from './talk'

/** 输入框上方那一句。`floating`:浮在输入框上沿,不占对话的高度。 */
export function CloudComputerTalkLine({ talk, floating }: { talk: CloudComputerTalk; floating?: boolean }) {
  return (
    <div className={`flex justify-center px-4 pb-1.5 ${floating ? 'pointer-events-none absolute inset-x-0 bottom-full' : ''}`}>
      <p role="status" data-testid="cloud-computer-talk" data-kind={talk.kind}
        className="pointer-events-auto m-0 flex items-center gap-2 rounded-full bg-[var(--chat-bg)] px-2 py-0.5 text-center text-xs text-foreground-muted">
        <span className="size-[7px] flex-none rounded-full bg-[var(--warn)]" aria-hidden />
        <span>
          {talk.text}
          {talk.action && (
            <button type="button" className="ml-1 cursor-pointer text-foreground-info underline-offset-2 hover:underline" onClick={talk.action.run}>
              {talk.action.label}
            </button>
          )}
        </span>
      </p>
    </div>
  )
}
