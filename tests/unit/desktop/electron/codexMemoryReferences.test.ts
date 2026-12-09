import { describe, expect, it } from 'vitest'
import { CodexReplyUpdates, codexReplyDisplay } from '@gugu/core/local/codex-memory-display'
import { readCodexRecord } from '@gugu/core/local/agent/transcriptSources/codex'
import { decodeSessionUpdate } from '../../../../packages/session-core/src/acp/transport/decode'
import { foldMessageContent } from '../../../../packages/session-core/src/acp/reducer/message-fold'
import type { TranscriptMessage } from '@gugu/session-core/acp/client'

const open = '<oai-mem-citation>', close = '</oai-mem-citation>'
const sample = open + '<citation_entries>example:1-2|note=[synthetic]\ninvalid\nother:5-5|note=[synthetic]</citation_entries>' + close
const rendered = 'Answer.'
const text = rendered + sample
const updates = (parts: string[]) => {
  const stream = new CodexReplyUpdates()
  return [...parts.map(part => stream.delta('reply', part)), stream.complete('reply', text)].filter(u => u !== null)
}

describe('Codex memory references at the provider display boundary', () => {
  it('withholds every delimiter split before emitting ACP and retains only the safe count on the folded assistant row', () => {
    for (let split = 0; split <= text.length; split++) {
      const emitted = updates([text.slice(0, split), text.slice(split)])
      let row: TranscriptMessage = { id: 'reply', kind: 'message', role: 'assistant', seq: 0, text: '' }
      for (const update of emitted) {
        const event = decodeSessionUpdate(update)
        expect(event.kind).toBe('message')
        if (event.kind === 'message') row = foldMessageContent(row, event)
        expect(rendered.startsWith(row.text)).toBe(true)
        expect(JSON.stringify(row)).not.toContain('synthetic')
      }
      expect(row.text).toBe(rendered)
      expect(row._meta).toEqual({ guguMemoryCitationCount: 2 })
    }
  })

  it('handles interleaved items, private-only incomplete replies, uncited text and aborted streams', () => {
    const s = new CodexReplyUpdates()
    expect(s.delta('a', 'First<oai-mem')?.content.text).toBe('First')
    expect(s.delta('b', 'Second')?.content.text).toBe('Second')
    expect(s.delta('a', '-citation>synthetic')).toBeNull()
    expect(s.flush()).toEqual([])
    expect(s.complete('b', 'Again')?.content.text).toBe('Again')
  })

  it('counts each valid entry once, prefers authoritative structured counts, rejects malformed and reference-free blocks', () => {
    expect(codexReplyDisplay(sample + ' / ' + sample)).toEqual({ text: ' / ', count: 4 })
    const citation = { entries: [{ path: 'example', lineStart: 1, lineEnd: 2, note: 'synthetic' }, {}] }
    expect(codexReplyDisplay(text, citation)).toEqual({ text: rendered, count: 1 })
    for (const body of [open, '<oai-mem-cit', open + sample, open + 'noise' + close, open + '<thread_ids>example</thread_ids>' + close, '<oai-mem-citation old>noise' + close]) {
      expect(codexReplyDisplay(rendered + body)).toEqual({ text: rendered, count: 0 })
    }
    expect(codexReplyDisplay('1 < 2')).toEqual({ text: '1 < 2', count: 0 })
  })

  it('keeps literal examples and prevents an historical native reply from restoring the hidden text', () => {
    const literal = ['`' + open + 'example' + close + '`', '~~~text', open + 'example' + close, '~~~', ''].join('\n')
    expect(codexReplyDisplay(literal + text)).toEqual({ text: literal + rendered, count: 2 })
    expect(codexReplyDisplay('`' + open + '` means an opening tag')).toEqual({ text: '`' + open + '` means an opening tag', count: 0 })
    // An unclosed code fence cannot expose a real provider envelope.
    const unclosed = '~~~text\n' + text
    expect(codexReplyDisplay(unclosed)).toEqual({ text: '~~~text\n' + rendered, count: 2 })
    const record = (role: string) => readCodexRecord({ type: 'response_item', payload: {
      type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }],
    } }).item
    expect(record('assistant')).toEqual({ kind: 'text', role: 'assistant', text: rendered, memoryCount: 2 })
    expect(record('user')).toEqual({ kind: 'text', role: 'user', text })
  })
})
