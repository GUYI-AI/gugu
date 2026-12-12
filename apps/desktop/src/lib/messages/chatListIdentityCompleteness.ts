import { readDisplayIdentities } from '../identityReadAdapter'

/**
 * 乐观会话行刚建出来的对端身份会短暂读不到,所以带重试;❌ 别抄第二份重试预算 (#4314)。
 * ⚠️ **会话列表不再走这条**:投影对缺失身份的对端不发布该行,下一条 `agent_changed` 一到就补上
 * (spec 的装配那一节)—— 列表的完备性由代数保证,不由重试预算保证。
 */
export async function readOptimisticChatPeer(peerUserId: string, signal: AbortSignal) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    signal.throwIfAborted()
    const identities = await readDisplayIdentities([peerUserId], signal)
    const peer = identities.find((row) => row.id === peerUserId)
    if (peer) return peer
    if (attempt < 9) await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
  return undefined
}
