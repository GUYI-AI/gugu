/** Header glyphs are presentation. Only a negative device-directory reading proves offline. */
export type ConnectionState = 'online' | 'connecting' | 'device_offline'

interface ConnectionFacts {
  answering?: boolean
  deviceOnline?: boolean | null
  networkOnline?: boolean
  cloudWaking?: boolean
  cloudWakeFailed?: boolean
}

export function connectionStateOf(facts: ConnectionFacts): ConnectionState {
  if (facts.answering === true) return 'online'
  if (facts.networkOnline === false || facts.cloudWaking || facts.cloudWakeFailed) return 'connecting'
  if (facts.deviceOnline === false) return 'device_offline'
  return facts.answering === false || facts.deviceOnline !== true ? 'connecting' : 'online'
}
