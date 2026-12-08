import { useState, type ReactNode } from 'react'
import type { HighlightResult } from '@gugu/session-chat-ui/highlight'
import { highlightCode } from './codeHighlight'
import { PlatformCopyButton } from './PlatformCopyButton'

/** Where a block's body ends: past this a long block scrolls inside itself (both ways). */

/** Lines of `code` as tokens: highlighted once tokenized, plain until then (a block seen before is coloured at once). */
function useHighlightedLines(code: string, language: string): { content: string; style?: Record<string, string> }[][] {
  const [result, setResult] = useState<{ key: string; value: HighlightResult } | null>(null)
  const key = `${language}\u0000${code}`
  const cached = highlightCode(code, language, (value) => setResult({ key, value }))
  const value = cached ?? (result?.key === key ? result.value : null)
  if (value) return value.lines.map((line) => line.map((token) => ({ content: token.content, style: token.htmlStyle })))
  return code.split('\n').map((line) => [{ content: line }])
}

/**
 * A fenced code block: its language above, its actions in the header row (never over a line of code: a bubble is as wide
 * as its longest line), its body scrolling inside itself past 400px and blocks scrolled away left unpainted (markdown.css). `sourceMarks`: a file preview's lines of the body (`data-file-source-*`), on its `code`.
 */
export function CodeBlock({ code: raw, language, incomplete = false, sourceMarks, actions }: {
  code: string
  language: string
  incomplete?: boolean
  sourceMarks?: Record<string, unknown>
  /** Default: the copy button. */
  actions?: ReactNode
}) {
  const code = raw.replace(/\n+$/, '')
  const lines = useHighlightedLines(code, language)
  return (
    <div data-md="code-block" data-language={language} data-incomplete={incomplete || undefined} dir="ltr">
      <div data-md="code-block-header" data-language={language}><span>{language}</span></div>
      <div data-md="code-block-actions">{actions ?? <PlatformCopyButton key={code} text={code} kind="code" />}</div>
      <div data-md="code-block-body" data-language={language}>
        <pre>
          <code {...sourceMarks}>
            {lines.map((tokens, index) => (
              <span key={index}>
                {tokens.length === 1 && !tokens[0]!.content ? '\n' : tokens.map((token, at) => <span key={at} style={token.style}>{token.content}</span>)}
              </span>
            ))}
          </code>
        </pre>
      </div>
    </div>
  )
}
