export interface RunningToken {
  id: string
  name: string
  avatarUrl: string | null
  avatarSeed: string
  /** The viewer owns this agent: +N groups its panel into Mine / Others. */
  mine?: boolean
}
