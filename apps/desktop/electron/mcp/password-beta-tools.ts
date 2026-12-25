import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { GuguMcpContext } from '../acp-engine-utils'
import type { GuguMcpRequestTracker } from '../gugu-mcp-host'
import { passwordBetaAgentPort } from '../password-vault/beta-runtime-port'
import { loadSessionTabs } from '../sessionpage/host-api/password-vault-asks'
import { passwordNativeMcpIdentity } from './password-native-identity'
import { fillEntrySchema } from '../password-vault/fill-plan'
import { passwordSaveFailure } from '../password-vault/save-error'
import { PasswordToldError } from '../password-vault/server-delivery'
import { describeToolFamilies, registerGuguTool } from './register-gugu-tool.mjs'

const fillArguments = z.discriminatedUnion('action', [
  z.object({ action: z.literal('request'), on: z.enum(['browser', 'screen', 'terminal']).default('browser'), credentialId: z.string().uuid().optional(),
    url: z.string().url(), tabLink: z.string().min(1).optional(), fill: z.array(fillEntrySchema).min(1).max(16) }).strict(),
  z.object({ action: z.literal('start'), requestId: z.string().uuid() }).strict(),
  z.object({ action: z.literal('status'), requestId: z.string().uuid() }).strict(),
])
// Its form and its description are what keep an Agent from giving the page's address here (a single tab needs no link).
const tabLinkSchema = z.string().startsWith('gugu-session://')
  .describe('Only when several of your tabs show that website: the link of the one to fill in, as cua.getState().tabs gives it (gugu-session://…/tab/…). Otherwise leave it out.')
const fieldsSchema = z.array(z.object({ name: z.string().trim().min(1).max(200), value: z.string().min(1).max(65536).optional(), secret: z.boolean().optional() }).strict()).max(64)
const hintSchema = z.string().trim().min(1).max(200)
const helpSchema = z.string().url().max(500).refine(value => value.startsWith('https://'), { message: 'help is an https URL' })
const saveArguments = z.discriminatedUnion('action', [
  z.object({ action: z.literal('request'), origin: z.string().url(), credentialId: z.string().uuid().optional(), name: z.string().trim().max(200).optional(),
    account: z.string().max(4096).optional(), accountSecret: z.boolean().optional(), password: z.string().max(65536).optional(), fields: fieldsSchema.optional(),
    hint: hintSchema.optional(), help: helpSchema.optional() }).strict(),
  z.object({ action: z.literal('status'), requestId: z.string().uuid() }).strict(),
])

const runArguments = z.object({ name: z.string().trim().min(1).max(40), description: z.string().trim().min(1).max(120), command: z.string().trim().min(1).max(4000), cwd: z.string().min(1).max(4096),
  secrets: z.array(z.object({ env: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/), credentialId: z.string().uuid(), field: z.string().trim().max(200).optional() }).strict()).min(1).max(8) }).strict()

/** Why a password tool could not run, as the Agent reads it: in words when the person can do something about it. */
function passwordToolFailure(error: unknown) {
  return error instanceof PasswordToldError ? { status: error.code, retry: false, error: error.message } : { status: 'unavailable' }
}

