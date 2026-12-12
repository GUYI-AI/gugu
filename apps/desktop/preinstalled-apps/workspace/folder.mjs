/* global gugu */ // An App program's gugu: the page's, for the page's own verbs (guide apps/agents).
// The Files App's tools for an agent's chat files (moved into the App 2026-10-11): list, edit (rename / move), delete,
// rules (a chat folder's own restrictions, read and replaced). A
// file's bytes come and go through the host alone: download_file saves one here, file_put puts one there — new, or a
// downloaded file's replacement — and message_send's file_path sends one.
// Every one acts as the agent that calls it: a chat it hands (`gugu-chat`) or a file it hands (`gugu-file`) is checked as
// that agent at the gateway, and what the tool reads and writes there is the agent's, by its own membership.
// Only the public API: gugu.files, and Node's own modules for the files on this computer.
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { formatMcpTimestamp } from './tool-timestamp.mjs'

const CHAT = {
  type: 'string',
  format: 'gugu-chat',
  description: 'The source group or private chat whose folder it is. A topic address uses its source folder. Use the delivery chat=, <project_group>\'s chat_id, or the number people see.',
}
/** A file (or a subfolder) of a chat's folder, in every tool: its gugu-file:// link, as list gives it. */
const FILE = { type: 'string', format: 'gugu-file', description: 'A file or subfolder of a chat\'s folder: its gugu-file:// link, as list gives it.' }
/** At most this many files in one call (files): its answer and its time stay bounded; more go in batches. */
const MANY = 200
const FILES = { type: 'array', items: FILE, maxItems: MANY, description: `Several files instead of file, at most ${MANY} a call, one after another: the first refusal stops the rest.` }
/** file or files, one of them: what to work on (the gateway hands each as its id). */
function filesOf(file, files) {
  if ((file === undefined) === (files === undefined)) throw new Error('give file (one) or files (several), one of them')
  if (files === undefined) return [file]
  if (!Array.isArray(files) || files.length === 0) throw new Error('files is a list of gugu-file:// links, at least one')
  if (files.length > MANY) throw new Error(`files takes at most ${MANY} a call; give the rest in another call`)
  return files
}
/** One file after another until one is refused: how many went, and where it stopped (the ones after it were not tried). */
async function oneByOne(ids, work) {
  for (const [done, id] of ids.entries()) {
    try {
      await work(id)
    } catch (error) {
      return { done, stopped_at: { file: await linkOfId(id), error: error.message } }
    }
  }
  return { done: ids.length }
}
/** 子文件夹: a folder of a chat's folder, as every tool takes it (file_put and message_send too): its path from the top. */
const FOLDER = {
  type: 'string',
  description: 'A folder in the chat\'s folder: its path from the top, / between folders (合同/2026; "" the top).',
}

/**
 * chat_id as gugu.files takes it, for every tool that takes one: text, as the gateway hands it — the number people see sent
 * as a JSON number is made text there, where the chat is checked as the agent (extension-gateway handedText), never here.
 * Anything else is refused before the folder is asked, saying what chat_id takes (A/B 10-12: the runtime's "Say where:
 * { chat: id } …" said nothing about chat_id).
 */
function chatOf(chatId) {
  if (typeof chatId === 'string' && chatId) return chatId
  throw new Error(`chat_id is a chat's id or the number people see (its 咕咕号), not ${typeof chatId === 'number' ? chatId : JSON.stringify(chatId)}`)
}

/** A file's link, handed over whole (never assembled by the agent): what every file tool takes, and what a message names. */
const linkOfId = (id) => gugu.linkTo({ kind: 'file', file: id })
const fileOf = async (entry) => ({ file: await linkOfId(entry.id) })
const byOf = (entry) => (entry.createdBy?.id ? { id: entry.createdBy.id, name: entry.createdBy.name, kind: entry.createdBy.kind } : null)
const rowOf = (timeZone) => async (entry) => ({
  ...await fileOf(entry),
  name: entry.name,
  path: entry.path,
  type: entry.type,
  size: entry.size,
  ...(entry.readOnly ? { read_only: true } : {}),
  by: byOf(entry),
  created_at: formatMcpTimestamp(entry.createdAt, timeZone),
  updated_at: formatMcpTimestamp(entry.updatedAt, timeZone),
  metadata: entry.metadata ?? {},
})

