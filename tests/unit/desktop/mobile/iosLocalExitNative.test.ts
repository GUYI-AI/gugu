import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

describe.skipIf(process.platform !== 'darwin')('iOS native local exit and cold upgrade', () => {
  it('recovers legacy automatic cleanup and keeps closure/unknown custody sealed', () => {
    const output = execFileSync('sh', ['scripts/test/ios-owner-local-exit.sh'], { encoding: 'utf8', timeout: 60_000 })
    expect(output).toContain('upgrade heals existing disk state')
    expect(output).toContain('ordinary refresh cannot consume or retarget completed closure preparation')
    expect(output).toMatch(/SUMMARY \d+ checks/)
  }, 65_000)
})