export function registerPasswordBetaTools(server: McpServer, context: () => GuguMcpContext, track: GuguMcpRequestTracker, lifetime: AbortSignal) {
  const result = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] })
  describeToolFamilies(server, { password: 'Saved logins and API keys: find, fill into a web page, run a command with them, save.' })
  registerGuguTool(server, { name: 'password_credentials', description: 'Find saved credentials (logins, API keys): credentialId, name, website, the names of its values and your access (ask: the person approves each use; read: use without asking; write: also change it). Secret values (passwords, keys) are never returned; with read/write access you also get the account and values marked non-secret. Filters: site (matches subdomains), query (name, website, value names), field (has a value of this name), usable (no approval needed); rows pages ("21-40"), 20 by default. Save or change one: catalog password_save; never write a secret to a file or memory.',
    schema: z.object({ site: z.string().max(253).optional(), query: z.string().max(200).optional(), field: z.string().max(200).optional(), usable: z.boolean().optional(),
      rows: z.string().regex(/^\d+(?:-\d+)?$/).optional() }).strict() },
    async args => { try { return result(await passwordBetaAgentPort().list(context(), args)) } catch (error) { return result(passwordToolFailure(error)) } }, track)
  registerGuguTool(server, { name: 'password_fill', description: 'Use a saved or typed-in value (account, password, an API key, a one-time code) on a web page without ever seeing it. On a personal computer it only fills in the page open in your browser and submits nothing: after filled, press its button (Sign in, Save) yourself. On a Gugu server it signs in: once approved, call action=start with requestId, and Gugu opens url in a private window, fills in its form and submits it; then check in your browser whether you are signed in. action=request with url (the page your tab shows), fill [{field, into, value?}] (field: 账号, 密码 or the name of a value; into: a CSS selector of a visible input on that page; value: one you already know and that is not a secret; code:true for the current code of a saved TOTP seed). On a server, credentialId and exactly 账号 and 密码 are required. On a computer, credentialId is optional (the one saved for that website is used, or you get the candidates); what is not saved and not given, the person types in (never ask for a secret in chat: call this instead) and may keep; with read/write access, on its own websites, into inputs that hide secrets, with every value saved, it is filled at once. Otherwise it returns pending: the request waits for the person above your composer; continue other work, the outcome arrives as a delivery. No value is returned. action=status with requestId. on=screen and on=terminal are not available yet.',
    // MCP/Anthropic consumers require an object at the root. Validate each action below.
    schema: z.object({ action: z.enum(['request', 'start', 'status']), on: z.enum(['browser', 'screen', 'terminal']).optional(), credentialId: z.string().uuid().optional(),
      url: z.string().url().optional(), tabLink: tabLinkSchema.optional(), fill: z.array(fillEntrySchema).max(16).optional(),
      requestId: z.string().uuid().optional() }).strict() }, async args => {
      const parsed = fillArguments.safeParse(args)
      if (!parsed.success) return { ...result({ status: 'invalid_request', retry: false,
        error: 'Invalid password_fill arguments: request requires url and fill (credentialId and tabLink optional); status requires requestId. Do not mix fields from different actions.' }), isError: true }
      try {
        const input = parsed.data
        if (input.action === 'request') {
          if (input.on !== 'browser') return result({ status: 'not_available', retry: false, error: `password_fill on=${input.on} is not available yet; ask the person to type it.` })
          const { action: _action, on: _on, tabLink, ...request } = input, caller = context()
          const sessionId = passwordNativeMcpIdentity(caller)?.sessionId
          const browserId = tabLink && sessionId ? await (await loadSessionTabs()).browserOfTab(sessionId, tabLink, lifetime) : undefined
          if (tabLink && !browserId) return result({ status: 'invalid_request', retry: false,
            error: 'tabLink must be the link cua gives for a web tab beside this session (gugu-session://…/tab/…). Leave it out when only one of your tabs shows that website.' })
          return result(await passwordBetaAgentPort().request(caller, lifetime, { ...request, ...(browserId ? { browserId } : {}) }))
        }
        return result(await passwordBetaAgentPort()[input.action](context(), input.requestId))
      } catch (error) { return result({ retry: false, ...passwordToolFailure(error) }) }
    }, track)
  registerGuguTool(server, { name: 'password_save', description: 'Save a credential for later use, or change one (pass credentialId). action=request with origin (https), an optional name, and any of account, password, fields [{name, value?, secret?}] such as an API key, a host or a username. Fill in what you already know and leave secret values you do not have without a value: the person fills those in. Values are secret by default; mark a value secret:false when it is not (a host, a username), and accountSecret:true when the account itself is. With write access on that credential it is saved at once; omitted values keep the stored ones. Otherwise, and whenever a value would stop being secret or a new value is missing, this returns pending and the request waits for the person above the composer of your session, where they check and complete it; the outcome arrives later as a delivery. Say what to enter in hint (\'A GitHub fine-grained token: Pull requests read/write, Contents read\') and give help, the https page that makes one, when the person may not know. Never repeat secret values in chat. action=status with requestId.',
    schema: z.object({ action: z.enum(['request', 'status']), origin: z.string().url().optional(), credentialId: z.string().uuid().optional(), name: z.string().trim().max(200).optional(),
      account: z.string().max(4096).optional(), accountSecret: z.boolean().optional(), password: z.string().max(65536).optional(), fields: fieldsSchema.optional(),
      hint: hintSchema.optional(), help: helpSchema.optional(), requestId: z.string().uuid().optional() }).strict() }, async args => {
      const parsed = saveArguments.safeParse(args)
      if (!parsed.success) return { ...result({ status: 'invalid_request', retry: false,
        error: 'Invalid password_save arguments: request requires origin (https) plus optional credentialId/name/account/accountSecret/password/fields/hint/help (https); status requires requestId only.' }), isError: true }
      try {
        const input = parsed.data
        if (input.action === 'status') return result(await passwordBetaAgentPort().saveStatus(context(), input.requestId))
        const { action: _action, ...proposal } = input
        return result(await passwordBetaAgentPort().save(context(), proposal))
      } catch (error) { return result(error instanceof PasswordToldError ? passwordToolFailure(error) : passwordSaveFailure(error)) }
    }, track)
  registerGuguTool(server, { name: 'password_run', description: 'Run a bash command that needs a saved secret (an API key, a token, a password) without ever seeing it: give each secret an environment variable name in secrets [{env, credentialId, field?}] and write "$NAME" in the command, e.g. curl --oauth2-bearer "$OPENAI_API_KEY" https://api.openai.com/v1/models. name and description are required and are what the person reads on the card, who may not read commands: write both in their language, in plain words without jargon. name: what this run is for, a few words. description: one or two sentences on what the command does with the secret and where it goes. credentialId comes from password_credentials; field names which value when the credential has several. cwd: the absolute directory to run in. The person approves every run on a card above the composer, so this returns pending: end your turn or continue other work, and the exit code and output arrive later as a delivery, with the secret values shown as ••••. The values exist only as variables of that one command; what it leaves running in its process group is stopped when it ends (a process that leaves the group, as setsid does, is not). Only in a chat session the person runs in Full access, and only with an engine whose own sandbox Gugu can see is off (Codex, Claude Code, OpenCode, MiMo Code, DeepSeek Harness): the command runs outside both. Not on Windows or a Gugu server.',
    schema: runArguments }, async args => {
      try { return result(await passwordBetaAgentPort().run(context(), runArguments.parse(args))) }
      catch (error) { return result({ retry: false, ...passwordToolFailure(error) }) }
    }, track)
}
