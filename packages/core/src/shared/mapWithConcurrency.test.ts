import { describe, expect, it } from 'vitest'
import { fetchInChunks } from './inChunks'
import { mapWithConcurrency, REQUEST_CONCURRENCY } from './mapWithConcurrency'

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe('mapWithConcurrency', () => {
  it('runs at most `concurrency` at once and keeps the order of the items', async () => {
    let running = 0
    let most = 0
    const out = await mapWithConcurrency([5, 1, 4, 2, 3, 0], async (n, index) => {
      running += 1
      most = Math.max(most, running)
      for (let i = 0; i < n; i += 1) await tick()
      running -= 1
      return `${index}:${n}`
    }, 3)
    expect(most).toBe(3)
    expect(out).toEqual(['0:5', '1:1', '2:4', '3:2', '4:3', '5:0'])
  })

  it('starts nothing after the first failure, and rejects with it', async () => {
    const started: number[] = []
    await expect(mapWithConcurrency([0, 1, 2, 3, 4], async (n) => {
      started.push(n)
      await tick()
      if (n === 0) throw new Error('first')
      return n
    }, 2)).rejects.toThrow('first')
    expect(started).toEqual([0, 1])
  })

  it('settles only once every item already running has finished, the first failure then', async () => {
    let slowDone = false
    let settled = false
    const call = mapWithConcurrency([0, 1], async (n) => {
      if (n === 0) throw new Error('fast failure')
      for (let i = 0; i < 5; i += 1) await tick()
      slowDone = true
      return n
    }, 2)
    void call.then(() => { settled = true }, () => { settled = true })
    for (let i = 0; i < 3; i += 1) await tick()
    expect(settled).toBe(false)
    await expect(call).rejects.toThrow('fast failure')
    expect(slowDone).toBe(true)
  })
})

it('fetchInChunks reads REQUEST_CONCURRENCY chunks at a time, one request a chunk, the rows in chunk order', async () => {
  let running = 0
  let most = 0
  const asked: number[][] = []
  const rows = await fetchInChunks(Array.from({ length: 25 }, (_, i) => i), async (chunk) => {
    asked.push(chunk)
    running += 1
    most = Math.max(most, running)
    await tick()
    running -= 1
    return chunk.map((id) => id * 10)
  }, 2)
  expect(asked).toHaveLength(13)
  expect(most).toBe(REQUEST_CONCURRENCY)
  expect(rows).toEqual(Array.from({ length: 25 }, (_, i) => i * 10))
})
