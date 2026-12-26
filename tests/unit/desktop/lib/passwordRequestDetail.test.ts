import { expect, it, vi } from 'vitest'
import type { PasswordRequestView } from '@gugu/core/shared/passwordBetaProtocol'

vi.mock('@/session/renderer/lib/ipc', () => ({ rpc: {} }))
const { passwordRequestDetail } = await import('@/lib/passwordBetaNotifications')

const t = (key: string, values: Record<string, string>) => `${key} ${Object.values(values).join()}`
it('names a run in the notification list as its card does, with nothing in the name unseen', () => {
  expect(passwordRequestDetail({ kind: 'run', name: 'Check\u202e key', origin: 'https://api.example.com' } as PasswordRequestView, t)).toBe('passwords.bellRun Check‹U+202E› key')
  expect(passwordRequestDetail({ kind: 'save', origin: 'https://github.com' } as PasswordRequestView, t)).toBe('passwords.bellSave github.com')
})
