import { createServer, type Server } from 'node:net'
import { afterEach, expect, it } from 'vitest'
import { BROWSER_PORT_RANGE, reserveBrowserPorts } from '../../../scripts/test-infra/vitest-browser-shard-plan.mjs'

const held: Server[] = []
afterEach(async () => { await Promise.all(held.splice(0).map(server => new Promise(resolve => server.close(resolve)))) })
const occupy = (port: number) => new Promise<void>((resolve, reject) => {
  const server = createServer(); held.push(server)
  server.once('error', reject); server.listen(port, '127.0.0.1', resolve)
})

it('reserves distinct ports below every system ephemeral range', async () => {
  const ports = await reserveBrowserPorts(16)
  expect(new Set(ports).size).toBe(16)
  const [low, high] = BROWSER_PORT_RANGE
  expect(high).toBeLessThan(32768)
  for (const port of ports) expect(port >= low && port <= high).toBe(true)
})

it('skips a port something else holds and wraps around the range', async () => {
  const [low] = BROWSER_PORT_RANGE
  await occupy(low + 1)
  expect(await reserveBrowserPorts(2, [low, low + 2], low + 1)).toEqual([low + 2, low])
})

it('fails loudly when the range has too few free ports', async () => {
  const [low] = BROWSER_PORT_RANGE
  await occupy(low)
  await expect(reserveBrowserPorts(1, [low, low])).rejects.toThrow('Only 0 of 1 free browser ports')
})
