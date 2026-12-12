import { createServer } from 'node:net'

const MAX_SHARDS = 16

/** Compose disjoint CI groups with the existing per-runner browser processes. */
export function browserShardPlan(argv, cores) {
  const args = [], options = new Map()
  for (const arg of argv) {
    const match = /^(--shard-group|--shards-per-group)=(.*)$/.exec(arg)
    if (!match) { args.push(arg); continue }
    if (options.has(match[1])) throw new Error('Duplicate browser shard option: ' + match[1])
    options.set(match[1], match[2])
  }
  const filtered = args.some((arg, i) => !arg.startsWith('-') && args[i - 1] !== '--project')
  const grouped = options.size > 0
  let group = 1, groups = 1
  let total = filtered ? 1 : Math.max(1, Math.min(MAX_SHARDS, Math.floor(cores) || 1))
  if (grouped) {
    const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(options.get('--shard-group') ?? '')
    const count = options.get('--shards-per-group') ?? ''
    if (!match || !/^[1-9]\d*$/.test(count)) throw new Error('Grouped browser runs require --shard-group=i/n and --shards-per-group=k')
    group = Number(match[1]); groups = Number(match[2]); total = Number(count)
    if (group > groups || total * groups > MAX_SHARDS) throw new Error('Invalid or excessive browser shard group')
    if (filtered || args.some(arg => arg === '--shard' || arg.startsWith('--shard='))) {
      throw new Error('Browser shard groups require a full project without a separate --shard')
    }
  }
  const globalTotal = total * groups
  return {
    args, total,
    shards: Array.from({ length: total }, (_, i) => ({ index: (group - 1) * total + i + 1, total: globalTotal })),
  }
}

/**
 * Below every system ephemeral range (Linux 32768–60999, macOS 49152–65535): a port the kernel hands out for an outgoing
 * connection or a listen(0) can be one just released here, and the shard that was given it then fails to bind.
 */
export const BROWSER_PORT_RANGE = [20000, 32767]

/**
 * `count` free loopback ports from `range`, probed from a random start (concurrent runs on one host rarely meet), all
 * held until every one is known so no two coincide. Fails loudly when the range has too few.
 */
export async function reserveBrowserPorts(count, [low, high] = BROWSER_PORT_RANGE, start = low + Math.floor(Math.random() * (high - low + 1))) {
  const servers = [], ports = []
  try {
    for (let i = 0; ports.length < count && i <= high - low; i += 1) {
      const port = low + (start - low + i) % (high - low + 1)
      const server = createServer()
      if (await new Promise(resolve => { server.once('error', () => resolve(false)); server.listen(port, '127.0.0.1', () => resolve(true)) })) {
        servers.push(server)
        ports.push(port)
      }
    }
    if (ports.length < count) throw new Error(`Only ${ports.length} of ${count} free browser ports in ${low}-${high}`)
    return ports
  } finally {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))))
  }
}
