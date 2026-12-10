import { expect, it } from 'vitest'
import { RealtimeReports } from './realtime-reports'

const task = { id: 'one', task: '检查门锁', output: '验收码白色鲸鱼' }

it('retries an interrupted report and retains its result for follow-up after playback', () => {
  const reports = new RealtimeReports()
  reports.enqueue(task)
  expect(reports.begin()).toBe(true)
  expect(reports.read()).toEqual(task)
  reports.audio()
  reports.end()
  reports.interrupt()
  expect(reports.drained()).toBe(false)
  expect(reports.needsReport).toBe(true)
  expect(reports.begin()).toBe(true)
  expect(reports.read()).toEqual(task)
  expect(reports.drained()).toBe(false)
  reports.audio()
  reports.end()
  expect(reports.drained()).toBe(true)
  expect(reports.needsReport).toBe(false)
  expect(reports.read()).toEqual(task)
})
