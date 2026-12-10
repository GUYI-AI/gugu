import { requireAgentFileAccess } from '@gugu/core/local/state/agentFileBoundary'
// app_* 在宿主这一侧的前后处理(App 体检 10-17 #15 第二步):主进程看到动作之前,宿主以这个 agent 的身份读卡片、
// 判 chat / item;装完、打包之后,把卡片发进群、造数据文件并检测;`device` 指另一台机器时整趟交给那一台。
// 从 acp-engine-utils.ts 搬来 —— 它们用的是宿主的社交上下文(gugu-im-server),所以留在宿主这个包里,❌ 进会话页的 core/apps。
import { groupFileLink, parseGroupFileLink, parseGuguLink } from '@gugu/core/shared/ui/guguLink'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { REMOTE_WORKSPACE_CHUNK_BYTES } from '@gugu/session-core/session-record/contract'
import { readTypedIdLenient } from '@gugu/core/shared/typedId.mjs'
import type { GuguMcpContext } from '../acp-engine-utils'
// @ts-expect-error -- the MCP tool implementation is an untyped ESM module.
import { appAttachmentOf, appCheckScopeOf, widgetCheckScopeOf, groupDataFileOf, sendAppCardOf } from './gugu-im-server.mjs'
import { appCheckTargetError } from '../../src/session/shared/extensions/app-tool-args'
import { APP_TOOL_DEFS, isAppCheckAvailable } from './gugu-app-tool'
import { FOLDER_PACKAGE_MAX_BYTES, INSTALLED_NOT_SHOWN_NOTE } from '../../src/session/shared/extensions/host-actions'
import { typedFileName } from '../../src/session/shared/extensions/app-runtime-protocol'
import { appDataFolder, claimTakes } from '../../src/session/shared/extensions/file-openers'
import { installAgreedOn, InstallRefusedError } from '../../src/session/shared/extensions/install-agreed-on'
import { sessionpageSessionOfGrantKey } from '../stable-mcp-persistence'
import { runHumanToolAction } from '../sessionpage/host-api/app-tool-host'

/** Run an App action on its target machine, resolving attachments and sharing cards as the caller. */
export async function runAppAction(
  action: unknown,
  context: GuguMcpContext,
  run: (action: unknown, signal?: AbortSignal) => Promise<unknown>,
  runSession: ((action: unknown, signal?: AbortSignal) => Promise<unknown>) | undefined,
  signal?: AbortSignal,
): Promise<unknown> {
  const perform = (lifetime?: AbortSignal) => dispatchAppAction(action, context,
    ready => run(ready, lifetime), runSession ? ready => runSession(ready, lifetime) : undefined)
  const sessionId = context.grantKey ? sessionpageSessionOfGrantKey(context.grantKey) : null
  const name = APP_TOOL_DEFS.find(def => def.action === (action as { action?: string }).action)?.name
  if (!sessionId || !name) return perform(signal)
  return runHumanToolAction(sessionId, name as `app_${string}`, signal, perform)
}

/** The original local/remote workflow continues after its caller receives pending. */
async function dispatchAppAction(
  action: unknown,
  context: GuguMcpContext,
  run: RunAppTool,
  runSession: RunAppTool | undefined,
): Promise<unknown> {
  if ((action as { action?: string }).action === 'manage') return manageResource(action as Record<string, unknown>, context, run, runSession)
  const elsewhere = await installedElsewhere(action, context, run, runSession)
  if (elsewhere !== null) return elsewhere
  // This machine named as device: main's action schema reads no device, so the usual install.
  return withPackedCardSent(await withMessageAttachment(action, context), context, run)
}

