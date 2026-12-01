import type { MouseEvent, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { SourcePreview } from '@/components/markdown/SourcePreview'
import { imSourcePreview } from './messageQuote.css'

/**
 * 引用块那一面:左边一道竖线、第一行是谁(或卡头)、第二行是原话。只管长相,❌ 读任何数据 ——
 * 群里的引用(MessageQuote)和示例项目(#709)里 agent 引它那张卡画的是同一面。
 */
export function MessageQuoteFrame({ mine, head, text, onClick, preview }: {
  mine: boolean
  head: ReactNode
  text: string
  preview?: boolean
  /** 给了 = 点一下跳到被引用的那一条。 */
  onClick?: (event: MouseEvent) => void
}) {
  const { t } = useTranslation('messaging')
  return (
    <div role={onClick ? "button" : undefined} title={t('message.showQuoted')} onClick={onClick} style={{
      cursor: onClick ? 'pointer' : 'inherit',
      display: 'inline-block',
      overflow: 'hidden',
      borderLeft: `3px solid ${mine ? 'var(--bubble-quote-bar-mine)' : 'var(--bubble-quote-bar-other)'}`,
      paddingLeft: '7px',
      // 气泡比 180 窄时跟着气泡收(窄格里冲出气泡边)。
      maxWidth: 'min(180px, 100%)',
    }}>
      {head && <div style={{ fontSize: 'var(--font-body)', lineHeight: 'var(--lh-body)', fontWeight: 600, opacity: 0.6, marginBottom: '1px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {head}
      </div>}
      {preview ? <SourcePreview text={text} lines={2} className={imSourcePreview} /> : <div style={{ fontSize: 'var(--font-body)', lineHeight: 'var(--lh-body)', opacity: 0.55, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {text}
      </div>}
    </div>
  )
}
