import { describe, expect, it } from 'vitest'
import { hostEmitsInserts } from './hostEmitsInserts'

describe('hostEmitsInserts', () => {
  it('reads an ACP session on another computer by the version its host said', () => {
    expect(hostEmitsInserts('acp', { appVersion: '0.3.26' })).toBe(false)
    expect(hostEmitsInserts('acp', { appVersion: '0.3.27-beta.50154109156.1' })).toBe(true)
    expect(hostEmitsInserts('acp', { appVersion: '0.3.27' })).toBe(true)
    expect(hostEmitsInserts('acp', { appVersion: '0.4.0' })).toBe(true)
  })

  it('counts a host whose version is not known as not drawing them', () => {
    expect(hostEmitsInserts('acp', { appVersion: null })).toBe(false)
    expect(hostEmitsInserts('acp', { appVersion: 'dev' })).toBe(false)
  })

  it('this computer draws them for ACP only; pty and an unknown runtime never', () => {
    expect(hostEmitsInserts('acp', { local: true })).toBe(true)
    expect(hostEmitsInserts('pty', { local: true })).toBe(false)
    expect(hostEmitsInserts('pty', { appVersion: '0.3.27' })).toBe(false)
    expect(hostEmitsInserts('unknown', { local: true })).toBe(false)
    expect(hostEmitsInserts(null, { local: true })).toBe(false)
  })
})
