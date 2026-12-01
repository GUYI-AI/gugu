import { closeSync, fstatSync, mkdirSync, openSync, renameSync, statSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { writeLogSync } from '@gugu/session-shared/logger/node'

/** Rotate at 5 MiB and retain five backups for both log formats. */
export const MAX_BYTES = 5 * 1024 * 1024
export const LOG_FILE_RETENTION = 5

const MAX_BUFFER_BYTES = 256 * 1024

/** Both log formats use sync append and rotate before a line crosses the limit. */
export class LogFileSink {
  private file: { fd: number; path: string; device: number; inode: number; bytes: number } | null = null
  private maxBytes = MAX_BYTES
  private buffered: string[] = []
  private bufferedBytes = 0
  private dropped = 0
  private echoToStdout = false
  private forwarded = false

  constructor(
    private readonly sharedPath = false,
    private readonly echo: (line: string) => void = () => {},
    private readonly forward?: (path: string, maxBytes: number, line: string) => boolean,
  ) {}

  get path(): string | null {
    return this.file?.path ?? null
  }

  write(line: string): void {
    if (!line) return
    if (this.file) {
      try {
        if (this.forward?.(this.file.path, this.maxBytes, line)) {
          this.forwarded = true
          return
        }
        if (this.forwarded) {
          // The reader may have rotated the file while we were forwarding.
          const previous = this.file
          this.file = this.open(previous.path)
          this.close(previous.fd)
          this.forwarded = false
        }
        this.append(line)
      } catch {
        if (this.echoToStdout) this.echo(line)
      }
      return
    }
    if (this.echoToStdout) {
      this.echo(line)
      return
    }
    // The root log directory becomes available only after Electron sets userData.
    if (this.bufferedBytes + line.length <= MAX_BUFFER_BYTES) {
      this.buffered.push(line)
      this.bufferedBytes += line.length
      return
    }
    this.dropped += 1
    if (this.dropped === 1) {
      writeLogSync(2, `[logger] 日志缓冲已满(${MAX_BUFFER_BYTES} 字节)且还没拿到落盘目录 —— 后续行将被丢弃。`
        + '请给 initLogging({dir}) 或设 GUGU_LOG_DIR。\n')
    }
  }

  private open(path: string) {
    const fd = openSync(path, 'a')
    try {
      const stat = fstatSync(fd)
      return { fd, path, device: stat.dev, inode: stat.ino, bytes: stat.size }
    } catch (error) {
      this.close(fd)
      throw error
    }
  }

  private close(fd: number): void {
    try {
      closeSync(fd)
    } catch {
      // Logging never throws on file I/O.
    }
  }

  private append(line: string): void {
    const previous = this.file
    if (!previous) return
    let file = previous
    if (this.sharedPath) {
      // Desktop and the windowless host can use the same task log. If the
      // other process rotated it, reopen the active path before appending.
      const current = statSync(file.path, { throwIfNoEntry: false })
      if (current && current.dev === file.device && current.ino === file.inode) {
        file.bytes = current.size
      } else {
        file = this.open(file.path)
        this.file = file
        this.close(previous.fd)
      }
    }

    const bytes = Buffer.from(line)
    if (file.bytes && file.bytes + bytes.length > this.maxBytes) {
      this.file = null
      this.close(file.fd)
      try {
        this.rotate(file.path)
      } catch {
        // Another process may have rotated the task file first.
      }
      try {
        file = this.open(file.path)
        this.file = file
      } catch (error) {
        this.giveUp(!this.sharedPath)
        throw error
      }
      if (file.bytes && file.bytes + bytes.length > this.maxBytes) return
    }
    for (let offset = 0; offset < bytes.length;) {
      const written = writeSync(file.fd, bytes, offset, bytes.length - offset)
      if (written === 0) break
      offset += written
      file.bytes += written
    }
  }

  private rotate(path: string): void {
    for (let i = LOG_FILE_RETENTION - 1; i >= 1; i -= 1) {
      try {
        renameSync(`${path}.${i}`, `${path}.${i + 1}`)
      } catch {
        // Missing backups are normal.
      }
    }
    renameSync(path, `${path}.1`)
  }

  /** Open the new file before emitting an outgoing pointer or releasing the old descriptor. */
  useFile(path: string, maxBytes = MAX_BYTES, note?: (direction: 'to' | 'from', path: string) => void): void {
    const previous = this.file
    if (previous?.path === path) return
    mkdirSync(dirname(path), { recursive: true })
    const next = this.open(path)
    if (previous) {
      note?.('to', path)
      // Writing the note can rotate the previous file.
      if (this.file) this.close(this.file.fd)
    }
    this.file = next
    this.forwarded = false
    this.maxBytes = maxBytes
    this.echoToStdout = false
    const pending = this.buffered
    const dropped = this.dropped
    this.reset()
    for (const line of pending) this.write(line)
    if (dropped) {
      this.write(`${JSON.stringify({
        level: 40, time: Date.now(), scope: 'logger',
        msg: `日志目录到位前缓冲已满,丢了 ${dropped} 行(上限 ${MAX_BUFFER_BYTES} 字节)`,
      })}\n`)
    }
    if (previous) note?.('from', previous.path)
  }

  giveUp(echo: boolean): void {
    this.echoToStdout = echo
    if (echo) for (const line of this.buffered) this.echo(line)
    this.reset()
  }

  private reset(): void {
    this.buffered = []
    this.bufferedBytes = 0
    this.dropped = 0
  }
}
