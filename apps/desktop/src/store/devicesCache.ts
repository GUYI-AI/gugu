import type { Device } from '@gugu/core/shared/types/chat'
import { replica, replicaAccount } from '../lib/replica'
/**
 * 这个账号的机器(含手机)—— 读模型(lib/replica)的一项。
 *
 * 为什么跨重启留一份:机器列表是手机端进 App 看到的**第一页**,冷启动不该从空白 + 转圈开始
 * (owner 2026-09-09:「手机上有些东西不需要每次都重新去请求」)。读模型的快照按账号存、同步读回,第一帧就有。
 *
 * ⚠️ 存的是**上次已知**的状态,不是此刻的事实:在线与否会变。所以它只活到第一次重读返回为止;点进一台其实
 * 已经离线的机器,会话页有现成的离线提示接着。
 *
 * 换账号、登出:读模型只在真登出、或认出另一个人时才清(会话没恢复完、界面不活跃、断网刷不动 token 都不清 ——
 * 那三种都撞过,清一次缓存就没了、而界面看上去只是「又在读取」)。
 */

export const devicesModel = replica({
  name: 'devices',
  scope: 'account',
  // 读的那一段在 devicesRead.ts,按需载入:这个文件是很多非 React 读者的叶子模块,❌ 把聊天服务拉进它们的依赖。
  read: async (owner) => {
    // A whole read counts as reading every machine (@@@later-read-wins): a row that a later read already landed stays.
    const ask = askDeviceRead()
    return (await import('./devicesRead')).readDevices(owner, { previous: readCachedDevices, holdsList: holdsDevices, land: (rows) => landDeviceRows(ask, 'all', rows) ?? rows })
  },
  // Kept current by its push (DevicesProvider's account-revision feed, a durable cursor that also covers the time before it
  // listened): one more surface showing the machines is no reason to read them again.
  fresh: Infinity,
  toldBy: 'log',
  // The snapshot keeps each machine's card (name, kind, online, version: what the first frame lists), not what grows with
  // the machine's use: its action list (~280 B per action, a Mac registers dozens), its session digest (up to
  // DEVICE_SESSION_DIGEST_LIMIT rows). Those read as "not read yet" until the read that follows at once.
  // A card is ~0.6 KB, so 8 KB holds about a dozen machines (the account block's budget leaves no more).
  persist: { maxBytes: 8192, maxEntries: 1, kept: (rows) => rows.map(deviceCard) },
})

/** A machine as the snapshot keeps it: the row without the parts whose size follows the machine's use. */
function deviceCard({ session_digest: _digest, ...card }: Device): Device {
  if (!card.capabilities?.actions) return card
  const { actions: _actions, ...capabilities } = card.capabilities
  return { ...card, capabilities }
}

/** The last known machines of the signed-in account; empty until this device ever read them. For logic outside React. */
export function readCachedDevices(): Device[] {
  const reading = devicesModel.peek()
  return reading.state === 'value' ? [...reading.value] : []
}

/** Whether the replica holds a list now (a value, possibly stale; not unknown, not a failed first read). */
function holdsDevices(): boolean {
  return devicesModel.peek().state === 'value'
}

/** Whose machines `readCachedDevices` are: the account the replica follows (null = nobody yet). */
export function cachedDevicesAccount(): string | null {
  return replicaAccount().id
}

/** Rows kept from before for the account signed in now (as the snapshot's copy: shown at once, read again by the next reader). */
export function writeCachedDevices(rows: readonly Device[]): void {
  devicesModel.set([], [...rows])
  void devicesModel.refresh()
}

/**
 * @@@later-read-wins - 同一台机器,后发出的读赢:每次会写设备列表的读(整读、修订重读、心跳重读)在发出时取一个号,
 * 按机器记已落的最大号;回包落下时逐台判,号不比那一台已落的大就只丢这一台(❌ 整包丢:一台忙的机器会把别的台饿死)。
 * 修订里不经读取直接落的移除也取一个号记在那台上,早先发出的在途读回来不会把它加回来。
 * 假设:后发出的读看到的库状态不早于先发出的 —— 按发出顺序近似服务端的读取顺序,不是严格保证。
 */
type DeviceReadAsk = { no: number; account: string | null }
let lastAsked = 0
const landed: { account: string | null; no: Map<string, number> } = { account: null, no: new Map() }

/** Take this read's number when it is sent (before it awaits anything). */
export function askDeviceRead(): DeviceReadAsk {
  lastAsked += 1
  return { no: lastAsked, account: cachedDevicesAccount() }
}

/**
 * The list with this read's answer landed on the machines it asked about (`'all'`: every machine), in place: machine by
 * machine, only where no later read already landed. A machine asked about and not answered is gone; `removed` are gone
 * without a read. null: the account changed since the read was sent (its answer lands nowhere).
 */
export function landDeviceRows(ask: DeviceReadAsk, asked: ReadonlySet<string> | 'all', answered: readonly Device[], removed: ReadonlySet<string> = new Set()): Device[] | null {
  if (ask.account !== cachedDevicesAccount()) return null
  if (landed.account !== ask.account) { landed.account = ask.account; landed.no.clear() }
  const wins = (id: string) => (asked === 'all' || asked.has(id)) && (landed.no.get(id) ?? 0) < ask.no
  const take = (id: string) => { landed.no.set(id, ask.no) }
  const answers = new Map(answered.map((row) => [row.device_id, row]))
  const current = readCachedDevices()
  const held = new Set(current.map((row) => row.device_id))
  const rows = current.flatMap((row) => {
    const id = row.device_id
    if (!wins(id)) return [row]
    take(id)
    const answer = removed.has(id) ? undefined : answers.get(id)
    return answer ? [answer] : []
  })
  for (const id of removed) if (!held.has(id) && wins(id)) take(id)
  for (const [id, answer] of answers) if (!held.has(id) && !removed.has(id) && wins(id)) { take(id); rows.push(answer) }
  return rows
}