/** Existing-device operations carry no archive; confirmation returns to the initiating session. */
async function manageResource(action: Record<string, unknown>, context: GuguMcpContext, run: RunAppTool, runSession: RunAppTool | undefined) {
  const target = typeof action.url === 'string' ? parseGuguLink(action.url) : null
  if (target?.kind !== 'app-detail') throw new Error('app_manage: pass an App resource URL, not a folder or an App content link')
  if (!target.deviceId) return run(action)
  if (!runSession || context.kind !== 'social' || context.forkOf !== undefined) throw new Error('app_manage: this device URL needs a session with a Gugu identity that can reach your registered devices')
  const machines = await runSession({ action: 'devices' }) as Array<{ device_id: string; label?: string; this_machine?: boolean }>
  const machine = machines.find((row) => row.device_id === target.deviceId)
  if (!machine) throw new Error(`app_manage: device ${target.deviceId} is not registered to your account; obtain a fresh App URL from the intended device`)
  if (machine.this_machine) return run(action)
  const invoke = (consent?: unknown) => runSession({ ...action, action: 'app_manage', device: target.deviceId, ...(consent ? { consent } : {}) })
  if (!action.operation || action.operation === 'read') return invoke()
  const done = await agreeOnMachine(invoke, run, machine.label ?? target.deviceId)
  return done && 'declined' in done ? { installed: false, removed: false, outcome: done.declined, device_id: target.deviceId } : { ...done, device_id: target.deviceId }
}

/** #6646 Install the message attachment. F5 Only check files the agent may read in a chat it belongs to. */
async function withMessageAttachment(action: unknown, context: GuguMcpContext): Promise<unknown> {
  const { action: name, file, chat_id: chatId } = action as {
    action?: unknown; file?: unknown; chat_id?: unknown
  }
  if (name === 'check') {
    // The tab's chat file, as every tool names a file: its link. What runs the page takes its id.
    const itemId = file === undefined ? undefined : fileLinkId('app_check', file)
    const args = action as Parameters<typeof appCheckTargetError>[0]
    const error = appCheckTargetError(args)
    if (error) throw new Error(error)
    const target = args.message_id ?? args.widget_id
    if (target !== undefined) return widgetCheckAction(action, args, target, context)
    if (chatId !== undefined || itemId !== undefined) {
      if (context.kind !== 'social' || context.forkOf !== undefined) {
        throw new Error('app_check: chat_id and file need a session with a Gugu identity; leave them out to check the tab on its own')
      }
      const { file: _file, ...rest } = action as Record<string, unknown>
      const scope = await appCheckScopeOf(context, { chatId, itemId })
      return { ...rest, chat_id: scope.chatId, ...(scope.itemId ? { item_id: scope.itemId } : {}) }
    }
    return action
  }
  if (name !== 'install' || file === undefined) return action
  if (context.kind !== 'social' || context.forkOf !== undefined) {
    throw new Error('app_install: file needs a session with a Gugu identity; pass source_dir instead')
  }
  return { action: 'install_attachment', ...(await appAttachmentOf(context, file)) }
}

async function widgetCheckAction(
  action: unknown, args: Parameters<typeof appCheckTargetError>[0], target: unknown, context: GuguMcpContext,
) {
  if (context.kind !== 'social' || context.forkOf !== undefined) throw new Error('app_check: widget messages need a session with a Gugu identity')
  const id = readTypedIdLenient('msg', target) ?? target
  const scope = await widgetCheckScopeOf(context, args.message_id !== undefined ? { messageId: id } : { widgetId: id })
  if (args.tab_kind !== undefined && args.tab_kind !== scope.tabKind) throw new Error(`app_check: this widget uses ${scope.tabKind}, not ${args.tab_kind}`)
  const { message_id: _message, widget_id: _widget, ...rest } = action as Record<string, unknown>
  return { ...rest, tab_kind: scope.tabKind, chat_id: scope.chatId, widget: scope.widget }
}

/**
 * L4 10-02 and #6646: the target device checks the package. Read cards as the calling agent.
 * #7290 Stream a local folder over the device link without intermediate storage. D-31 Ask in this session
 * and install only the approved bytes on the target. Local targets use the usual install.
 */
