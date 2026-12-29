// @@@kept-server: which kept accounts are on another server than the one in use. Only a host that keeps sign-ins apart
// by server says where a row is.
import { afterEach, expect, it, vi } from 'vitest'
import { onAnotherServer } from '../../../../apps/desktop/src/lib/account/pageSignInServer'

const current = vi.hoisted(() => ({ url: null as string | null }))
vi.mock('@gugu/core/cloud/ownServer', () => ({ ownServer: () => current.url ? { url: current.url, anonKey: 'anon' } : null }))
const host = (value: object | undefined) => { (globalThis as { guguOwnServerHost?: object }).guguOwnServerHost = value }
afterEach(() => { host(undefined); current.url = null })
const HERE = 'https://gugu.example.test', THERE = 'https://other.example.test'

it('tells the rows of other servers apart where the host keeps each server\'s sign-ins', () => {
  host({ keepsSignIns: true })
  expect([{}, { server: HERE }].map(onAnotherServer)).toEqual([false, true])
  current.url = HERE
  expect([{}, { server: HERE }, { server: THERE }].map(onAnotherServer)).toEqual([true, false, true])
})

it('counts every row as here where the host does not say where rows are', () => {
  current.url = HERE
  for (const value of [undefined, {}]) {
    host(value)
    expect([{}, { server: THERE }].map(onAnotherServer)).toEqual([false, false])
  }
})
