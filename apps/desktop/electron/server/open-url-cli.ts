/**
 * `gugu-server open-url [--] <网址或文件>`(#6264):会话里的程序要「打开网页」时,
 * `$BROWSER` 指向的助手脚本调它(脚本见 ../session/main/core/pty/server-browser-env.ts)。
 *
 * 照 VS Code 远端的 `$BROWSER`(server.cli.ts 的 openExternal):把网址和环境里的会话(`GUGU_TASK_ID`)经本机套接字
 * 交给这个账号的进程,它推到正看着这条会话的咕咕桌面上打开(remote-open-external.ts)。
 *  · 开了:安静退出 0(程序照常往下走,比如 `gh auth login --web` 等浏览器那头回来)。
 *  · 攒着了(给的是文件、此刻没有桌面看着):退出 0,在标准错误里说一句、并把它打出来 —— 人可以自己复制。
 *    网页不攒:没人看着这条会话就是下面「开不了」那一格。
 *  · 开不了:退出 1,同样打出网址;大多数程序见 $BROWSER 失败会自己打印网址让人手动开。
 *
 * 输出给程序与人看:一句话、中英各一,❌ 堆原因码。
 * ⚠️ 只在 CLI 里跑:不碰 electron、不加载主进程,起得快。
 */
import { ATTACH_EXIT, OPEN_EXTERNAL_CALL } from '../foundation/server/attach-protocol'
import { callAccountProcess, accountRequestError } from './account-call'
import { readServerAccount } from './server-layout'
import { cliText } from './cli-text'

const ID = /^[A-Za-z0-9_-]{1,128}$/

export function parseOpenUrlArgs(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): { account: string | null; target: string } | { error: string } {
  let account: string | null = null
  const rest: string[] = []
  let literal = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (!literal && arg === '--') literal = true
    else if (!literal && arg === '--account') account = args[++i] ?? ''
    else if (!literal && arg.startsWith('--account=')) account = arg.slice('--account='.length)
    else rest.push(arg)
  }
  if (account !== null && !ID.test(account)) return { error: cliText().accountNeedsId }
  const fromEnv = env.GUGU_SERVER_ACCOUNT?.trim()
  if (account === null && fromEnv && ID.test(fromEnv)) account = fromEnv
  const target = rest[0]?.trim() ?? ''
  if (!target) return { error: cliText().usageOpenUrl }
  return { account, target }
}

type Io = { stdout: NodeJS.WritableStream; stderr: NodeJS.WritableStream }

export async function runOpenUrl(
  args: readonly string[],
  io: Io = process,
  deps: {
    env?: NodeJS.ProcessEnv
    cwd?: () => string
    account?: typeof readServerAccount
    call?: typeof callAccountProcess
  } = {},
): Promise<number> {
  const env = deps.env ?? process.env
  const parsed = parseOpenUrlArgs(args, env)
  if ('error' in parsed) {
    io.stderr.write(`${parsed.error}\n`)
    return 2
  }
  const fallback = (why: string) => {
    io.stderr.write(`${why}\n  ${parsed.target}\n`)
  }
  const account = (deps.account ?? readServerAccount)()
  const accountError = accountRequestError(account, parsed.account)
  if (accountError || !account) {
    fallback('咕咕:无法转到你的电脑上打开,请手动打开此地址 / Gugu could not open this on your computer. Open it manually:')
    return ATTACH_EXIT.notSignedIn
  }
  const outcome = await (deps.call ?? callAccountProcess)(account, {
    type: OPEN_EXTERNAL_CALL,
    payload: { target: parsed.target, cwd: (deps.cwd ?? process.cwd)(), sessionId: env.GUGU_TASK_ID ?? '' },
  })
  if ('code' in outcome) {
    fallback('咕咕:无法转到你的电脑上打开,请手动打开此地址 / Gugu could not open this on your computer. Open it manually:')
    return 1
  }
  let reply: { result?: { outcome?: string }; error?: { code?: string; message?: string } } = {}
  try {
    reply = JSON.parse(outcome.reply.toString('utf8')) as typeof reply
  } catch {
    reply = {}
  }
  if (reply.result?.outcome === 'opened') return 0
  if (reply.result?.outcome === 'queued') {
    fallback('咕咕:当前没有人在咕咕中查看这台机器,下次在咕咕中打开该会话时会自动打开 / Nobody is viewing this machine in Gugu. It will open the next time this session is opened in Gugu:')
    return 0
  }
  fallback(
    `咕咕:无法在你的电脑上打开 / Gugu could not open this on your computer${reply.error?.message ? ` (${reply.error.message})` : ''}:`,
  )
  return 1
}
