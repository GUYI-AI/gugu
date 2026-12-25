import type { ReactNode } from 'react'
import { FileMark } from '@gugu/session-ui/file-mark'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import './preview-notice.css'

/** What stands where a file's content would be: its mark, a sentence, the next step. The mark keeps one height in every state. */
export function PreviewNotice({ name, mime, alert, busy, progress, label, action, children, testId }: {
  name: string; mime?: string; alert?: boolean; busy?: boolean; progress?: number; label?: string; action?: ReactNode; children: ReactNode; testId?: string
}) {
  return <div className="gg-preview-notice" data-testid={testId}>
    <FileMark name={name} mime={mime} size={40} />
    <div className="gg-preview-notice-text" role={alert ? 'alert' : undefined}>{busy ? <LoadingIndicator size="inline" /> : null}{children}</div>
    {progress !== undefined ? <progress className="gg-progress" aria-label={label} value={progress} max={1} /> : null}
    {action ? <div className="gg-preview-notice-actions">{action}</div> : null}
  </div>
}