async function installedElsewhere(
  action: unknown,
  context: GuguMcpContext,
  run: RunAppTool,
  runSession: RunAppTool | undefined,
): Promise<unknown> {
  const { device, ...rest } = action as { device?: unknown } & Record<string, unknown>
  if (typeof device !== 'string') return null
  if (!runSession) throw new Error('app_install: device needs a session that reaches your other machines; leave it out to install here')
  const machines = await runSession({ action: 'devices' }) as Array<{ device_id?: string; label?: string; this_machine?: boolean }>
  if (machines.some((row) => row.device_id === device && row.this_machine === true)) return null
  const machine = machines.find((row) => row.device_id === device)?.label ?? device
  if (context.kind !== 'social' || context.forkOf !== undefined) {
    throw new Error('app_install: device needs a session with a Gugu identity — the package goes to that machine as this agent')
  }
  const ready = await withMessageAttachment(rest, context) as { action: string; message_id?: string; source_dir?: string }
  // #7290 The target installs the folder as the signed-in publisher using the exact bytes hashed here. Cards travel by message id.
  const packed = ready.action === 'install_attachment' ? null : await run({ action: 'pack', source_dir: ready.source_dir }) as Packed
  const upload = packed ? await sendPackage(packed, (part) => runSession({ action: 'app_install', device, package_part: part })) : null
  const { action: _install, source_dir: _folder, ...card } = ready
  const there = { ...card, ...(packed && upload ? { package_upload: upload, package_digest: packed.sha256 } : {}), action: 'app_install', device }
  // Ask in this session and install only the approved bytes on the target.
  try {
    const done = await agreeOnMachine((consent) => runSession({ ...there, consent }), run, machine)
    if (done && 'declined' in done) return { installed: false, outcome: done.declined, device_id: device }
    return { ...done, device_id: device }
  } catch (error) {
    // E-05 there is that machine's answer, said to the agent as it is — not a failed call.
    if (error instanceof InstallRefusedError) return { ...error.refusal, device_id: device }
    throw error
  }
}

type Handed = { outcome?: string; ask?: { manifestDigest: string } & Record<string, unknown>; asks?: boolean }

function agreeOnMachine(invoke: (consent: unknown) => Promise<unknown>, run: RunAppTool, machine: string) {
  return installAgreedOn(async (consent) => ({ success: true, data: await invoke(consent) as Handed }), async (handed) => {
    const digest = handed.ask!.manifestDigest
    if (handed.asks === false) return { digest }
    const answer = await run({ action: 'ask_install', request: { ...handed.ask, machine } }) as { outcome: string }
    return answer.outcome === 'confirmed' ? { digest } : { declined: answer.outcome }
  })
}

/** #7290 A package app_pack made, sent to another machine in order, part by part (the chunks a remote save uses): its upload id. */
async function sendPackage(packed: Packed, send: (part: Record<string, unknown>) => Promise<unknown>): Promise<string> {
  const bytes = await readFile(await requireAgentFileAccess(packed.file_path))
  if (bytes.byteLength > FOLDER_PACKAGE_MAX_BYTES) {
    throw new Error(`app_install: the App package is ${bytes.byteLength} bytes; one goes to another machine up to ${FOLDER_PACKAGE_MAX_BYTES}`)
  }
  const uploadId = randomUUID()
  let offset = 0
  do {
    const part = bytes.subarray(offset, offset + REMOTE_WORKSPACE_CHUNK_BYTES)
    await send({ upload_id: uploadId, offset, total: bytes.byteLength, final: offset + part.length >= bytes.byteLength, data: part.toString('base64') })
    offset += part.length
  } while (offset < bytes.byteLength)
  return uploadId
}

/** F15 With chat_id, pack and send as this agent in one call. Without it, return main’s original answer. */
async function withPackedCardSent(
  action: unknown,
  context: GuguMcpContext,
  run: RunAppTool,
): Promise<unknown> {
  const { action: name, chat_id: chatId, source_dir: sourceDir, market, app } = action as { action?: unknown; chat_id?: unknown; source_dir?: unknown; market?: unknown; app?: unknown }
  if ((name !== 'pack' && name !== 'install') || chatId === undefined) return run(action)
  const tool = `app_${name}`
  if (context.kind !== 'social' || context.forkOf !== undefined) {
    throw new Error(`${tool}: chat_id needs a session with a Gugu identity; leave it out, then app_pack and send the file with message_send (file_path)`)
  }
  const share = createCardSharer(context, chatId, sourceDir, run)
  // L7-d: an agent once asked its own owner to install a card for an App already on their computer.
  const ownerHasIt = 'Your owner does not need the card: app_install already put it on their computer, the one you run on.'
  if (name === 'pack') {
    const { packed, message_id, note } = await share(await run(action) as Packed, async () => await run(action) as Packed)
    return {
      ...packed,
      ...(message_id ? { message_id } : {}),
      next: note ?? `It is in the chat as an App card: the others there install it from the card, or when they open one of its files. ${ownerHasIt}`,
    }
  }
  return shareInstalledApp(action, { chatId, sourceDir, market, app }, context, run, share)
}

