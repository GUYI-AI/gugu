import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { isMainThread, parentPort, Worker } from 'node:worker_threads'
import { LogFileSink } from './log-file-sink'
import type { LogPipeMessage } from './log-pipe-protocol.mts'

if (isMainThread) {
  const input = createReadStream(process.argv[2], { encoding: 'utf8' })
  // If the producer exits before opening the pipe, the reader has no data to
  // retain. Once open, EOF is the producer's independent shutdown signal.
  const opening = setTimeout(() => process.exit(1), 4_000)
  input.once('open', () => clearTimeout(opening))
  const writer = new Worker(new URL(import.meta.url))
  writer.once('error', () => process.exit(1))
  // The input is independent of this acknowledgements stream. Keep draining
  // when the producer has already exited and is no longer receiving replies.
  process.stdout.on('error', () => process.stdout.destroy())
  writer.on('message', id => {
    if (!process.stdout.destroyed) process.stdout.write(String(id) + '\n')
  })
  // Always take input on a different thread from filesystem writes so a long
  // append or rotation does not fill the producer's pipe during a normal burst.
  const lines = createInterface({ input, crlfDelay: Infinity })
  lines.on('line', line => writer.postMessage(line))
  lines.on('close', () => writer.postMessage(null))
  input.on('error', () => process.exit(1))
} else if (parentPort) {
  const channel = parentPort
  const sinks = { main: new LogFileSink(), task: new LogFileSink(true) }
  channel.on('message', (frame: string | null) => {
    if (frame === null) { channel.close(); return }
    let message: LogPipeMessage
    try {
      message = JSON.parse(frame)
    } catch {
      // A producer that crashed during a handoff may have left a partial frame.
      return
    }
    if ('flush' in message) { channel.postMessage(message.flush); return }
    const sink = sinks[message.sink]
    try {
      sink.useFile(message.path, message.limit)
      sink.write(message.line)
    } catch {
      // The application must still be able to exit when a path becomes unwritable.
    }
  })
}