const SAVE_ALL = 'For all matches, set save: true and omit rows.'
/** `rows`: "20" is the first 20, "21-40" rows 21 to 40; default the first 20. */
function windowOf(rows) {
  const spec = String(rows ?? '20').trim()
  const range = /^(\d+)(?:-(\d+))?$/.exec(spec)
  if (!range) throw new Error(`rows takes "20" or "21-40", not ${JSON.stringify(spec)}. ${SAVE_ALL}`)
  const from = range[2] === undefined ? 1 : Number(range[1])
  const to = range[2] === undefined ? Number(range[1]) : Number(range[2])
  if (from < 1 || to < from) throw new Error(`rows ${spec} is no window: count from 1, the end not before the start`)
  return { from, to }
}

/** What the folder said, in the words an agent acts on; anything else as it was said. */
function said(error, file) {
  // A folder rule refused it: the folder already said which statement; where the rules are read goes with it.
  if (error?.detail?.reason === 'folder-rule') return new Error(`${error.message} — workspace__rules reads them.`)
  if (error?.code === 'not-found') return new Error(`no file ${file} in a chat you are in: list shows what is there`)
  const reason = error?.detail?.reason
  // 子文件夹: a folder is listed, never read or changed as a file.
  if (error?.code === 'invalid' && reason === 'folder') return new Error(`${file} is a folder: list it (folder: its path) to see what is in it`)
  return error
}

/** list's saved rows on this computer: one folder per agent, never one every caller shares. */
function agentFolder(agent, what) {
  const who = String(agent ?? '').replace(/^user:/, '')
  if (!/^[A-Za-z0-9-]+$/.test(who)) throw new Error(`${what}: only an agent saves into a folder of its own on this computer, and this call names no agent`)
  return join(tmpdir(), 'gugu-workspace', who)
}
export const list = {
  description:
    'Chat files (聊天文件 in the Files App), shared by a source group or private chat, newest first: file (its gugu-file:// link: what download_file saves on this computer, message_send sends and every file tool takes), name, path (from the top: 合同/2026/甲方.pdf), type (folder for a subfolder), size, read_only (only on a file that refuses every change), who made it, when first put there (created_at), and when last modified (updated_at), in the owner’s local time zone; the header counts its text files, stored files and folders. folder lists only what is directly in that folder.',
  inputSchema: {
    type: 'object',
    required: ['chat_id'],
    properties: {
      chat_id: CHAT,
      folder: { ...FOLDER, description: 'Only what is directly in this folder: its path from the top, / between folders (合同/2026; "" the top). Left out: everything, every folder included.' },
      name: { type: 'string', description: 'Only files whose name contains this.' },
      kind: {
        type: 'string',
        enum: ['document', 'file', 'folder'],
        description: 'document = a text or JSON file; file = stored bytes (an image, a PDF, a .pptx…); folder = a subfolder.',
      },
      rows: { type: 'string', description: `"20" for the first 20 (default), "21-40" for the next. ${SAVE_ALL}` },
      save: { type: 'boolean', description: 'Save every row that matches (no rows window) as JSON on this computer and answer with its path and count: pick files there (by, updated_at, path) for files.' },
    },
  },
  annotations: { readOnlyHint: true },
  async run({ chat_id: given, folder, name, kind, rows, save }, { agent, ownerTimeZone } = {}) {
    const chat_id = chatOf(given)
    const window = windowOf(rows)
    if (folder !== undefined && typeof folder !== 'string') throw new Error('folder is a folder\'s path from the top (合同/2026); "" the top')
    const all = await gugu.files.list(folder === undefined ? { chat: chat_id } : { chat: chat_id, folder })
    const kindOf = (entry) => (entry.type === 'folder' ? 'folder' : entry.type === 'binary' ? 'file' : 'document')
    const wanted = all.filter(
      (entry) =>
        (!name || entry.name.toLowerCase().includes(String(name).toLowerCase())) &&
        (!kind || kind === kindOf(entry)),
    )
    if (save === true) {
      const dir = join(agentFolder(agent, 'list'), chat_id)
      await mkdir(dir, { recursive: true })
      const path = join(dir, 'list.json')
      await writeFile(path, JSON.stringify(await Promise.all(wanted.map(rowOf(ownerTimeZone)))))
      return { chat_id, total: wanted.length, saved_to: path }
    }
    const shown = wanted.slice(window.from - 1, window.to)
    const size = window.to - window.from + 1
    return {
      chat_id,
      ...(folder === undefined ? {} : { folder }),
      documents: all.filter((entry) => kindOf(entry) === 'document').length,
      files: all.filter((entry) => kindOf(entry) === 'file').length,
      folders: all.filter((entry) => kindOf(entry) === 'folder').length,
      total: wanted.length,
      rows: shown.length ? `${window.from}-${window.from + shown.length - 1}` : null,
      next: window.to < wanted.length ? `${window.to + 1}-${window.to + size}` : null,
      items: await Promise.all(shown.map(rowOf(ownerTimeZone))),
    }
  },
}

