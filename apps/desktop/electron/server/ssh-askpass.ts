/**
 * ssh 要密码、密钥口令,或第一次连一台机器要确认指纹时,在咕咕里问人(behavior「要密码或密钥口令时在咕咕里问,❌ 卡住不动」)。
 *
 * 做法与 VS Code 的 git askpass 同:ssh 没有终端可问时,会执行 SSH_ASKPASS 指向的程序、把提示当参数传给它、
 * 读它 stdout 的一行当回答(SSH_ASKPASS_REQUIRE=force 让 OpenSSH 8.4+ 即便有别的途径也走它)。
 * 我们的 askpass 是一小段脚本:用 Electron 自己当 node(ELECTRON_RUN_AS_NODE=1)连回主进程的本机套接字,
 * 把提示交过来、等人回答。套接字所在目录只有本用户可进(0700),每次安装一个随机令牌,令牌不对不答。
 *
 * 人点「取消」= 脚本以非零退出 = ssh 当作没给口令 / 不认这台机器,连接失败并报出原因。
 *
 * SSH_ASKPASS_PROMPT=none(「请触碰你的安全密钥」这类只提醒、不要回答的):ssh 不等 askpass 的输出,
 * 事情办完就把它杀掉 —— 这时套接字断开,handler 收到的 signal 随之 abort,界面上的提醒自己消失。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

type AskpassQuestion = {
  prompt: string
  /** ssh 给的 SSH_ASKPASS_PROMPT:''(要回答)、'confirm'(是/否)、'none'(只是提醒)。 */
  mode: string
  /**
   * 是哪一次 ssh 在问:spawn 时放进环境的 ASKPASS_CONNECTION_ENV(ssh 原样传给 askpass);没带 = ''。
   * 同一个值又问一遍 = 对方拒了上次的回答;换了一个值 = 新开的连接,上次的回答没有错。
   */
  connection: string
  /** askpass 进程没等到回答就走了(ssh 杀掉了它)。 */
  signal: AbortSignal
}
/** 回答;null = 人取消了。 */
export type AskpassHandler = (question: AskpassQuestion) => Promise<string | null>

/** 每次 spawn ssh 各给一个值(见 AskpassQuestion.connection)。 */
export const ASKPASS_CONNECTION_ENV = 'GUGU_ASKPASS_CONNECTION'

type AskpassSession = {
  /** 交给 ssh 子进程的环境变量。 */
  env: NodeJS.ProcessEnv
  close: () => Promise<void>
}

// askpass 进程本身:连套接字、发一行 JSON、收一行 JSON。故意写成不依赖任何包的一小段。
// 两种起法(见 askpassProgram):macOS / Linux 当主脚本跑,提问是第一个参数;Windows 经 NODE_OPTIONS 预载,提问是
// node 本要当主脚本的那个参数 —— 从原始命令行取(process.argv[1] 已被改成绝对路径),并让 node 不去跑它。
// 预载会被 ssh 起的别的 node 程序(ProxyCommand)一起继承,那些进程名字对不上,什么都不做。
const ASKPASS_JS = `'use strict'
const net = require('net')
const path = require('path')
const preload = process.env.GUGU_ASKPASS_PRELOAD === '1'
const program = (file) => path.basename(file || '').toLowerCase()
if (!preload || program(process.execPath) === program(process.env.GUGU_ASKPASS_NODE)) {
  let prompt = process.argv[2]
  if (preload) {
    require('module').runMain = () => {}
    process.report.excludeNetwork = true
    prompt = process.report.getReport().header.commandLine.at(-1)
  }
  const socket = net.connect(process.env.GUGU_ASKPASS_SOCKET)
  let buffered = ''
  socket.on('connect', () => {
    socket.write(JSON.stringify({ token: process.env.GUGU_ASKPASS_TOKEN, prompt: prompt || '', mode: process.env.SSH_ASKPASS_PROMPT || '', connection: process.env.${ASKPASS_CONNECTION_ENV} || '' }) + '\\n')
  })
  socket.on('data', (chunk) => { buffered += chunk })
  socket.on('end', () => {
    try {
      const reply = JSON.parse(buffered)
      if (reply && reply.ok && typeof reply.value === 'string') {
        process.stdout.write(reply.value + '\\n')
        process.exit(0)
      }
    } catch (e) {}
    process.exit(1)
  })
  socket.on('error', () => process.exit(1))
}
`

