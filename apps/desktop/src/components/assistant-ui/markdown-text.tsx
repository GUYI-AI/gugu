import { useMessagePartText } from '@assistant-ui/react'
import { Markdown } from '@/components/markdown/Markdown'

/** A text part of the thread, drawn by the app's one Markdown; a typed newline is a line break, as in the transcript. */
export function MarkdownText() {
  const { text } = useMessagePartText()
  return <Markdown trust="chat" hardBreaks content={text} />
}