type CardShareResult = { packed: Packed; message_id: string | undefined; note: string | null }
type RunAppTool = (action: unknown) => Promise<unknown>

function createCardSharer(context: GuguMcpContext, chatId: unknown, sourceDir: unknown, run: RunAppTool) {
  // F31 Return a bare message id. Typing twice rejected the answer after the card was already sent.
  // F107 An unchanged card is reused. Different bytes bump the source manifest by one patch and repack.
  // The market owns its own versions, so a marketplace App has no repack callback.
  // ❗ After a side effect, report a later card failure in the result. A failed call implies nothing happened
  // and the agent retries the side effect (L6 S8: four identical cards).
  return async (packed: Packed, again: (() => Promise<Packed>) | null): Promise<CardShareResult> => {
    const send = (archive: Packed) => sendAppCardOf(context, {
      chatId, filePath: archive.file_path, fileName: archive.file_name, sha256: archive.sha256,
    }) as Promise<{ messageId: string; alreadyThere: boolean; differs: boolean | null }>
    let card: Awaited<ReturnType<typeof send>>
    let archive = packed
    let raised: string | null = null
    // Report the version change first, even if resending the card fails (L3).
    const up = () => raised
      ? `The chat had a card of ${packed.file_name} with other contents, so the version went up to ${raised} (manifest.json says so now). `
      : ''
    try {
      card = await send(packed)
      if (card.alreadyThere && card.differs === true && again) {
        raised = (await run({ action: 'bump', source_dir: sourceDir }) as { version: string }).version
        archive = await again()
        card = await send(archive)
      }
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      return { packed: archive, message_id: undefined, note: `${up()}The card was not sent (${why}); nothing went into the chat.` }
    }
    const note = !card.alreadyThere
      ? (raised ? `${up()}That version's card was sent.` : null)
      : card.differs === null
        ? `${up()}Already in the chat: it has a card of ${archive.file_name} (message_id); its contents could not be compared, so nothing new was sent.`
        : card.differs
          ? `${up()}The chat has a card of ${archive.file_name} (message_id) with other contents too, so nothing new was sent.`
          : `${up()}Already in the chat: it has this version's card (message_id), so nothing new was sent.`
    return { packed: archive, message_id: card.messageId, note }
  }
}

async function shareInstalledApp(
  action: unknown,
  { chatId, sourceDir, market, app }: { chatId: unknown; sourceDir: unknown; market: unknown; app: unknown },
  context: GuguMcpContext,
  run: RunAppTool,
  share: ReturnType<typeof createCardSharer>,
) {
  // A market App with no data file to prepare: its card goes into the chat before the install waits on the person.
  if (market !== undefined && (action as { data?: InstallData }).data === undefined) return requestMarketAppInChat(action, market, run, share)
  const installed = await run(action) as InstallAnswer
  if (installed.installed !== true) return installed
  // 主人 10-05「私聊也是得有面板的」: private chats use the same data-file and card sequence.
  // F40 Prepare the file, check it, then share the card in one call (S2 needed 8 model round trips).
  // A failed check keeps the chat from receiving an App that cannot open its data.
  const { data } = action as { data?: InstallData }
  const prepared = data ? await groupDataFile(installed, data, chatId, context, run) : null
  // F52 Keep main’s warning first when the window has yet to take up the install.
  const lead = installed.window === 'not-confirmed' ? `${INSTALLED_NOT_SHOWN_NOTE} ` : ''
  if (prepared?.refused) {
    return { ...installed, ...prepared.answer, next: `${lead}Installed on your owner's computer, but ${prepared.refused} So the card was not sent.` }
  }
  if (prepared?.check && prepared.check.ok !== true) {
    return {
      ...installed,
      ...prepared.answer,
      next: `${lead}Installed on your owner's computer and the data file is ${prepared.answer.data_file?.file}, but the check ` +
        'found problems (check) — so the card was not sent, and the chat does not get an App that fails. Fix them, ' +
        'then app_install again with the same chat_id and data: the data file is kept.',
    }
  }
  // App 市场方案 10-07: marketplace and named installed Apps have no agent-owned folder, so pack the installed copy.
  const installedCopy = market !== undefined || app !== undefined
  const pack = async () => await run(installedCopy ? { action: 'pack_installed', id: installed.id } : { action: 'pack', source_dir: sourceDir }) as Packed
  // F107 The bumped version is installed here too, as quietly as any reinstall asking nothing new.
  let current = installed
  const card = await share(await pack(), installedCopy ? null : async () => {
    current = await run({ action: 'install', source_dir: sourceDir, chat_id: chatId }) as InstallAnswer
    return pack()
  })
  return installedCardAnswer(current, prepared, lead, card)
}

