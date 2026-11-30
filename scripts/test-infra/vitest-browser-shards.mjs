#!/usr/bin/env node
// @@@browser-shards — 浏览器 project 的全量运行拆成 N 个 `vitest run --shard=i/N` 进程并发跑。
//
// 为什么是多进程,不是 project 里的 fileParallelism(那条保持关着,见 vitest.config.ts):
// - 一个 vitest 进程里所有页面的模块请求、Playwright 路由拦截(vi.mock 走 context.route,拦下页面的每个请求)
//   都在**同一个 node 主线程**上转。实测 128 核机器上开 16 个页面,主线程 ~140% CPU、整机 77% 空闲,
//   全量只从 493s 降到 181–279s;累计 import 从 373s 涨到 2035–3369s。
// - 同一进程的所有页面共用一条 Playwright 连接,它每类对象最多留 1e4 个,超出就回收最老的 10%。
//   vitest 的 mock 路由在 `await module.resolve()` 之后才 `route.fulfill`;页面一多,等着的路由先被回收,
//   整轮以 `route.fulfill: The object has been collected to prevent unbounded heap growth` 中止(16 个页面就会)。
// 每个分片进程有自己的主线程、自己的 Playwright 连接,里面仍是一个页面、文件串行 —— 与不分片时的语义相同。
//
// 片数:可用核数(槽位机按 GUGU_CI_SLOT_COUNT 平分),最多 MAX_SHARDS。
// 只给全量用:除 `--project <名>` 之外还带了别的位置参数(文件过滤)就不分片,原样跑一个进程。
//
// @@@shard-ports (GUYI-AI/gugu-dev#1834) — 每一片的每个浏览器 project 都起一个 vite 服务。从前它们都从 vitest 的
// 默认端口 63315 往上「占了就换下一个」,同一端口号在 `::1` 与 `127.0.0.1` 上可以各被一个进程占着,页面按
// "localhost" 连过去就可能落到别的分片(或别的车道留下的孤儿)的服务上:`Failed to fetch dynamically imported
// module` / `Cannot connect to the iframe`,连接一断 vitest 就再也不退出,整片挂到闸的上限。
// 现在由这里一次性向系统要好每片每个 project 的空闲端口(先全部占住再一起放开,片与片之间不会重号),经
// GUGU_BROWSER_API_PORTS 交给分片;vitest.config.ts 用它固定 `browser.api.port` 并开 strictPort ——
// 端口被抢走就在启动时响亮失败,❌ 不再悄悄换一个。
import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { browserShardPlan } from './vitest-browser-shard-plan.mjs'

const slots = Number(process.env.GUGU_CI_SLOT_COUNT)
const cores = Math.floor(availableParallelism() / (process.env.GUGU_CI_SLOT_ID && slots >= 1 ? slots : 1))
// CI uses disjoint groups with the same explicit process count (currently 3 x 4).
// Fixing the denominator is required even if hosted runners report different CPU counts.
const { args, total, shards } = browserShardPlan(process.argv.slice(2), cores)

const projects = args.flatMap((arg, i) => args[i - 1] === '--project' ? [arg] : arg.startsWith('--project=') ? [arg.slice(10)] : [])

/** One free loopback port per shard and project, all held until every one is known, so no two of them coincide. */
async function reservePorts(count) {
  const servers = []
  try {
    for (let i = 0; i < count; i += 1) {
      const server = createServer()
      servers.push(server)
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    }
    return servers.map(server => server.address().port)
  } finally {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))))
  }
}
const ports = await reservePorts(shards.length * projects.length)
const portsOf = shardIndex => JSON.stringify(Object.fromEntries(
  projects.map((project, p) => [project, ports[shardIndex * projects.length + p]]),
))

const children = []
const run = ({ index, total: globalTotal }, shardIndex) => new Promise(resolve => {
  const shardArgs = globalTotal > 1 ? [`--shard=${index}/${globalTotal}`] : []
  const child = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...args, ...shardArgs], {
    stdio: total > 1 ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    env: { ...process.env, GUGU_BROWSER_API_PORTS: portsOf(shardIndex) },
  })
  children.push(child)
  if (total > 1) {
    const tag = `[${index}/${globalTotal}] `
    createInterface({ input: child.stdout }).on('line', line => process.stdout.write(tag + line + '\n'))
    createInterface({ input: child.stderr }).on('line', line => process.stderr.write(tag + line + '\n'))
  }
  child.on('exit', (code, signal) => resolve({ index, total: globalTotal, code: code ?? 1, signal }))
})

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => children.forEach(child => child.kill(signal)))

const results = await Promise.all(shards.map((shard, i) => run(shard, i)))
const failed = results.filter(r => r.code !== 0)
if (total > 1) {
  console.log(`\nbrowser shards: ${total - failed.length}/${total} passed` +
    (failed.length ? ` — failed: ${failed.map(r => `${r.index}/${r.total}${r.signal ? ` (${r.signal})` : ''}`).join(', ')}` : ''))
}
process.exit(failed.length ? 1 : 0)
