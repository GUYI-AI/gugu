import { useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { TurnAnnotation } from '@gugu/core/shared/turnAnnotations'
import { mountMessageAnnotations } from '@gugu/session-chat-ui/message-citation'

export function MessageAnnotations({ annotations, mine, chatId, onShowSource }: {
  annotations: readonly TurnAnnotation[]
  mine: boolean
  chatId: string
  onShowSource?: (messageId: string) => void
}) {
  const { t } = useTranslation('messaging')
  const root = useRef<HTMLDivElement>(null)
  const show = useRef(onShowSource)
  show.current = onShowSource
  const canShow = !!onShowSource
  const label = t('message.showQuoted')
  useLayoutEffect(() => root.current ? mountMessageAnnotations(root.current, {
    annotations, mine, label,
    ...(canShow ? { activate: source => source.kind === 'chat' && source.chatId === chatId ? () => show.current?.(source.messageId) : undefined } : {}),
  }) : undefined, [annotations, mine, chatId, label, canShow])
  return <div ref={root} />
}