/**
 * `app_install { market, chat_id }`: the card first, then the install. An install that waits on the person (an approval
 * in the agent's session, gone after its deadline) used to put nothing in the chat until it was answered, so a request
 * nobody saw in time left no trace; now the App's card is there for the owner and the others, whatever the answer.
 * The card is the market's own version, packed before anything is installed (`pack_market`); a failed fetch fails the
 * call with nothing sent and nothing installed.
 */
async function requestMarketAppInChat(action: unknown, market: unknown, run: RunAppTool, share: ReturnType<typeof createCardSharer>) {
  // The market owns its versions: a card of this version with other contents is left as it is (no repack callback).
  const card = await share(await run({ action: 'pack_market', market }) as Packed, null)
  const installed = await run(action) as InstallAnswer
  if (installed.installed === true) {
    const lead = installed.window === 'not-confirmed' ? `${INSTALLED_NOT_SHOWN_NOTE} ` : ''
    return installedCardAnswer(installed, null, lead, card)
  }
  // Not installed (declined, unanswered, withdrawn): said as main said it, with where the card is.
  if (card.message_id === undefined) return { ...installed, ...(card.note ? { next: card.note } : {}) }
  return {
    ...installed,
    message_id: card.message_id,
    next: 'Not installed on your owner\'s computer. Its card is in the chat (message_id): your owner can still install it from the card, '
      + 'and so can the others there, each on their own computer. Do not send the card again.',
  }
}

function installedCardAnswer(
  current: InstallAnswer,
  prepared: Awaited<ReturnType<typeof groupDataFile>> | null,
  lead: string,
  { packed, message_id, note }: CardShareResult,
) {
  // main's next already says the card is in the chat; when it is not (the card could not be sent), it goes.
  const notSent = message_id === undefined
  const cardNext = note === null ? current.next : notSent ? `${lead}${note}` : `${note} ${current.next ?? ''}`.trim()
  const next = prepared?.answer.data_file && !notSent
    ? `${prepared.check ? 'Checked on it: ok. ' : ''}${cardNext ?? ''} Tell the chat, with the data file's link: ${prepared.answer.data_file.file}`.trim()
    : [prepared?.note, cardNext].filter(Boolean).join(' ')
  return { ...current, ...(prepared?.answer ?? {}), ...(message_id ? { message_id } : {}), file_path: packed.file_path, ...(next ? { next } : {}) }
}

/** What main's `pack` answers (and the host sends as a card). */
type Packed = { file_path: string; file_name: string; sha256: string; version?: string }

type InstallAnswer = {
  installed?: boolean
  id?: string
  next?: string
  /** F52 the window has not taken the install in yet (`INSTALLED_NOT_SHOWN_NOTE` opens `next`). */
  window?: 'not-confirmed'
  tabs?: { tab_kind: string; chat_files?: string[]; chat_file?: string }[]
}

/** An App that names its file in a chat (`chatFile`) opens that one there: the data file is that file, by that name, in its
 * `.appdata/<id>` folder. */
const chatFileOf = (tabs: NonNullable<InstallAnswer['tabs']>, appId: string | undefined) => {
  const name = tabs.find((candidate) => candidate.chat_file)?.chat_file
  return name ? { name, folder: appId ? appDataFolder(appId) : undefined } : undefined
}

/** F40 A local file to publish or F102 an existing chat file. */
type InstallData = { file_path: string; file_name?: string } | { file: string }

