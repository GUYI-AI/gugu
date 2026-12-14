import { expect, it } from 'vitest'
import { installProgressLine } from './install-progress-line'

it('waits for the first reported byte without suppressing rate-only updates', () => {
  const progress = { providerId: 'codex', phase: 'downloading', elapsedMs: 1000, bytesPerSecond: 10 } as const
  const translate = (key: string) => key
  const start = { ...progress, bytesDone: 0, bytesTotal: 101, etaSeconds: 10 }
  expect(installProgressLine(start, translate)).toMatchObject({ detail: null, ratio: 0 })
  expect(installProgressLine({ ...start, bytesDone: 1 }, translate)?.detail).toContain('10 B/s')
  expect(installProgressLine(progress, translate)).toMatchObject({ detail: '10 B/s', ratio: null })
})
