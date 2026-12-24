import { CN_BUILD } from '@gugu/core/shared/region'
import { agentHomeOperationSchema } from '@gugu/session-core/workspace-server/agent-config'
import { AGENT_HOME_CALL, ATTACH_EXIT } from '../foundation/server/attach-protocol'
import { accountRequestError, callAccountProcess } from './account-call'
import { readServerAccount } from './server-layout'

// China build: nothing is imported from the person's own configuration.
const usage = CN_BUILD
  ? 'Usage: gugu-server agent-home status'
  : 'Usage: gugu-server agent-home status | import <provider> [--groups settings,mcp,...] | skip <provider>'

function parseAgentHomeArgs(args: readonly string[]) {
  const [action, providerId, option, value]: readonly (string | undefined)[] = args
  // With no import there is nothing to skip either.
  if (CN_BUILD && action !== 'status') return null
  const groups = option === '--groups' ? value : option?.startsWith('--groups=') ? option.slice('--groups='.length) : undefined
  const validLength = action === 'status' ? args.length === 1
    : action === 'skip' ? args.length === 2
      : args.length === 2 || !!groups && args.length === (option === '--groups' ? 4 : 3)
  const request = agentHomeOperationSchema.safeParse({ action, providerId, groups: groups?.split(',') })
  return validLength && request.success ? request.data : null
}

export async function runAgentHome(
  args: readonly string[],
  io: { stdout: NodeJS.WritableStream; stderr: NodeJS.WritableStream } = process,
  deps = { account: readServerAccount, call: callAccountProcess },
): Promise<number> {
  const [action]: readonly (string | undefined)[] = args
  if (action === '--help' || action === '-h') { io.stdout.write(`${usage}\n`); return 0 }
  const request = parseAgentHomeArgs(args)
  if (!request) { io.stderr.write(`${usage}\n`); return 2 }

  const account = deps.account()
  const accountError = accountRequestError(account, process.env.GUGU_SERVER_ACCOUNT?.trim() ?? null)
  if (accountError || !account) {
    io.stderr.write(`${accountError} Run gugu-server login and gugu-server start.\n`)
    return ATTACH_EXIT.notSignedIn
  }
  const outcome = await deps.call(account, { type: AGENT_HOME_CALL, payload: request })
  if ('code' in outcome) { io.stderr.write(`${outcome.message}\n`); return outcome.code }
  let response: { result?: unknown; error?: { message?: string } }
  try { response = JSON.parse(outcome.reply.toString('utf8')) }
  catch { io.stderr.write('Invalid response from the Gugu server account process.\n'); return 1 }
  if (response.result === undefined) {
    io.stderr.write(`${response.error?.message ?? 'Agent home command failed.'}\n`)
    return 1
  }
  io.stdout.write(`${JSON.stringify(response.result, null, 2)}\n`)
  return 0
}