/** A chat file as every tool names it, its gugu-file:// link: its id. */
function fileLinkId(tool: string, file: unknown): string {
  const link = typeof file === 'string' ? parseGroupFileLink(file.trim()) : null
  if (!link || link.stamp !== undefined) throw new Error(`${tool}: file is a chat file's gugu-file://<id> link, as workspace__list gives it — not ${JSON.stringify(file)}`)
  return link.itemId
}

/**
 * F40 The chat's data file for a just-installed App — named after the file type it claims — and the App checked on
 * it. The install already happened, so nothing here throws: what could not be done is said (`note`), and what makes
 * the card wrong to send (`refused`: data the App cannot open) keeps it back.
 */
async function groupDataFile(
  installed: InstallAnswer,
  data: InstallData,
  chatId: unknown,
  context: GuguMcpContext,
  run: RunAppTool,
): Promise<{
  answer: { data_file?: { file: string; reused: boolean }; check?: unknown; pictures?: unknown }
  check?: { ok?: boolean }
  note?: string
  refused?: string
}> {
  const tabs = (installed.tabs ?? []).filter((candidate) => candidate.chat_files?.length)
  if (tabs.length === 0) return { answer: {}, note: 'data was not used: this App opens no chat files, so there is no data file to make.' }
  let tab = tabs[0]!
  let file: { item: { id: string; chat_id: string; filename?: string; content_type?: string | null }; link: string; reused: boolean }
  if ('file' in data) {
    // F102 Reuse the chat file, as opening it from the chat would, to avoid copying it (S20: 975 KB copied twice).
    // Require a matching claim for the name or suffix and keep the original name.
    try {
      file = await groupDataFileOf(context, { chatId, itemId: fileLinkId('app_install', data.file) })
    } catch (error) {
      return { answer: {}, refused: `its data could not be opened (${error instanceof Error ? error.message : String(error)}).` }
    }
    // Matched as a click in the chat matches it (`typedFileName`): a JSON document titled 「投票」 is `投票.json`.
    const name = typedFileName({ name: file.item.filename ?? '', contentType: file.item.content_type })
    const claiming = tabs.find((candidate) => candidate.chat_files!.some((claim) => claimTakes(claim, name)))
    if (!claiming) {
      const claims = tabs.flatMap((candidate) => candidate.chat_files!).join(', ')
      return {
        answer: { data_file: { file: groupFileLink(file.item.id), reused: true } },
        refused: `this App does not open ${name} in a chat: it claims ${claims}. Claim that file by its name or its ` +
          `suffix — opens_files {"chat":["${name.toLowerCase()}"]} — app_create again, then app_install with ` +
          'the same data; the file keeps its name.',
      }
    }
    tab = claiming
  } else {
    // Its name is its format, the App's claim included: the file on this computer is named for it (poll.vote.json).
    const named = chatFileOf(tabs, installed.id)
    const name = named?.name ?? (data.file_name?.trim() || basename(data.file_path))
    const claiming = tabs.find((candidate) => candidate.chat_files!.some((claim) => claimTakes(claim, name)))
    if (!claiming) {
      const claims = tabs.flatMap((candidate) => candidate.chat_files!).join(', ')
      return { answer: {}, note: `The data file was not made: this App opens ${claims} in a chat, and ${name} is none of them — name the file for it (file_name, or the file itself).` }
    }
    tab = claiming
    try {
      file = await groupDataFileOf(context, { chatId, filePath: data.file_path, fileName: named?.name ?? data.file_name, folder: named?.folder })
    } catch (error) {
      return { answer: {}, note: `The data file was not made (${error instanceof Error ? error.message : String(error)}).` }
    }
  }
  const dataFile = { file: groupFileLink(file.item.id), reused: file.reused }
  if (!isAppCheckAvailable()) return { answer: { data_file: dataFile } }
  try {
    const { next: _next, pictures, ...check } = await run({ action: 'check', tab_kind: tab.tab_kind, chat_id: file.item.chat_id, item_id: file.item.id }) as { ok?: boolean; next?: string; pictures?: unknown }
    // Return pictures at top level so the tool registrar renders images instead of putting base64 in the agent’s context.
    return { answer: { data_file: dataFile, check, ...(pictures ? { pictures } : {}) }, check }
  } catch (error) {
    return { answer: { data_file: dataFile }, note: `The App was not checked (${error instanceof Error ? error.message : String(error)}).` }
  }
}
