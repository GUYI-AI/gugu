/** The words come from the boundary: the root one reads them without a hook, since nothing stands above it. */
export type CrashFeedbackCopy = { send: string; sending: string; sent: string; note: string; logsNote: string; offline: string; failed: string }

export function crashFeedbackCopy(t: (key: string) => string): CrashFeedbackCopy {
  return {
    send: t('errorBoundary.shell.feedbackSend'),
    sending: t('errorBoundary.shell.feedbackSending'),
    sent: t('errorBoundary.shell.feedbackSent'),
    note: t('errorBoundary.shell.feedbackNote'),
    logsNote: t('errorBoundary.shell.feedbackLogsNote'),
    offline: t('errorBoundary.shell.feedbackOffline'),
    failed: t('errorBoundary.shell.feedbackFailed'),
  }
}