export const edit = {
  description:
    'Rename or move a file of a chat\'s folder, a folder too, with all in it: name renames it (its new name alone); folder moves it into that folder, keeping its name unless name is given too. files with folder moves several, stopping at the first refusal: moved counts them, stopped_at says which and why. Its content changes through file_put: download it (download_file), change your copy, put it back with its file and stamp.',
  inputSchema: {
    type: 'object',
    properties: {
      file: FILE,
      files: FILES,
      name: { type: 'string', description: 'The new name, only the name (no /).' },
      folder: { ...FOLDER, description: 'Where it moves to: a path from the top, / between folders (合同/2026; "" the top), made when it is not there. Left out: it stays where it is.' },
    },
  },
  async run({ file, files, name, folder, ...rest }) {
    if (['old', 'new', 'path'].some((key) => key in rest)) {
      throw new Error('edit renames and moves only. To change what is in a file: download_file, change your copy, then file_put it back with the file and stamp download_file gives')
    }
    if ('read_only' in rest) throw new Error('read_only is fixed when a file is made and never changes. For a writable copy of a read-only file: download_file, then file_put your copy as a new file')
    const ids = filesOf(file, files)
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) throw new Error('name must not be empty')
    if (typeof name === 'string' && name.includes('/')) throw new Error('name is the new name alone; where it goes is folder (合同/2026, "" the top)')
    if (folder !== undefined && typeof folder !== 'string') throw new Error('folder is a path from the top (合同/2026); "" the top')
    if (name === undefined && folder === undefined) throw new Error('give name (rename), folder (move), or both')
    if (files !== undefined && (name !== undefined || folder === undefined)) throw new Error('files goes with folder alone: the folder they all move into')
    const wanted = name?.trim()
    const taken = async (error, id) => {
      if (error?.code === 'name-taken') return new Error(`${wanted ?? 'that name'}: that folder already has a file of that name (case not counted) — pick another name`)
      return said(error, await linkOfId(id))
    }
    const moveTo = (id) => gugu.files.move({ id }, { folder: folder.trim().replace(/^\/+|\/+$/g, ''), ...(wanted ? { name: wanted } : {}) }).catch(async (error) => {
      throw await taken(error, id)
    })
    if (files !== undefined) {
      const { done, ...stopped } = await oneByOne(ids, moveTo)
      return { moved: done, ...stopped }
    }
    if (folder !== undefined) {
      const moved = await moveTo(file)
      return { moved: { ...await fileOf(moved), name: moved.name, path: moved.path } }
    }
    const renamed = await gugu.files.rename({ id: file }, wanted).catch(async (error) => {
      throw await taken(error, file)
    })
    return { renamed: { ...await fileOf(renamed), name: renamed.name, path: renamed.path } }
  },
}

