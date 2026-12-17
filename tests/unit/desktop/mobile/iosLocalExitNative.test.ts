import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

describe.skipIf(process.platform !== 'darwin')('iOS native local exit and cold upgrade', () => {
  it('recovers legacy automatic cleanup and keeps closure/unknown custody sealed', () => {
    const output = execFileSync('sh', ['scripts/test/ios-owner-local-exit.sh'], { encoding: 'utf8', timeout: 60_000 })
    expect(output).toContain('upgrade heals existing disk state')
    expect(output).toContain('ordinary refresh cannot consume or retarget completed closure preparation')
    expect(output).toMatch(/SUMMARY \d+ checks/)
  })

  it('cleans the original remote scope after local commit without touching a later login', () => {
    const output = execFileSync('sh', ['scripts/test/ios-owner-local-exit-remote.sh'], { encoding: 'utf8', timeout: 60_000 })
    expect(output).toContain('online: push close then Auth revoke each run once')
    expect(output).toContain('community: capability check and Auth revoke each run once')
    expect(output).toContain('malformed: contact push only after a positive answer')
    expect(output).toContain('offline: local exit and notification withdrawal complete immediately')
    expect(output).toContain('new-login: late old cleanup cannot alter the new login')
    expect(output).toMatch(/SUMMARY \d+ native local-first remote cleanup checks/)
  })
})
