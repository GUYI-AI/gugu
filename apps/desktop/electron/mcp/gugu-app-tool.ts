// app_* 域 —— 会话页 tab 扩展的原子工具(manage / create / pack / install);找 App 是 app_search 的事(gugu-app-search-tool.ts);怎么写扩展在 guide 域(gugu-guide-tool.ts)。
// 与社交域、session 域注册在同一个会话 MCP server 上。单 server 下「域」是架构一等公民(#4191):
// 本文件只有这个域的定义,注册机制在 sessionpage-tool-registrar.ts。
//
// 扩展侧只有两件事:写出来(app_create)和装上去(app_install)。**没有第三件叫
// 「批准权限」** —— product spec 里那条线(agent 可以创建,但不能自己批准权限)靠 install 侧真的
// 拒来守,不靠工具描述里写一句劝告。Refs #2374

import type { GuguMcpRequestTracker } from '../gugu-mcp-host'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import {
  registerSessionpageTools,
  type SessionDispatcher,
  type SessionpageToolDef,
} from './sessionpage-tool-registrar'
import { APP_RUNTIME_GLUE_MODULE } from '../../src/session/shared/extensions/app-runtime-protocol'
import { APP_CREATE_ARGS, APP_INSTALL_ARGS, APP_PACK_ARGS, APP_MANAGE_ARGS } from '../../src/session/shared/extensions/app-tool-args'
import { describeToolFamilies } from './register-gugu-tool.mjs'

export const APP_TOOL_DEFS: readonly SessionpageToolDef[] = [
  {
    name: 'app_manage',
    description: 'Read the App or fork named by its resource URL, on that exact device. operation switch activates the URL variant; remove asks the person, restores upstream first if active, then removes only the fork registration and cache. Original, App data and source are kept. Never uninstall to remove one fork. A market URL without device supports read only.',
    schema: z.object(APP_MANAGE_ARGS).strict(),
    action: 'manage',
  },
  {
    name: 'app_create',
    // S1 (L5: under a minute) The common path whole, and nothing of the rest: the rest of manifest.json goes in
    // `manifest` as manifest.json writes it, checked there by the manifest's own schema — not described twice.
    description: [
      'A chat App (a group, topic or private chat): template "group-json", your whole app.js in files["app.js"]; it looks like gugu by itself — semantic HTML, <gugu-avatar user>, <gugu-icon name> (guide apps/ui). app.js:',
      `  import { f, me, myName, $, $$, html, render } from '${APP_RUNTIME_GLUE_MODULE}'  // gugu's, not in your bundle; me: 'user:<uuid>'`,
      '  f.data.answers[me] = x  // live JSON, spread ok, never cloned; typed together: gugu.text(""), in data {"$text":""}; many adding: a map by id',
      '  f.presence.set(pos)  // per-frame state; the file: events, results (a catch)',
      '  let members = (await gugu.chats.members({ chat: (await gugu.getContext()).chat.id })).members  // { id, name, kind }: pick, never copy; manifest chat:read',
      '  // f.onChange(renderShared): render($("#shared"), html`…`) — inputs of file values too, rows by data-key; drafts, bind.text boxes: #controls',
      '  // wake only the agent it concerns: gugu.dispatch("your move", { to: { chat, member: member.id }, refs: [{ file: f.entry }] }) — state stays in the file; manifest.permissions.capabilities ["chat:relay"]',
      '  // agents follow: a tool in tools.js, run(args, { agent }) — guide apps/agents/follow',
      'Then app_install with chat_id, data (in the chat already: {file}, its link, never a copy). Own pages: manifest.contributes.tabs + files["<name>.html"]; gugu\'s look is in them too: no colours or fonts of your own (guide apps/ui). Text file: gugu.bind.text(textarea, f).',
    ].join('\n'),
    // 这一份就是主进程校验的那一份(app-tool-args.ts)。
    schema: z.object(APP_CREATE_ARGS).strict().refine((args) => args.fork_of !== undefined || (args.id !== undefined && args.name !== undefined), { message: 'app_create: give fork_of to fork an installed App, or id and name for a new App' }),
    action: 'create',
  },
  {
    name: 'app_pack',
    description: 'Only for sharing an App with other people: pack a bundle directory into a .guguext file; it must pass the same checks app_install runs. With chat_id it also goes into that chat as an App card the people there install from, in the same call; without, send the returned file_path with message_send. Installing and testing your own App never needs it — app_install takes the folder, and puts it on your owner\'s computer.',
    schema: z.object(APP_PACK_ARGS).strict(),
    action: 'pack',
  },
  {
    name: 'app_install',
    // 集体记忆对账第 7 条:D-17 重装没新增声明不弹框(extension-agent-actions.ts installPlan 的 asks),说明里补这半句。
    description: 'Install an App on your owner\'s computer (here or with device): source_dir (app_create), a chat\'s .guguext (file, its link), or market; app (installed here) only shares it to a chat.' +
      ' For an App you need on this host in a group or topic, call { market, approval_chat_id: <that chat> } directly. Only your owner can approve. Keep approval and outcome private. Pending means wait. Do not resend on refusal or timeout.' +
      ' For sharing, chat_id posts an installer for others. For a chat App give chat_id and data: one call creates its data file, posts its card and returns the file link. Read any startup or static diagnostics in the install result. New capabilities need consent; same-folder reinstalls with nothing new replace quietly. asked:true means the person agreed here or on the other computer before installation. Switching an App on belongs to the person on their App page; never edit installed files.',
    schema: z.object(APP_INSTALL_ARGS).strict().refine((args) => [args.source_dir, args.file, args.market, args.app].filter((given) => given !== undefined).length === 1, {
      message: 'app_install takes exactly one of source_dir, file, market or app',
    }).refine((args) => args.approval_chat_id === undefined || (args.market !== undefined && args.chat_id === undefined && args.variant === undefined), {
      message: 'app_install: approval_chat_id takes market alone, without a share or device',
    }).refine((args) => args.app === undefined || (args.chat_id !== undefined && args.device === undefined), {
      message: 'app_install: app is installed here already — give chat_id, the chat it goes into',
    }).refine((args) => args.variant === undefined || (args.market !== undefined && args.chat_id === undefined && args.device === undefined), { message: 'variant switches an installed App: use market and variant only' }).refine((args) => args.chat_id === undefined || args.file === undefined, {
      message: 'app_install: chat_id goes with source_dir or market — an App installed from a card is already in that chat',
    }).refine((args) => args.device === undefined || args.market === undefined, {
      // Another machine is asked through the package it is sent (install_attachment's two-step consent); the market has no such step.
      message: 'app_install: device takes source_dir or file — an App from the market installs on the computer you run on',
    }).refine((args) => args.data === undefined || args.chat_id !== undefined, {
      message: 'app_install: data is the data file of a chat — it goes with chat_id',
    }).refine((args) => args.device === undefined || args.chat_id === undefined, {
      message: 'app_install: device installs it on that machine only — the chat gets its card from here: app_install with chat_id, without device',
    }),
    action: 'install',
  },
]

/** 把 app_* 原子工具注册进已有 MCP server，动作交给宿主的扩展分派器。 */
export function registerGuguAppTools(
  server: McpServer,
  runAppAction: SessionDispatcher | undefined,
  track: GuguMcpRequestTracker,
): void {
  describeToolFamilies(server, { app: 'Apps: find installed and market ones, make, install, pack; look after a fork.' })
  registerSessionpageTools(
    server,
    APP_TOOL_DEFS,
    runAppAction,
    (tool) => `${tool} is unavailable for this grant`,
    track,
  )
}
