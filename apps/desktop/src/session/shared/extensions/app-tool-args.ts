// app_* 工具的入参 —— **一份**(App 体检 10-17 #15):给 agent 看的那张(gugu-extension-tool.ts 的工具定义)与
// 真正校验的那张(会话主进程 extension-agent-actions.ts)都从这里取。从前两边各写一份,已经分岔过(id 的 min(1))。
// 有意的差别只有两格:`opens_files` 与 `manifest`。工具这一面原样放行(S1,create 压到 500 token 以内;错的写法由
// 下面那一层说清,extensionCreateOpensFiles.test.ts 守着),主进程那一侧在动作 schema 上换成 `opensFilesSchema` /
// `manifestFragmentSchema` 判 —— 它们的形状对 agent 没有新信息,却会进每条会话的前缀。
//
// 这里只放 agent 亲手传的那几格;宿主自己造的动作(bump / install_attachment / pack_installed / ask_install)
// 只在主进程那一侧。工具面另加的整体约束(app_install 的「恰好一个来源」等)在工具定义上 refine,
// 它们说的是「这几格怎么搭配」,不是「这一格是什么」。
import { z } from 'zod';
import { parseGuguLink } from '@gugu/core/shared/ui/guguLink';
import { variantNameSchema } from './variants';
import { APP_TEMPLATES } from './templates';

/**
 * S1 (create under 500 tokens) The rest of manifest.json as the agent writes it: its own tabs, background, programs,
 * skills, permissions — writing permissions is authoring, `install` asks the person. Read loosely here, only as far as
 * `create` needs (the tabs, to give each its page); the manifest's own schema reads all of it when the bundle is
 * written, so there is one description of its fields, not a second one to drift.
 */
export const manifestFragmentSchema = z
  .object({
    contributes: z.object({ tabs: z.array(z.record(z.string(), z.unknown())).optional() }).passthrough().optional(),
  })
  .passthrough();

export const APP_CREATE_ARGS = {
  // F81 Left out: this computer's App folder (appSourcesRoot), not the working copy.
  target_dir: z.string().min(1).describe('Default: outside the working copy.').optional(),
  fork_of: z.string().min(1).describe('Fork this installed App, at its exact installed source commit; name is the variant name.').optional(),
  id: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  version: z.string().min(1).optional(),
  // F11 A ready-made App (its tab, page and files), or your own tabs in `manifest` — one of the two.
  template: z.enum(APP_TEMPLATES).optional(),
  // F40 Every file but manifest.json, pages included, written in this call; over a template's own.
  files: z.record(z.string().min(1), z.string()).optional(),
  // The App's claim: its first tab's opensFiles, by context (F110: say which — a session's files or a chat's).
  opens_files: z.unknown().describe('As opensFiles: {"chat":[".csv"],"session":[…]}').optional(),
  manifest: z.record(z.string(), z.unknown()).describe('Rest of manifest.json: guide "apps".').optional(),
};

export const APP_PACK_ARGS = {
  source_dir: z.string().min(1).describe('The bundle directory to pack, as you would pass to app_install; a relative path is taken from your working copy.'),
  output_path: z.string().min(1).describe('No need to pass it: the file is written next to the bundle folder and its path comes back. To choose: a folder (made if missing), or a path ending in .guguext.').optional(),
  // The host (acp-engine-utils withPackedCardSent) sends the card; the pack itself does not read it.
  chat_id: z.string().min(1).describe('A chat you are in: the packed App is sent there as an App card, and the answer carries its message_id.').optional(),
};

/**
 * F102 The chat's data file: a file on this computer put in the chat ({file_path}, as file_put puts it — its name is its
 * format, the App's file type included) or a file already in the chat ({file}, its link), opened as it is.
 */
const appInstallDataSchema = z.object({
  file_path: z.string().min(1).describe('A file on this computer, named with the App\'s file type (poll.vote.json); a .json App: an object — text people type in together as {"$text": ""}.').optional(),
  file_name: z.string().min(1).describe('The name it goes in under, if not the file\'s own; an App that names its chat file goes in under that name.').optional(),
  file: z.string().min(1).describe('Instead: a file already in the chat, its gugu-file:// link, opened as it is (claimed by its name or suffix), never copied.').optional(),
}).strict().refine((data) => (data.file === undefined) !== (data.file_path === undefined), {
  message: 'data is {file_path} for a new file, or {file} for one already in the chat',
}).refine((data) => data.file_name === undefined || data.file_path !== undefined, {
  message: 'data.file_name names the file_path it goes with',
}).describe('The chat\'s data file; one already there under that name is kept.');

export const APP_INSTALL_ARGS = {
  variant: variantNameSchema.describe('With market: switch this installed App to a named variant (upstream is the original).').optional(),
  source_dir: z.string().min(1).describe('The App\'s folder, as app_create returned it.').optional(),
  // #6646 The host reads the file and the message that sent it as this agent and installs it as `install_attachment`; it
  // never reaches the plain install.
  file: z.string().min(1).describe('Instead: a chat\'s .guguext, by its file link (gugu-file://<item_id>, or a whisper\'s gugu-chat://<chat_id>/<message_id>).').optional(),
  // App 市场方案 10-07: an App from the market, by its id or a name its card shows.
  market: z.string().min(1).describe('Instead: an App from the market — its id, or the name its card shows; @<version> (khan@0.4.1) for that version.').optional(),
  // 5-minute game rounds 2-3 (10-29): an App installed on this computer — made in another chat, from the market or a card —
  // had no way into a new chat; with chat_id its installed copy goes there, as a market App's does.
  app: z.string().min(1).describe('Instead: an App by its id, installed here or in your owner\'s account (app_search state account); with chat_id it goes into that chat.').optional(),
  // F15 chat_id / F40 data: the host (acp-engine-utils) does the chat's part after the install — the data file, the
  // check on it, the card. The install itself only words `next` with chat_id.
  chat_id: z.string().min(1).describe('A chat you are in; the App goes there as a card.').optional(),
  approval_chat_id: z.string().trim().min(1).describe('With market only, ask your owner privately in this group or topic to install on this host. Sends no installer.').optional(),
  data: appInstallDataSchema.optional(),
  // D-31 Another machine of the owner's: the host asks it (installedElsewhere). device 的写法在 session_spawn 上写一次(上下文工程第一批 P5)。
  device: z.string().min(1).optional(),
};

/** A resource reference selects the installed copy on its registered device, never a local namesake. */
export const APP_MANAGE_ARGS = {
  url: z.string().refine((url) => parseGuguLink(url)?.kind === 'app-detail', { message: 'Use an App resource URL: gugu://app/<id>?device=<id>&variant=<slug>' })
    .describe('The link of an App or a fork, with its device and variant.'),
  operation: z.enum(['read', 'switch', 'remove']).default('read')
    .describe('read: its folder, what it is based on and what is new upstream. switch: that fork runs from now on. remove: after the person agrees, only the fork goes.'),
};
