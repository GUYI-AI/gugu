import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { redactAll } from '@gugu/session-shared/logger'
import { feedbackWindow, fitBundle, linesWithin, readTail, LOG_LEAD_MS, MARGIN_MS } from '../../../../apps/desktop/electron/lib/feedback-trim'

const now = 1_800_000_000_000
const at = (ms: number) => JSON.stringify({ time: ms, msg: 'x' })

describe('feedback window', () => {
  it('cuts logs from ten minutes before the turn to shortly after its end, however late the form opens', () => {
    const window = feedbackWindow({ turn: { id: 't', startedAt: now - 3_600_000, endedAt: now - 3_500_000 } }, now)
    expect(window).toEqual({
      basis: 'turn',
      record: { from: now - 3_600_000 - MARGIN_MS, to: now - 3_500_000 + MARGIN_MS },
      logs: { from: now - 3_600_000 - LOG_LEAD_MS, to: now - 3_500_000 + MARGIN_MS },
    })
    const lines = [at(now - 3_600_000 - LOG_LEAD_MS - 1), at(now - 3_550_000), '  at stack frame', at(now - 60_000)].join('\n')
    expect(linesWithin(lines, (line) => (JSON.parse(line.startsWith('{') ? line : '{}') as { time?: number }).time, window.logs))
      .toEqual([at(now - 3_550_000), '  at stack frame'])
  })

  it('says when it had no turn times and ends at the moment the form opened', () => {
    expect(feedbackWindow({ turn: { id: 'replayed' } }, now)).toEqual({
      basis: 'opened',
      record: { from: now - MARGIN_MS, to: now + MARGIN_MS },
      logs: { from: now - LOG_LEAD_MS, to: now + MARGIN_MS },
    })
  })
})

describe('feedback bundle budget', () => {
  it('counts the gzipped size, so compressible logs are kept whole', async () => {
    const logs = Array.from({ length: 40_000 }, (_, i) => `{"time":${now + i},"msg":"session tick"}`)
    const raw = Buffer.byteLength(JSON.stringify(logs))
    const bundle = await fitBundle({ logs }, [logs], raw / 4)
    expect(logs).toHaveLength(40_000)
    expect(JSON.parse(gunzipSync(bundle).toString()).logs).toHaveLength(40_000)
  })

  it('drops the oldest log lines before touching the record or the journal', async () => {
    const noise = (n: number) => Array.from({ length: n }, () => randomBytes(96).toString('base64'))
    const logs = noise(4000)
    const newest = logs.at(-1)
    const record = noise(20)
    const journal = ['{"id":"turn-1"}']
    const bundle = await fitBundle({ logs, record, journal }, [logs, record, journal], 200_000)
    expect(bundle.byteLength).toBeLessThanOrEqual(200_000)
    expect(logs.length).toBeLessThan(4000)
    expect(logs.at(-1)).toBe(newest)
    expect(record).toHaveLength(20)
    expect(journal).toHaveLength(1)
  })

  it('ends with the context alone when even that is over the cap, rather than failing', async () => {
    const logs = ['a', 'b', 'c']
    const bundle = await fitBundle({ context: 'x'.repeat(100), logs }, [logs], 10)
    expect(logs).toEqual([])
    expect(JSON.parse(gunzipSync(bundle).toString()).context).toHaveLength(100)
  })
})

describe('feedback file tail', () => {
  it('reads back from the end only as far as the window needs, and a missing file is empty', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'feedback-tail-'))
    try {
      const path = join(dir, 'record.jsonl')
      // ~3 MB of lines one second apart; the window wants only the last minute.
      const lines = Array.from({ length: 30_000 }, (_, i) => `{"time":${now - (30_000 - i) * 1000},"pad":"${'x'.repeat(90)}"}`)
      writeFileSync(path, lines.join('\n') + '\n')
      const time = (line: string) => Number(/"time":(\d+)/.exec(line)?.[1]) || undefined
      const tail = await readTail(path, time, now - 60_000)
      expect(Buffer.byteLength(tail)).toBeLessThanOrEqual(1024 * 1024)
      expect(linesWithin(tail, time, { from: now - 60_000, to: now })).toEqual(lines.slice(-60))
      expect(await readTail(join(dir, 'absent.jsonl'), time, 0)).toBe('')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('feedback redaction', () => {
  it('hides what the task log hides, and cookies', () => {
    const line = 'cookie: sid=abc123; theme=dark mail bob@example.com from 10.1.2.3 in /Users/bob/x xoxb-123456789012-abcdefghijkl'
    const out = redactAll(line)
    for (const leak of ['abc123', 'theme=dark', 'bob@example.com', '10.1.2.3', '/Users/bob', 'xoxb-']) expect(out).not.toContain(leak)
    expect(redactAll('{"Cookie":"sid=abc; a=b"}')).toBe('{"Cookie":"[REDACTED]"}')
    // A home path ends at the closing quote: the next JSON field survives.
    expect(redactAll('{"cwd":"/home/bob","ok":1}')).toBe('{"cwd":"/home/[REDACTED_USER]","ok":1}')
    expect(redactAll('{"cwd":"/Users/bob","ok":1}')).toBe('{"cwd":"/Users/[REDACTED_USER]","ok":1}')
  })
})
