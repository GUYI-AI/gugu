import { vi } from 'vitest'

/**
 * The document's connection for a suite that is not about it (`vi.mock('…/lib/connection', () => import(this file))`):
 * everything may be listened to, nothing stands and nothing is said.
 */
const listens = () => () => {}
export const listen = vi.fn(listens)
export const listenTo = vi.fn(listens)
export const listenAccount = vi.fn(listens)
export const onSettled = vi.fn(listens)
export const stands = vi.fn(() => false)
export const send = vi.fn(async (name: string) => { throw new Error(`Channel ${name} does not stand`) })
export const topics = { subscribe: vi.fn(listens), unsubscribe: (stop: unknown) => (stop as () => void)() }
export const followConnection = vi.fn()
