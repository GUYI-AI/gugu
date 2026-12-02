// Main-process logging has two output formats and one implementation for writing
// to disk. The root logger writes gugu-main.log and optionally echoes to stdout.
// The session serializer writes gugu-task.log and installs the session log context.
// Keep both destinations in-process for packaged Electron and the headless host.
import { closeSync, fstatSync, mkdirSync, openSync, renameSync, statSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Writable } from 'node:stream'
import pino, { multistream, type DestinationStream, type Logger as PinoLogger } from 'pino'
import { createVariadicAdapter, redactAll, redactSecrets } from '@gugu/session-shared/logger'
import { initProcessLogging, writeLogSync } from '@gugu/session-shared/logger/node'

/** 单文件上限,超了就轮转;保留 KEEP 份历史。日志是给人发回来看的,别让它无限长。两份文件同一套。 */
const MAX_BYTES = 5 * 1024 * 1024
export const LOG_FILE_RETENTION = 5

export interface LoggerOptions {
  /** 日志目录;缺省用 Electron 的 userData/logs(拿不到 electron 时退到 GUGU_LOG_DIR / 不落盘)。 */
  dir?: string
  level?: pino.Level
  /** 是否同时往 stdout 打人话(dev 默认开)。 */
  stdout?: boolean
  /** 单文件轮转上限,默认 5MB。单测用它把轮转做小,❌ 生产别调。 */
  maxBytes?: number
}

