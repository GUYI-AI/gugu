import type { DeviceTopic, JoinDeviceTopic } from '@gugu/core/cloud/deviceRpcAttach'
import { listen, send } from '../connection'

/** Supabase Realtime 按 RLS 拒绝加入私有频道时的原话(realtime_channel.ex 的 :unauthorized)。 */
const FORBIDDEN_TOPIC = 'You do not have permissions to read from this Channel topic'

/**
 * 订上一条设备 topic(发问端和手机当设备共用)。连上过又断了,发出去的等重新站住再走:断着时发也没用,应答回来时
 * 这边还不在频道上,只能干等到超时(#6737)。重新站住 = onRejoined。
 *
 * 服务端拒绝这个账号读这台设备的频道 = 设备已不在账号名下(被删 / 被同机新 id 替掉):再订只会拿到同一句拒绝,当场作废。
 */
export const joinDeviceTopic: JoinDeviceTopic = (topic, handlers) => new Promise<DeviceTopic>((resolve, reject) => {
  let joined = false
  /** 断着:等它重新站住(或作废)。 */
  let standing = Promise.resolve()
  let release = (): void => {}
  let left = false
  const close = (): void => { left = true; stop(); release() }
  const stop = listen(topic, '*', (payload, event) => handlers.onMessage({ type: 'broadcast', event, payload }), (state, why) => {
    if (state === 'stood') {
      release()
      if (joined) { handlers.onRejoined(); return }
      joined = true
      resolve({
        send: async (message) => {
          await standing
          if (left) throw new Error(`Device topic ${topic} was left`)
          const { event, payload } = message as { event: string; payload: unknown }
          await send(topic, event, payload)
        },
        close,
      })
      return
    }
    const error = why ?? new Error(`Device topic ${topic} does not stand: ${state}`)
    if (!joined) { close(); reject(error); return }
    if (error.message.includes(FORBIDDEN_TOPIC)) { close(); handlers.onClosed(error); return }
    release()
    standing = new Promise((stood) => { release = stood })
  })
})
