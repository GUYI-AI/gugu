import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { clearStoredServerSession, readStoredServerSession } from '../../../../apps/desktop/electron/server/server-auth'
import { AccountInstanceLock } from '../../../../apps/desktop/electron/server/server-account-instance-lock'
import { revokeServerLogin, revokeStoredServerLogin } from '../../../../apps/desktop/electron/server/server-revoke-login'
import { stopRegisteredSystemdService } from '../../../../apps/desktop/electron/server/server-service'

vi.mock('../../../../apps/desktop/electron/server/server-auth', () => ({
  clearStoredServerSession: vi.fn(),
  readStoredServerSession: vi.fn(),
}))

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => userData.dir } }))

vi.mock('../../../../apps/desktop/electron/server/server-service', () => ({
  stopRegisteredSystemdService: vi.fn(),
}))

const owner = 'owner'
const session = '11111111-1111-4111-8111-111111111111'
const access = (exp: number, sessionId = session) =>
  ['header', Buffer.from(JSON.stringify({ sub: owner, session_id: sessionId, exp })).toString('base64url'), 'signature'].join('.')
const original = { accessToken: access(1), refreshToken: 'old refresh' }
const rotated = { accessToken: access(2), refreshToken: 'new refresh' }

function store(current: typeof original | null = original, receipt = owner + '\n') {
  const deps = {
    receipt,
    read: vi.fn(() => current),
    markRevoked: vi.fn((text: string) => { deps.receipt = text }),
    clear: vi.fn(() => { current = null }),
  }
  return deps
}

describe('revoking an installed server login', () => {
  it('reports the exact session of an expired credential and waits for the desktop receipt', async () => {
    const deps = store()
    await expect(revokeServerLogin(owner, deps)).resolves.toBe(session)
    expect(deps.read()).toEqual(original)
    expect(deps.clear).not.toHaveBeenCalled()
    await revokeServerLogin(owner, deps, session)
    expect(deps.markRevoked).toHaveBeenCalledWith(`${owner}\n${session}\n`)
    expect(deps.read()).toBeNull()
  })

  it('a rotated credential has the same binding and is retained until revocation is confirmed', async () => {
    const deps = store(rotated)
    await expect(revokeServerLogin(owner, deps)).resolves.toBe(session)
    expect(deps.read()).toEqual(rotated)
    expect(deps.markRevoked).not.toHaveBeenCalled()
    expect(deps.clear).not.toHaveBeenCalled()
  })

  it('can resume after local clearing and refuses a receipt for an earlier login', async () => {
    const receipt = `${owner}\n${session}\n`
    const cleared = store(null, receipt)
    await expect(revokeServerLogin(owner, cleared, session)).resolves.toBe(session)
    expect(cleared.markRevoked).not.toHaveBeenCalled()
    const current = store({ ...original, accessToken: access(3, '22222222-2222-4222-8222-222222222222') }, receipt)
    await expect(revokeServerLogin(owner, current, session)).rejects.toThrow('account changed')
    expect(current.clear).not.toHaveBeenCalled()
  })

  it('does not clear credentials without a bound session', async () => {
    const deps = store({ ...original, accessToken: access(1, '') })
    await expect(revokeServerLogin(owner, deps)).rejects.toThrow('does not identify')
    expect(deps.clear).not.toHaveBeenCalled()
  })

  it('stops the systemd restart before reading the archive and can retry after a fresh archive', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gugu-uninstall-receipt-'))
    try {
      const receipt = path.join(home, 'uninstall-archive-ready')
      fs.writeFileSync(receipt, `${owner}\n`)
      const restart = vi.fn()
      vi.mocked(stopRegisteredSystemdService).mockImplementationOnce(() => {
        // A process force-stopped earlier restarted under systemd and invalidated the prior archive.
        fs.rmSync(receipt)
        return restart
      })
      await expect(revokeStoredServerLogin(owner, receipt)).rejects.toThrow(/ENOENT/)
      expect(restart).toHaveBeenCalledOnce()
      expect(readStoredServerSession).not.toHaveBeenCalled()

      fs.writeFileSync(receipt, `${owner}\n`)
      vi.mocked(readStoredServerSession).mockImplementationOnce(() => {
        expect(stopRegisteredSystemdService).toHaveBeenCalledTimes(2)
        return original
      })
      await expect(revokeStoredServerLogin(owner, receipt)).resolves.toBe(session)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  // Review (round 7): the login is removed only while it is still the one confirmed, judged holding the account's lock:
  // a login written since is another session and stays, and a server still holding the lock refuses the removal.
  it('removes the confirmed login only, under the account lock', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gugu-uninstall-lock-'))
    userData.dir = path.join(home, 'data')
    fs.mkdirSync(userData.dir)
    vi.stubEnv('GUGU_SERVER_HOME', home)
    const running = new AccountInstanceLock()
    try {
      const receipt = path.join(home, 'uninstall-archive-ready')
      fs.writeFileSync(receipt, `${owner}\n${session}\n`)
      const later = { accessToken: access(3, '22222222-2222-4222-8222-222222222222'), refreshToken: 'later' }
      vi.mocked(readStoredServerSession).mockReturnValueOnce(original).mockReturnValueOnce(later)
      await revokeStoredServerLogin(owner, receipt, session)
      expect(clearStoredServerSession).not.toHaveBeenCalled()

      expect(running.acquire(userData.dir)).toBe(true)
      vi.mocked(readStoredServerSession).mockReturnValue(original)
      await expect(revokeStoredServerLogin(owner, receipt, session)).rejects.toThrow('The account is running')
      expect(clearStoredServerSession).not.toHaveBeenCalled()
      running.release()

      await revokeStoredServerLogin(owner, receipt, session)
      expect(clearStoredServerSession).toHaveBeenCalledOnce()
    } finally {
      running.release()
      vi.mocked(readStoredServerSession).mockReset()
      vi.unstubAllEnvs()
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})