// ── 脱敏 ────────────────────────────────────────────────────────────────
// 字段名匹配到就整值打码;自由文本里的常见密钥形态也打码(它们常拼在 URL / 错误消息里)。
// ⚠ 这张表是**允许有漏网的**:名字没命中就落明文。加字段前先想一遍新形态(cookie / 私钥 / 签名都曾不在表内)。
const SECRET_KEY = /token|authorization|credential|cookie|api[-_]?key|service[-_]?role|anon[-_]?key|signature/i
const ALWAYS_SECRET_KEY = /password|passwd|passphrase|secret|private[-_ ]?key/i
const PIN_OR_OTP_TEXT = /pin|otp/i
const PIN_OR_OTP_KEY = /(?:^|[^a-z0-9])(?:pin|otp)(?:tokens)?(?=$|[^a-z])/i
const COUNT_KEY = /(?:tokens|Tokens|_count|Count)$/
const SECRET_TEXT: Array<[RegExp, string]> = [
  // 私钥块放在最前是**防御性**的:它是这张表里唯一跨行的规则,先跑一遍就不必去想「后面某条
  // 单行规则会不会咬进块体、让收尾的 -----END----- 配不上」。
  // ⚠ 这条排序**当前判据未验证**:把它挪到表尾,全套测试照绿 —— 因为现有规则都够不着 PEM 的
  // base64 块体(要么要点号、要么要 `sk-`/`gh*_` 前缀)。⇒ 它防的是**将来**新加的宽规则,
  // 不是一个今天就成立的漏洞。别把它读成已验证的事实。
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '«private-key»'],
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, '«jwt»'], // supabase / JWT
  [/sk-[A-Za-z0-9_-]{12,}/g, '«sk-key»'],
  // GitHub 令牌:gh[pousr]_ 是 classic/OAuth/server/refresh,github_pat_ 是 fine-grained。
  // 仓里 gh CLI 用得重,它出现在 spawn 报错与远端拒绝消息里的机会很实。
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '«gh-token»'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '«gh-token»'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '«aws-key»'],
  // URL / 连接串里内联的凭据。只抹密码那一段,scheme 与用户名留着 —— 「连哪台、以谁的身份」
  // 正是排查要看的,整条打掉等于把日志写废。postgres://user:pw@host 与 https://user:pw@host 同形。
  // ⚠ scheme 必须**有长度上限**。写成 `[a-z][a-z0-9+.-]*` 时,它会在长行上先吞完整行再
  // 回溯找 `://`,每个起始位置来一遍 = O(n²):实测一条 64KB 的行要 11 秒(其余八条全是
  // 亚毫秒 —— 那就是阳控,证明慢的是那一条不是机器)。而 redactText 挂在 pino 的 hook 上、
  // **每行日志都过** —— 一条长堆栈就能冻住主进程。真实 scheme 都很短,16 字符够用。
  [/([a-z][a-z0-9+.-]{0,15}:\/\/)([^\s/@:]+):[^\s/@]+@/gi, '$1$2:«redacted»@'],
  [/(bearer\s+)[A-Za-z0-9._-]{12,}/gi, '$1«token»'],
  [/((?:token|api[-_]?key|secret|password|passwd)["'\s:=]+)([A-Za-z0-9._-]{8,})/gi, '$1«redacted»'],
]

// A serialized line without escapes can skip the structural pass when none of
// the additional rules can match. Derive the check from the same rule table.
const ROOT_RULE_INPUT = new RegExp([
  SECRET_KEY.source, ALWAYS_SECRET_KEY.source, PIN_OR_OTP_TEXT.source, ...SECRET_TEXT.map(([rule]) => rule.source),
].join('|'), 'i')

/**
 * 命令行数组里「上一个元素是取密钥的开关、下一个元素就是密钥」的形状。
 *
 * 上面那条关键词规则要求**关键词与值在同一个字符串里**,而 argv 天生把它俩劈成两个数组元素
 * (`['gh','auth','login','--with-token', <PAT>]`) —— 于是整条 spawn 参数明文落盘。
 * 这不是规则写窄了,是它压根够不着这个形状。
 */
// ⚠ 表里**不放**裸 `key` / `private-key`:那类开关的值通常是**文件路径**,抹掉它等于把
// 「用的哪把钥匙」这条排查线索一起删了,而路径本身不是秘密。
const SECRET_FLAG = /^-{1,2}(?:[a-z0-9-]*-)?(?:token|password|passwd|secret|api[-_]?key)$/i

// One redaction pipeline, a rule list per file. Secret rules (both sets) apply to both files; the PII rules
// (IP, email, home path, MAC) stay on `gugu-task.log` only, as before, because `gugu-main.log` needs its ports,
// paths and versions for support. Each file runs its own rules first, so a secret either set already caught keeps
// the marker it had; the other set only adds what the first one missed.
function rootSecretText(text: string): string {
  let out = text
  for (const [re, to] of SECRET_TEXT) out = out.replace(re, to)
  return out
}

/** Redaction markers either rule set writes. A later rule set never touches them (it would only re-mark a secret). */
const MARKER = /(«(?:private-key|jwt|sk-key|gh-token|aws-key|redacted|token)»|\[REDACTED(?:_[A-Z_]+)?\])/
const WHOLE_MARKER = new RegExp(`^${MARKER.source}$`)
const AUTHORIZATION_HEADER = /\bauthorization[ \t]*[:=]/i
const AUTHORIZATION_VALUE = /(\bauthorization[ \t]*[:=][ \t]*)(?:((?:basic|bearer)[ \t]+)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"',}]+)|(digest[ \t]+)?[^\r\n]+)/gi

function redactAuthorization(text: string): string {
  // Basic and Bearer have one credential. Digest may contain several quoted
  // parameters, so redact through the end of the header line.
  return text.replace(AUTHORIZATION_VALUE, (_match, header: string, tokenScheme?: string, digestScheme?: string) => {
    const scheme = tokenScheme ?? digestScheme ?? ''
    const marker = /^bearer/i.test(scheme) ? '«token»' : '[REDACTED]'
    return header + scheme + marker
  })
}

/** Apply `rules` to the parts of `text` that are not already a redaction marker. */
function outsideMarkers(text: string, rules: (part: string) => string): string {
  if (!MARKER.test(text)) return rules(text)
  const parts = text.split(MARKER)
  return parts.map((part, index) => {
    if (index % 2 === 1) return part
    // The following marker already replaced the credential.
    const prefix = index < parts.length - 1
      ? part.match(/\bauthorization[ \t]*[:=][ \t]*(?:(?:basic|bearer|digest)[ \t]+)?$/i)?.[0]
      : undefined
    return prefix ? rules(part.slice(0, -prefix.length)) + prefix : rules(part)
  }).join('')
}

/** `gugu-main.log` text: its own secret rules, then the session secret rules (no PII rules). */
function redactText(text: string): string {
  return outsideMarkers(rootSecretText(redactAuthorization(text)), redactSecrets)
}

function shouldRedactField(key: string, value: unknown): boolean {
  if (ALWAYS_SECRET_KEY.test(key)) return true
  if (PIN_OR_OTP_TEXT.test(key)) {
    // Treat PIN and OTP as key components, including in devicePIN and otpCount.
    const components = key.replace(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/g, '_')
    if (PIN_OR_OTP_KEY.test(components)) return true
  }
  return SECRET_KEY.test(key) && !(typeof value === 'number' && COUNT_KEY.test(key))
}

/**
 * 深度脱敏:字段名命中 → 整值打码;字符串 → 正则打码。循环引用直接放弃(日志不该为此崩)。
 *
 * 深度封顶:递归无上限的话,一个深层嵌套对象(renderer 回传、第三方错误对象都可能很深)会在 pino 的 hook 里
 * 爆栈 —— 而那处没有 try,等于**一条日志把调用方打挂**。截断比崩强。
 */
const MAX_DEPTH = 12
function redactValue(value: unknown, seen = new WeakSet<object>(), depth = 0): unknown {
  if (typeof value === 'string') return redactText(value)
  if (!value || typeof value !== 'object') return value
  if (depth >= MAX_DEPTH) return '«too-deep»'
  if (seen.has(value)) return '«circular»'
  // ⚠ 这些类型不能走 Object.entries:Date/Map/Set 会被拍成 `{}`(时间戳直接没了),
  // Buffer/TypedArray 会被展开成「一个字节一个键」—— 一条 1MB 的 buffer 就是 100 万个键(review 指出)。
  if (value instanceof Date) return value.toISOString()
  if (value instanceof RegExp) return redactText(String(value))
  if (Buffer.isBuffer(value)) return `«buffer ${value.length}B»`
  if (ArrayBuffer.isView(value)) return `«${value.constructor?.name ?? 'typedarray'} ${(value as { length?: number }).length ?? '?'}»`
  if (value instanceof Map) return { '«map»': value.size }
  if (value instanceof Set) return { '«set»': value.size }
  if (value instanceof Error) {
    return { name: redactText(value.name), message: redactText(value.message), stack: redactText(value.stack ?? '') }
  }
  // seen 只该记「当前这条路径」:同一个对象被引用两次(DAG,不是环)不该被打成 «circular» —— 那会把真正
  // 要看的载荷抹掉,还谎报了一个不存在的环。所以递归完要退出来。
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((v, i) => (
        typeof v === 'string' && typeof value[i - 1] === 'string' && SECRET_FLAG.test(value[i - 1] as string)
          ? '«redacted»'
          : redactValue(v, seen, depth + 1)
      ))
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = shouldRedactField(k, v) ? '«redacted»' : redactValue(v, seen, depth + 1)
    }
    return out
  } finally {
    seen.delete(value)
  }
}

// ── 目的地 ──────────────────────────────────────────────────────────────
/** Redact newly covered values without re-encoding existing lines that did not change. */
function redactTaskLine(raw: string): string {
  // Decode authorization first so quoted Digest parameters cannot be mistaken
  // for JSON syntax, and legacy text rules cannot consume the scheme alone.
  let redactLeaves = AUTHORIZATION_HEADER.test(raw)
  const line = redactLeaves ? raw : redactAll(raw)
  if (!redactLeaves && line === raw && !raw.includes('\\') && !ROOT_RULE_INPUT.test(raw)) return raw
  let record: unknown
  try {
    record = JSON.parse(line)
  } catch {
    // If a redaction overlapped JSON syntax, run the same rules on decoded values.
    try {
      record = JSON.parse(raw)
      redactLeaves = true
    } catch {
      return ''
    }
  }

  let changed = redactLeaves
  function visit(value: unknown): unknown {
    if (typeof value === 'string') {
      const hasAuthorization = AUTHORIZATION_HEADER.test(value)
      let text = hasAuthorization ? redactAuthorization(value) : value
      if (redactLeaves) text = hasAuthorization ? outsideMarkers(text, redactAll) : redactAll(text)
      const safe = outsideMarkers(text, rootSecretText)
      changed ||= safe !== value
      return safe
    }
    if (Array.isArray(value)) {
      return value.map((item, index) => {
        const previous: unknown = value[index - 1]
        if (typeof item === 'string' && !WHOLE_MARKER.test(item)
          && typeof previous === 'string' && SECRET_FLAG.test(previous)) {
          changed = true
          return '«redacted»'
        }
        return visit(item)
      })
    }
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, field]: [string, unknown]) => {
        if (shouldRedactField(key, field)
          && !(typeof field === 'string' && WHOLE_MARKER.test(field))) {
          changed = true
          return [key, '«redacted»']
        }
        return [key, visit(field)]
      }))
    }
    return value
  }

  const safe = visit(record)
  return changed ? `${JSON.stringify(safe)}\n` : line
}

