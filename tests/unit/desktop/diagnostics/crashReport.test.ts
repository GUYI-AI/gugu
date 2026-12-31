// @vitest-environment jsdom
// A crash report carries everything that locates the crash; keys and tokens are the only things taken out.
import { describe, expect, it, vi } from 'vitest'
import { buildCrashReport } from '../../../../apps/desktop/src/lib/diagnostics/crashReport'
import { installErrorRingBuffer } from '../../../../apps/desktop/src/lib/diagnostics/errorRingBuffer'
import { noteScreen } from '../../../../apps/desktop/src/lib/diagnostics/screenTrail'

vi.mock('../../../../apps/desktop/src/lib/appVersion', () => ({ appVersion: { fetch: async () => '9.9.9' } }))

const SECRET = 'Zq9x1Lm4Tr7vZq9x1Lm4'
const componentStack = `\n    at BrokenRow (gugu-app://app/assets/index-abc123.js:1:200)\n    at div\n${'    at Layer (gugu-app://app/assets/index-abc123.js:1:300)\n'.repeat(60)}    at AgentCardMentionScope`

function crash() {
  const cause = new Error(`upstream refused Bearer ${SECRET} and sb_secret_${SECRET}`)
  const error = Object.assign(new TypeError(`Cannot read 'name' of undefined for a@example.invalid in /Users/fixture/x`, { cause }), { code: 'E_FIXTURE', accessToken: SECRET })
  return { error, componentStack, time: '2026-01-01T00:00:00.000Z', boundary: 'shell' as const, attempt: 2 }
}

describe('buildCrashReport', () => {
  it('keeps the error, the whole stacks, the screens and the earlier errors, without keys or tokens', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    installErrorRingBuffer()
    console.error('before the crash', new Error(`request failed token=${SECRET}`))
    noteScreen({ tab: 'chats', chat: 'group-1' })
    noteScreen({ tab: 'chats', chat: 'group-1' })
    const report = await buildCrashReport(crash())
    quiet.mockRestore()
    const full = report.diagnostics.crash as {
      error: { name: string; message: string[]; stack: string[]; fields: string[] }
      causes: { message: string[] }[]
      component_stack: string[]
      page: { screens: string[] }
      attempt: number
    }
    expect(full.error.name).toBe('TypeError')
    expect(full.error.message).toEqual([`Cannot read 'name' of undefined for a@example.invalid in /Users/fixture/x`])
    expect(full.error.stack.length).toBeGreaterThan(1)
    expect(full.error.fields.join('')).toContain('E_FIXTURE')
    expect(full.causes[0]!.message[0]).toContain('upstream refused')
    expect(full.component_stack).toHaveLength(63)
    expect(full.component_stack[1]!.trim()).toBe('at div')
    expect(full.page.screens).toHaveLength(1)
    expect(full.attempt).toBe(2)
    expect(JSON.stringify(report.diagnostics.recent_errors)).toContain('before the crash')
    expect(JSON.stringify(report)).not.toContain(SECRET)
    expect(report.appVersion).toBe('9.9.9')
  })

  it('files a message that locates the crash on its own, within the column limit', async () => {
    noteScreen({ tab: 'chats', chat: 'group-2' })
    const report = await buildCrashReport(crash())
    expect(report.content.length).toBeLessThanOrEqual(2000)
    for (const part of ['TypeError: Cannot read', 'Version: 9.9.9', '"chat":"group-2"', 'at BrokenRow (index-abc123.js:1:200)', 'Stack:']) {
      expect(report.content).toContain(part)
    }
    expect(report.content).not.toContain(SECRET)
  })

  it('reports a thrown value that is not an Error', async () => {
    const report = await buildCrashReport({ ...crash(), error: 'plain string thrown' })
    expect(report.content).toContain('thrown string: plain string thrown')
  })
})
