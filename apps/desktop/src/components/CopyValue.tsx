import { platform } from '@/platform'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Copy } from '@/lib/icons'
import { useMobileShell } from '@/hooks/useMobileShell'
import { COPY_CONFIRMATION_MS } from '@gugu/session-shared/copy-confirmation'
import { useCopyConfirmation } from '@/hooks/useCopyConfirmation'
import { rendererLogger } from '@/lib/log'
import { safeFailureLine } from '@/session/renderer/features/sessions/gugu-reason'
import { useToast } from './toastContext'

interface CopyValueProps {
  value: string
  short?: boolean
  /**
   * 链接类值用它:单行、末尾省略,像 Drive/飞书的分享输入框那样先露出协议+域名。
   * ❌ 别对 URL 用 short(首 8 尾 6 的中间省略)—— 会得到 `https://...140%7D` 这种既不像链接、
   * 也认不出是谁的字符串(实机截图照出来的)。ID 才适合中间省略:头尾就是人肉比对的锚点。
   */
  ellipsis?: boolean
  message: string
  /**
   * 反馈落在哪:默认 'toast'(全局右下角)。浮层/弹层里的复制要用 'inline' —— 确认应该长在**被点的
   * 那个东西**上,而不是飞到屏幕角上跟别的浮层抢位置(实机:toast 盖住了它旁边的按钮)。
   */
  feedback?: 'toast' | 'inline'
  /** 点值本身也复制(资料卡的咕咕号行);有选中的字时不抢,照常能选。 */
  pressValue?: boolean
  /** 只要图标、不带底框:资料卡咕咕号那行,和旁边的分享一个样。 */
  bare?: boolean
}

// 触控下限 44px:两种样子的框大小不同,伪元素伸出去的量跟着不同。
const BUTTON_LOOK = {
  boxed: {
    size: 12,
    className: 'before:-inset-[11px]',
    style: {
      width: 22,
      height: 22,
      border: '1px solid var(--border-color)',
      borderRadius: 'var(--radius-document)',
      background: 'var(--input-bg)',
      color: 'var(--text-secondary)'
    }
  },
  bare: {
    size: 14,
    className: 'gg-pop-copy before:-inset-[15px] text-[var(--faint-fg)] hover:text-[var(--fg)]',
    style: { border: 0, padding: 0, background: 'none' }
  }
}

/** 露出来的那段文字。给了 onPress 就点它也复制;有选中的字时不抢,照常能选。 */
function ValueText({ value, short, ellipsis, onPress }: { value: string; short: string; ellipsis: boolean; onPress?: () => Promise<void> }) {
  return (
    <span
      title={ellipsis ? value : undefined}
      className={onPress ? 'cursor-pointer' : undefined}
      onClick={onPress ? () => { if (!window.getSelection()?.toString()) void onPress() } : undefined}
      style={
        ellipsis
          ? {
              flex: 1,
              minWidth: 0,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis'
            }
          : { overflowWrap: 'anywhere' }
      }
    >
      {short}
    </span>
  )
}

export function CopyValue({
  value,
  short = false,
  ellipsis = false,
  message,
  feedback = 'toast',
  pressValue,
  bare
}: CopyValueProps) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const mobile = useMobileShell()
  const { copied: buttonCopied, confirm } = useCopyConfirmation(value)
  const [copied, setCopied] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const flash = useCallback((state: string) => {
    setCopied(state)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(null), COPY_CONFIRMATION_MS)
  }, [])
  const look = BUTTON_LOOK[bare ? 'bare' : 'boxed']
  const visible = short && value.length > 14 ? `${value.slice(0, 8)}...${value.slice(-6)}` : value

  const handleCopy = useCallback(async () => {
    try {
      await platform.writeClipboardText(value)
      if (mobile) { setCopied(null); confirm() }
      else if (feedback === 'inline') flash(message)
      else toast(message, 'success')
    } catch (error) {
      const reason = String((error as Error)?.message ?? error)
      rendererLogger('clipboard').error({ error: reason }, 'clipboard copy failed')
      if (feedback === 'inline') flash(safeFailureLine(reason))
      else toast(t('actions.copyFailed'), 'error', safeFailureLine(reason))
    }
  }, [value, message, toast, feedback, flash, t, mobile, confirm])

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        minWidth: 0,
        // 省略模式下外层也必须可收缩:只给内层 flex:1 没用 —— 外层 inline-flex 仍按内容撑开,
        // 于是长链接把复制按钮顶出容器、被 overflow:hidden 裁掉(实机截图照出来的)。
        ...(ellipsis ? { flex: 1, maxWidth: '100%' } : null)
      }}
    >
      <ValueText value={value} short={visible} ellipsis={ellipsis} onPress={pressValue ? handleCopy : undefined} />
      <button
        type="button"
        // 触控下限 44px 给的是**点按区**,不是这个框:原先窄屏把可见的方框本身放大成 44px,
        // 于是「咕咕号 108852」旁边立着一块比文字还高的空盒子,把整行撑歪(手机端走查实拍)。
        // 现在框保持原大小,伪元素向四周伸出去补足点按区(BUTTON_LOOK)。
        className={`gg-pressable relative before:absolute before:content-[''] ${look.className}`}
        title={t('actions.copy')}
        aria-label={mobile && buttonCopied ? message : t('actions.copy')}
        data-copied={mobile && buttonCopied || undefined}
        onClick={handleCopy}
        style={{
          ...look.style,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          flexShrink: 0
        }}
      >
        {mobile && buttonCopied ? <Check size={look.size} /> : <Copy size={look.size} />}
      </button>
      {mobile && buttonCopied && <output aria-live="polite" className="sr-only">{message}</output>}
      {feedback === 'inline' && copied && (!mobile || copied !== message) ? (
        <span
          aria-live="polite"
          style={{
            fontSize: 'var(--font-body)',
            whiteSpace: 'nowrap',
            color: copied === message ? 'var(--ok)' : 'var(--danger)'
          }}
        >
          {copied}
        </span>
      ) : null}
    </span>
  )
}