const LEVEL_LABEL: Record<number, string> = { 10: 'trace', 20: 'debug', 30: 'info', 40: 'warn', 50: 'error', 60: 'fatal' }

/**
 * 直接 `writeSync(1)`,❌ 不走 `process.stdout.write`:测试框架/宿主会替换 stdout,在一个 Writable 里
 * 再调它会绕回自己 —— 实测在 vitest 下直接死锁(整个用例挂住,不报错)。写 fd 是最短、最不会打架的路。
 */
// stdout 开关是**运行期可变**的:模块级 createLogger 必然早于 main.ts 那次 initLogging(见 LogFileSink),
// 所以 stdout 不能在建流时定死 —— 否则调用方传的 `stdout:false` 永远不生效(review 指出,单测里也确实没生效)。
let stdoutEnabled = process.env.GUGU_LOG_STDOUT === '1' || process.env.GUGU_LOG_STDOUT === undefined

function writeStdout(line: string): void {
  if (!stdoutEnabled) return
  writeLogSync(1, line)
}

/** 给人看的一行:`12:34:56 INFO  [scope] 消息 {额外字段}`。❌ 不起 worker(见文件头纪律①)。 */
function humanStream(): Writable {
  return new Writable({
    write(chunk, _enc, cb) {
      let line = ''
      try {
        const o = JSON.parse(chunk.toString()) as Record<string, unknown>
        const t = new Date(Number(o.time) || Date.now()).toTimeString().slice(0, 8)
        const lvl = (LEVEL_LABEL[Number(o.level)] ?? '?').toUpperCase().padEnd(5)
        const scope = o.scope ? `[${String(o.scope)}] ` : ''
        const rest = { ...o }
        for (const k of ['time', 'level', 'scope', 'msg', 'pid', 'hostname']) delete rest[k]
        const extra = Object.keys(rest).length ? ` ${JSON.stringify(rest)}` : ''
        line = `${t} ${lvl} ${scope}${String(o.msg ?? '')}${extra}\n`
      } catch {
        line = chunk.toString()
      }
      writeStdout(line)
      cb()
    },
  })
}