/**
 * ssh 该去执行什么。
 *
 * @@@askpass-without-cmd - Windows 上 SSH_ASKPASS 要的是可执行文件,那里直接给咕咕自己的 exe(当 node 跑,脚本经
 * NODE_OPTIONS 预载),❌ 经 .cmd 转手:cmd 在第一个换行处截断提问(主机指纹就丢了)。
 * 只给文件名、目录放进 PATH:Windows 自带的 ssh 按系统 ANSI 代码页读 SSH_ASKPASS,却按 UTF-8 交给 CreateProcessW,
 * 全路径里有非 ASCII 字符(中文用户名)就是「CreateProcessW failed error:2」,什么都问不出来。按名字找时当前目录排在
 * PATH 前面,NoDefaultCurrentDirectoryInExePath 让 Windows 跳过它,同名文件顶替不了。
 */
function askpassProgram(dir: string, nodeExecutable: string, jsPath: string): NodeJS.ProcessEnv {
  if (process.platform !== 'win32') {
    const wrapperPath = path.join(dir, 'askpass.sh')
    fs.writeFileSync(
      wrapperPath,
      '#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "$GUGU_ASKPASS_NODE" "$GUGU_ASKPASS_JS" "$@"\n',
      { mode: 0o700 },
    )
    return { SSH_ASKPASS: wrapperPath }
  }
  // 沿用 process.env 里那一项的大小写(多半是 `Path`):调用方是 `{ ...process.env, ...env }`,换个写法就成了两项。
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
  return {
    SSH_ASKPASS: path.basename(nodeExecutable),
    [pathKey]: `${path.dirname(nodeExecutable)};${process.env[pathKey] ?? ''}`,
    NoDefaultCurrentDirectoryInExePath: '1',
    ELECTRON_RUN_AS_NODE: '1',
    // NODE_OPTIONS 里反斜杠是转义符,路径用正斜杠。
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require "${jsPath.replaceAll('\\', '/')}"`].filter(Boolean).join(' '),
    GUGU_ASKPASS_PRELOAD: '1',
  }
}

/**
 * 在 `dir`(调用方建好、0700)里放好 askpass 脚本并开始监听。
 * Windows 上套接字换成命名管道。
 */
export async function startAskpass(options: {
  dir: string
  nodeExecutable: string
  handler: AskpassHandler
}): Promise<AskpassSession> {
  const token = crypto.randomBytes(24).toString('hex')
  const jsPath = path.join(options.dir, 'askpass.cjs')
  fs.writeFileSync(jsPath, ASKPASS_JS, { mode: 0o600 })
  const isWindows = process.platform === 'win32'
  const socketPath = isWindows
    ? `\\\\.\\pipe\\gugu-askpass-${crypto.randomBytes(8).toString('hex')}`
    : path.join(options.dir, 'askpass.sock')
  const server = net.createServer((socket) => {
    let buffered = ''
    let answered = false
    const gone = new AbortController()
    const reply = (value: string | null) => {
      if (answered) return
      answered = true
      if (!socket.destroyed) socket.end(JSON.stringify(value === null ? { ok: false } : { ok: true, value }))
    }
    socket.on('error', () => undefined)
    socket.on('close', () => {
      if (!answered) gone.abort()
    })
    socket.on('data', (chunk) => {
      buffered += String(chunk)
      const newline = buffered.indexOf('\n')
      if (newline < 0) {
        if (buffered.length > 64 * 1024) socket.destroy()
        return
      }
      let request: { token?: unknown; prompt?: unknown; mode?: unknown; connection?: unknown }
      try {
        request = JSON.parse(buffered.slice(0, newline))
      } catch {
        socket.destroy()
        return
      }
      const given = Buffer.from(String(request.token ?? ''))
      const expected = Buffer.from(token)
      if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
        socket.destroy()
        return
      }
      options
        .handler({
          prompt: typeof request.prompt === 'string' ? request.prompt : '',
          mode: typeof request.mode === 'string' ? request.mode : '',
          connection: typeof request.connection === 'string' ? request.connection : '',
          signal: gone.signal,
        })
        .then(reply, () => reply(null))
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => resolve())
  })

  return {
    env: {
      ...askpassProgram(options.dir, options.nodeExecutable, jsPath),
      SSH_ASKPASS_REQUIRE: 'force',
      // OpenSSH 8.4 之前没有 SSH_ASKPASS_REQUIRE:没有终端、且有 DISPLAY 时才用 askpass。
      DISPLAY: process.env.DISPLAY || 'gugu:0',
      GUGU_ASKPASS_NODE: options.nodeExecutable,
      GUGU_ASKPASS_JS: jsPath,
      GUGU_ASKPASS_SOCKET: socketPath,
      GUGU_ASKPASS_TOKEN: token,
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}
