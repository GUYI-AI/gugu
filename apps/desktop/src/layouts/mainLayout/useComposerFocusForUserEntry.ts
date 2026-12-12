import { useCallback, useEffect, useRef } from 'react'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { scheduleComposerFocus, type ComposerFocusReason } from '../../lib/focusComposer'

export function useComposerFocusForUserEntry(mobile: boolean) {
  const composerFocusCleanupRef = useRef<(() => void) | null>(null)
  // 门控与移动软键盘语义都在契约里（见 lib/focusComposer.ts）；这里只表达「用户从哪个入口进来的」。
  // chatId:落到这条对话那一格里的输入框(屏上可以并排几块对话,❌ 落进别的块)。
  const focusComposerForUserEntry = useCallback((reason: ComposerFocusReason, chatId?: string) => {
    composerFocusCleanupRef.current?.()
    const target = chatId
      ? () => document.querySelector<HTMLTextAreaElement>(`[data-chat-slot="${chatId}"] [data-testid="${AUTOMATION_TEST_IDS.chatComposer}"]`)
      : undefined
    composerFocusCleanupRef.current = scheduleComposerFocus(reason, { mobileShell: mobile, target })
  }, [mobile])
  useEffect(() => () => composerFocusCleanupRef.current?.(), [])
  return focusComposerForUserEntry
}