/**
 * 目录由**调用方**给(main.ts 传 `userData/logs`),logger 本身不认识 electron ——
 * 这样它在单测/脚本/未来的 CLI 里都能直接用,不用为了一个路径去 mock 整个 electron。
 * 都没有 → 只打 stdout(不落盘),而不是猜一个位置。
 */
function resolveDir(explicit?: string): string | null {
  return explicit ?? process.env.GUGU_LOG_DIR ?? null
}

const MAX_BUFFER_BYTES = 256 * 1024

/** Both log formats use sync append and rotate before a line crosses the limit. */
class LogFileSink {
  private file: { fd: number; path: string; device: number; inode: number; bytes: number } | null = null
  private maxBytes = MAX_BYTES
  private buffered: string[] = []
  private bufferedBytes = 0
  private dropped = 0
  private echoToStdout = false

  constructor(private readonly sharedPath = false) {}

  get path(): string | null {
    return this.file?.path ?? null
  }

  write(line: string): void {
    if (!line) return
    if (this.file) {
      try {
        this.append(line)
      } catch {
        if (this.echoToStdout) writeStdout(line)
      }
      return
    }
    if (this.echoToStdout) {
      writeStdout(line)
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
    if (echo) for (const line of this.buffered) writeStdout(line)
    this.reset()
  }

  private reset(): void {
    this.buffered = []
    this.bufferedBytes = 0
    this.dropped = 0
  }
}

let root: PinoLogger | null = null
const mainSink = new LogFileSink()
let logBaseDir: string | null = null
let logMaxBytes: number | undefined

/** Attach after the caller has resolved userData. */
function attachFile(dirOption: string | undefined, echoOnFailure: boolean, maxBytes?: number): void {
  const dir = resolveDir(dirOption)
  if (mainSink.path || !dir) return
  try {
    mainSink.useFile(join(dir, 'gugu-main.log'), maxBytes)
    logBaseDir = dir
    logMaxBytes = maxBytes
  } catch (error) {
    mainSink.giveUp(echoOnFailure)
    root?.warn(
      { dir, err: error instanceof Error ? error.message : String(error) },
      '日志落盘失败,只打 stdout —— 排障时拿不到文件,请检查该目录权限',
    )
  }
}

/** Point both files at each other when changing the owner of the main log. */
export function switchLogFileForOwner(ownerUserId: string | null): string | null {
  if (!mainSink.path || !logBaseDir) return mainSink.path
  const dir = ownerUserId ? join(logBaseDir, 'users', ownerUserId) : logBaseDir
  try {
    mainSink.useFile(join(dir, 'gugu-main.log'), logMaxBytes, (direction, path) => {
      const msg = direction === 'to' ? `#4277 日志切到账号文件:${path}` : `#4277 日志从 ${path} 接续`
      root?.info({ scope: 'logger', [direction]: path }, msg)
    })
  } catch (error) {
    root?.warn(
      { dir, err: error instanceof Error ? error.message : String(error) },
      '#4277 按账号切日志文件失败,继续写原文件',
    )
  }
  return mainSink.path
}

export function currentLogFile(): string | null {
  return mainSink.path
}

const taskSink = new LogFileSink(true)
let taskLogger: ReturnType<typeof createVariadicAdapter> | undefined
let finishTaskBootstrap: (() => void) | undefined

/** The session adapter supplies the existing lazy Electron and headless path resolution. */
export function taskLogDestination(resolvePath: () => string | undefined, deferFirstPath: () => boolean): DestinationStream {
  let initialWrite = true
  const pending: string[] = []
  function writeReady(line: string): void {
    try {
      if (!taskSink.path) {
        const path = resolvePath()
        if (!path) return
        taskSink.useFile(path)
      }
      taskSink.write(line)
    } catch {
      // A log directory can be unavailable during bootstrap or after I/O failure.
    }
  }
  function finish(): void {
    if (finishTaskBootstrap !== finish) return
    finishTaskBootstrap = undefined
    initialWrite = false
    for (const line of pending.splice(0)) writeReady(line)
  }

  return {
    write(line: string): void {
      const redacted = redactTaskLine(line)
      if (!redacted) return
      const safe = redacted.endsWith('\n') ? redacted : `${redacted}\n`
      // Module-level logs can precede main.ts setting Electron's userData.
      if (finishTaskBootstrap || (initialWrite && !taskSink.path && deferFirstPath())) {
        pending.push(safe)
        if (!finishTaskBootstrap) {
          finishTaskBootstrap = finish
          queueMicrotask(finish)
        }
        return
      }
      initialWrite = false
      writeReady(safe)
    },
  }
}

export function flushTaskLogWrites(): void {
  finishTaskBootstrap?.()
}

export function createTaskLogger(destination: DestinationStream): ReturnType<typeof createVariadicAdapter> {
  taskLogger ??= createVariadicAdapter(initProcessLogging({
    name: 'gugu-session',
    env: process.env,
    debugFlag: process.argv.includes('--debug-logs'),
    destination,
  }))
  return taskLogger
}

export function switchTaskLogFile(from: string, to: string): void {
  flushTaskLogWrites()
  if (taskLogger && !taskSink.path) taskSink.useFile(from)
  taskSink.useFile(to, MAX_BYTES, (direction, path) => {
    taskLogger?.warn('Task log switched files', { [direction]: path })
  })
}

/**
 * 建根 logger(幂等)。级别:`GUGU_LOG_LEVEL` > dev 用 debug > 默认 info。
 * 落盘失败(只读盘、权限)不该让 app 起不来 —— 退化成只打 stdout,并把原因打出来。
 */
export function initLogging(options: LoggerOptions = {}): PinoLogger {
  // stdout 是运行期开关(见 stdoutEnabled):晚到的调用方也能真正关掉它
  if (options.stdout !== undefined) stdoutEnabled = options.stdout
  // 已经建过根 logger:**不能**就这么早退 —— 真实启动顺序里目录是迟到的(见 LogFileSink)。
  // 这次带了目录就把文件接上;级别也允许后手调整。
  if (root) {
    if (options.level) root.level = options.level
    attachFile(options.dir, !stdoutEnabled, options.maxBytes)
    return root
  }
  // ❌ 不看 NODE_ENV:打包后的 Electron 主进程里它是 **undefined**(vite-plugin-electron 不做静态替换、
  // Electron 也不设),于是生产会一路走成 dev 分支。生产/开发由**调用方**判(main.ts 用 app.isPackaged),
  // 这里只认显式选项与环境变量。
  const level = (options.level ?? (process.env.GUGU_LOG_LEVEL as pino.Level | undefined) ?? 'debug') as pino.Level
  // ⚠ 每条流都必须显式带 level:pino 的 multistream 对**没写 level 的流**默认 30(info)—— 根 logger 放行了
  // debug,流这一层照样丢掉,整个 debug 档位等于死的(review 实测)。
  const streams: Array<{ level: pino.Level; stream: DestinationStream }> = [
    { level, stream: mainSink },
    { level, stream: humanStream() },
  ]
  root = pino(
    {
      level,
      base: { pid: process.pid },
      timestamp: pino.stdTimeFunctions.epochTime,
      // 落盘前脱敏(见文件头纪律②)。变参形态 log.info(obj, msg) / log.info(msg) 都要覆盖到。
      hooks: {
        logMethod(args, method) {
          // ❌ 这里不能没有 try:redactValue 走 Object.entries 会触发任意 getter,一个会抛的 getter 就能让
          // `log.error(...)` 抛出去 —— 而它可能正在 uncaughtException 处理器里跑,那样连收引擎进程组的兜底
          // 都不会执行(@@@2125①)。脱敏失败也不能把调用方拖崩。
          let safe: unknown[]
          try {
            safe = args.map((a) => (typeof a === 'string' ? redactText(a) : redactValue(a)))
          } catch {
            safe = ['«redact-failed»', ...args.map((a) => (typeof a === 'string' ? redactText(a) : '«unserializable»'))]
          }
          return method.apply(this, safe as Parameters<typeof method>)
        },
      },
    },
    multistream(streams),
  )
  attachFile(options.dir, !stdoutEnabled, options.maxBytes)
  return root
}

/**
 * 取一个带域名的 logger:`createLogger('sessionpage/deliver')`。
 * 域名就是排障时的过滤键:`jq 'select(.scope|startswith("sessionpage"))' gugu-main.log`。
 */
const loggerByScope = new Map<string, PinoLogger>()
export function createLogger(scope: string): PinoLogger {
  const hit = loggerByScope.get(scope)
  if (hit) return hit
  const made = initLogging().child({ scope })
  loggerByScope.set(scope, made)
  return made
}

/**
 * 把存量 `console.*` 接到日志里。
 *
 * 为什么要这层桥:全仓还有近百处裸 `console.*`,逐个改完才落盘等于短期内一行证据都没有。桥接之后它们**立刻**
 * 进文件、有级别、过脱敏;调用点再按需增量改成结构化的 `createLogger(scope)`。
 * ❌ 不保留原 console 输出:human 流已经打 stdout 了,留着会每行打两遍。
 *
 * scope 按行首 `[域]` 前缀分流(见下方 CONSOLE_SCOPE),没命中的仍是 `console`。
 */
/**
 * 存量 `console.*` 的行首 `[域]` 前缀 → scope。
 *
 * 为什么值得做:实测一次真运行 85 行里 **82 行是 `scope=console`**(#2391)—— 「按 scope 过滤」这个卖点
 * 等于没用。把已有前缀映射成 scope,存量行立刻能按域过滤,比逐个改调用点便宜得多。
 * 保留 `console/` 前缀是诚实:这行仍是桥接来的非结构化文本,不是真正结构化的调用点。
 *
 * ❌ **不剥掉消息里的前缀**:`scripts/appimage-boot-smoke.sh` 的启动断言 grep 的就是 stdout 里的
 * `[sessionpage] boot OK`(那份脚本写着「日志契约…改动须同步」)—— 剥了 CI 当场红。
 */
const CONSOLE_SCOPE: Array<[RegExp, string]> = [
  [/^\[device-runtime\]/, 'device-runtime'],
  [/^\[acp-bridge\]/, 'acp-bridge'],
  [/^\[acp-host\]/, 'acp-host'],
  [/^\[sessionpage/, 'sessionpage'],
  [/^\[main\]/, 'main'],
]

function consoleScopeFor(first: unknown): string {
  if (typeof first !== 'string') return 'console'
  for (const [re, domain] of CONSOLE_SCOPE) if (re.test(first)) return `console/${domain}`
  return 'console'
}

export function installConsoleBridge(): () => void {
  const byScope = new Map<string, PinoLogger>()
  const scoped = (first: unknown): PinoLogger => {
    const scope = consoleScopeFor(first)
    const hit = byScope.get(scope)
    if (hit) return hit
    const made = createLogger(scope)
    byScope.set(scope, made)
    return made
  }
  const original = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug }
  const forward = (level: 'debug' | 'info' | 'warn' | 'error') => (...args: unknown[]) => {
    const [first, ...rest] = args
    const log = scoped(first)
    // ❌ 别拿 JSON.stringify 取消息:循环引用会**抛** —— 那等于把原本无害的 console.log(循环对象) 变成崩溃。
    // 非字符串首参一律当数据走 args(redactValue 已经能处理循环引用)。
    if (typeof first === 'string') {
      if (rest.length) log[level]({ args: rest }, first)
      else log[level](first)
      return
    }
    log[level]({ args }, '')
  }
  console.log = forward('info')
  console.info = forward('info')
  console.debug = forward('debug')
  console.warn = forward('warn')
  console.error = forward('error')
  return () => Object.assign(console, original)
}

/** renderer 回传的一条日志(经 IPC 通道 `log:write`)。 */
export const RENDERER_LOG_CHANNEL = 'log:write'

/**
 * 收 renderer 回传的日志,落进同一份文件(scope 前缀 `renderer/`,一眼看得出来源)。
 *
 * 纪律:**永不抛**。这是 IPC 端点,渲染进程可能发任何形状的东西;为一条日志把 IPC handler 打挂、
 * 甚至连累调用方,是本末倒置。形状不对就当无效丢弃(计一条 warn),❌ 不 throw。
 * 消息截断 4KB:防止渲染侧误把整份大对象/堆栈刷进日志文件。
 */
export function writeRendererLog(payload: unknown, source: { rendererPid?: number; webContentsId?: number } = {}): void {
  try {
    const p = (payload ?? {}) as { scope?: unknown; level?: unknown; msg?: unknown; fields?: unknown }
    const scope = typeof p.scope === 'string' && p.scope.trim() ? p.scope.trim().slice(0, 64) : 'unknown'
    const level = p.level === 'debug' || p.level === 'warn' || p.level === 'error' ? p.level : 'info'
    const msg = typeof p.msg === 'string' ? p.msg.slice(0, 4096) : ''
    const fields = p.fields && typeof p.fields === 'object' ? (p.fields as Record<string, unknown>) : {}
    createLogger(`renderer/${scope}`)[level]({ ...fields, ...source }, msg)
  } catch (error) {
    try {
      createLogger('renderer').warn({ err: String(error) }, '丢弃一条形状不对的 renderer 日志')
    } catch {
      /* 日志系统自己都不行了就算了,❌ 别把 IPC handler 拖挂 */
    }
  }
}
