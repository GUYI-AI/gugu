import { randomBytes } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { redactAll } from '@gugu/session-shared/logger'
import { feedbackWindow, fitBundle, linesWithin, LOG_LEAD_MS, MARGIN_MS } from '../../../../apps/desktop/electron/lib/feedback-trim'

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
    const bundle = await fitBundle({ logs }, [[logs]], raw / 4)
    expect(logs).toHaveLength(40_000)
    expect(JSON.parse(gunzipSync(bundle).toString()).logs).toHaveLength(40_000)
  })

  it('drops the oldest log lines before touching the record or the journal', async () => {
    const noise = (n: number) => Array.from({ length: n }, () => randomBytes(96).toString('base64'))
    const logs = noise(4000)
    const newest = logs.at(-1)
    const record = noise(20)
    const journal = ['{"id":"turn-1"}']
    const bundle = await fitBundle({ logs, record, journal }, [[logs], [record], [journal]], 200_000)
    expect(bundle.byteLength).toBeLessThanOrEqual(200_000)
    expect(logs.length).toBeLessThan(4000)
    expect(logs.at(-1)).toBe(newest)
    expect(record).toHaveLength(20)
    expect(journal).toHaveLength(1)
  })
})

describe('feedback redaction', () => {
  it('hides what the task log hides, and cookies', () => {
    const line = 'cookie: sid=abc123; theme=dark mail bob@example.com from 10.1.2.3 in /Users/bob/x xoxb-123456789012-abcdefghijkl'
    const out = redactAll(line)
    for (const leak of ['abc123', 'theme=dark', 'bob@example.com', '10.1.2.3', '/Users/bob', 'xoxb-']) expect(out).not.toContain(leak)
    expect(redactAll('{"Cookie":"sid=abc; a=b"}')).toBe('{"Cookie":"[REDACTED]"}')
  })
})
