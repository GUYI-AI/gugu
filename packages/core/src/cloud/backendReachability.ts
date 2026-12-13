// @@@backend-recovered — 宿主进程(桌面主进程 / 咕咕 server / 云电脑,有没有窗口都一样)里「后端又能用了」只有一个读数、
// 一条边:设备运行宿主的心跳(30 s)。渲染层不用它:那里由连接的属主说(apps/desktop/src/lib/connection)。
// 它失败过、又答上了,就是后端恢复;这个进程里别处失败的写都在这一刻
// 自己重来,❌ 各自再认 window `online`(网络通而后端不通时它不会响)、❌ 各自起重试定时器。
// 认证的退避不在这里:令牌被拒是另一种失败,归会话协调器。
//
// 只认「失败 → 答上」这条边:后端一直通着时,一条因别的原因失败的写不会被反复重投(那是死循环,不是恢复)。

type Listener = () => void

const listeners = new Set<Listener>()
let answering = true
let probe: (() => void) | null = null

/** 这个进程的读数(宿主心跳)。中止(换号 / 停止)不算读数。 */
export function noteBackendAnswer(ok: boolean): void {
  const recovered = ok && !answering
  answering = ok
  if (recovered) for (const listener of [...listeners]) listener()
}

/** 「失败 → 答上」那一刻叫一次;后端一直通着不叫。 */
export function subscribeBackendRecovered(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function bindBackendProbe(pull: () => void): () => void {
  probe = pull
  return () => {
    if (probe === pull) probe = null
    answering = true
  }
}
