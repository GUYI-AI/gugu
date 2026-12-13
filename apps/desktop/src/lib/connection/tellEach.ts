import { rendererLogger } from '../log'

/**
 * Tells everyone who was listening when this began. One that throws is said so loudly, and costs nobody else their word:
 * what the connection does next never hangs on a listener.
 */
export function tellEach<T>(listeners: Iterable<T>, say: (listener: T) => void): void {
  for (const listener of [...listeners]) {
    try { say(listener) } catch (error) { rendererLogger('connection').error({ error }, 'a listener of the connection failed') }
  }
}
