// @@@backend-recovered — 宿主进程(桌面主进程 / 咕咕 server / 云电脑,有没有窗口都一样)里「后端又能用了」的
// 唯一读数和唯一一条边:设备运行宿主的心跳(30 s)。它失败过、又答上了,就是后端恢复;宿主里别处失败的事
// (文件上传、断网恢复)在这一刻自己重来。渲染层不用这里:它的链路事实和重试钟在 lib/connection(连接属主 +
// 一个重试钟)。认证的退避不在这里:令牌被拒是另一种失败,归会话协调器。
//
// 只认「失败 → 答上」这条边:后端一直通着时,一件因别的原因失败的事不会被反复重来(那是死循环,不是恢复)。

type Listener = () => void

const listeners = new Set<Listener>()
let answering = true
let probe: (() => void) | null = null

/** 这个进程的读数(同步那一拉 / 宿主心跳)。中止(换号 / 停止)不算读数。 */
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

/** 节拍的主人接上「现在拉一次」;撤掉时(换号 / 宿主停)回到「后端可达」的初值。 */
export function bindBackendProbe(pull: () => void): () => void {
  probe = pull
  return () => {
    if (probe === pull) probe = null
    answering = true
  }
}
