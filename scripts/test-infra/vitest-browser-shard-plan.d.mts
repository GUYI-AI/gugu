export function browserShardPlan(argv: string[], cores: number): {
  args: string[]
  total: number
  shards: Array<{ index: number; total: number }>
}
export const BROWSER_PORT_RANGE: [number, number]
export function reserveBrowserPorts(count: number, range?: [number, number], start?: number): Promise<number[]>