export const rules = {
  description:
    'A chat folder\'s rules: read them, or with `rules` replace them — what may not be created, renamed, moved or deleted where in that folder. '
    + 'A write a rule refuses says which statement refused it. Rules are text, a list of blocks:\n'
    + 'match "/contracts/**" {\n'
    + '  deny create, rename if kind != "folder" && !name.matches(r"^[0-9]{8}-.+\\.pdf$") : "Name contracts 20261204-title.pdf"\n'
    + '  deny delete unless actor.role in ["owner", "admin"]\n'
    + '}\n'
    + 'match "<path>": "/a" is that entry itself, "/a/*" what is directly in it, "/a/**" everything below it, "/**" the whole folder; names match in any case. '
    + 'A statement is deny <operations> [if <condition> | unless <condition>] [: "<what people are told>"]. '
    + 'Operations, seen from the block\'s path: create (made, uploaded, copied or moved in), delete (deleted or moved out), rename, move (to another folder inside it). '
    + 'Statements only refuse, in no order: a write goes through when none refuses it. They bind everyone, the owner too — write an exception as a condition. '
    + 'Conditions (a CEL subset) use name, path, ext (lower case, no dot), kind (file | document | folder), size, old.name, old.path, '
    + 'actor.kind (human | agent | system), actor.role (owner | admin | member), actor.id, actor.is_creator; && || ! == != < <= > >= and x in ["a", "b"]; '
    + 'text has .matches(r"regex") .startsWith() .endsWith() .contains() .size(). A regex is a raw string r"...", without back-references, look-around or \\b. '
    + 'Folders are entries too: exempt them (kind != "folder") from a rule about file names. Files sent in messages land in /附件 and are checked like any other. '
    + 'What is already in the folder is left as it is; rules are checked when something is done. '
    + 'A group\'s owner and admins change its rules, either side of a private chat changes that chat\'s; every member reads them. # starts a comment.',
  inputSchema: {
    type: 'object',
    required: ['chat_id'],
    properties: {
      chat_id: CHAT,
      rules: { type: 'string', description: 'The whole new text: it replaces the rules there are. "" ends them. Left out: the rules are only read.' },
      revision: { type: 'integer', description: 'With rules: the revision you read them at. If someone changed them since, nothing is saved and you read again. Left out: whatever is there is replaced.' },
    },
  },
  async run({ chat_id: given, rules: next, revision }) {
    const chat = chatOf(given)
    if (next !== undefined && typeof next !== 'string') throw new Error('rules is the whole text of the rules; "" ends them')
    if (next === undefined && revision !== undefined) throw new Error('revision goes with rules: the text to save')
    const now = next === undefined
      ? await gugu.files.rules({ chat })
      : await gugu.files.setRules({ chat }, next, revision === undefined ? {} : { revision }).catch((error) => {
        if (error?.code === 'content-changed') throw new Error('the rules changed since that revision, and nothing was saved: read them again (leave rules out), then save your change on what is there now')
        throw error
      })
    return { chat_id: now.chat, ...(next === undefined ? {} : { saved: true }), rules: now.rules, revision: now.revision, can_edit: now.canEdit, updated_at: now.updatedAt }
  },
}

const remove = {
  description:
    'Delete a file from a chat\'s folder — or a subfolder with everything in it. Only whoever made them (you, or your owner) can; a folder holding something you cannot delete is left as it is. files deletes several: if any of them may not be deleted, none is, and the answer names those.',
  inputSchema: { type: 'object', properties: { file: FILE, files: FILES } },
  async run({ file, files }) {
    const ids = filesOf(file, files)
    const gone = (id) => gugu.files.remove({ id }).catch(async (error) => {
      throw said(error, await linkOfId(id))
    })
    if (files === undefined) {
      await gone(file)
      return { deleted: await linkOfId(file) }
    }
    // Asked for all of them at once first (the database's rule, the one its delete keeps): one refused, none deleted.
    const may = await gugu.files.canDelete(ids.map((id) => ({ id })))
    const refused = ids.filter((_, at) => !may[at])
    if (refused.length) throw new Error(`nothing was deleted: you may not delete ${(await Promise.all(refused.map(linkOfId))).join(', ')} (not in a chat you are in, or made by someone else; a folder, by what is in it)`)
    const { done, ...stopped } = await oneByOne(ids, gone)
    return { deleted: done, ...stopped }
  },
}
export { remove as delete }
