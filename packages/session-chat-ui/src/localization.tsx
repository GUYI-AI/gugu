/** @jsxImportSource solid-js */
import { createContext, useContext } from 'solid-js';
import type { SupportedLocale } from '@gugu/session-shared/format';

export type ChatTranslationValues = Readonly<Record<string, string | number>>;
export type ChatTranslator = (key: string, values?: ChatTranslationValues) => string;
export type ChatTranslationSubscriber = (listener: () => void) => () => void;

/**
 * transcript 允许使用的翻译键的**权威全集**。
 *
 * 用 `satisfies` 而不是 `: Record<string, string>` 注解：注解会把键类型拓宽成 `string`，
 * 于是 `keyof typeof` 拿不到联合，任何字符串都能冒充翻译键。这正是 #3482 的成因 ——
 * 组件 prop 上一个 `label?: string` 就足以把未翻译的英文送到用户眼前，而类型、lint、测试
 * 全都不会红。
 *
 * ⚠️ 由此派生的 `ChatTranslationKey` **不是新增约束**：`defaultChatTranslator` 对不在这张表里的
 * 键本来就 throw（见下），所以这个联合恰好等于运行时已经在强制的那个集合，
 * 只是把发现时机从运行时提前到编译时。
 */
const fallbackMessages = {
  'metadata.separator': ', ',
  'transcript.activityReceivedOne': "Received {count} message from {names}",
  'transcript.activitySentOne': "Sent {count} message to {names}",
  'transcript.activityGroupSentOne': "Sent {count} message in {names}",
  'transcript.activityMoreGroups': " and others ({count} groups)",
  'transcript.activityMoreDestinations': " and others ({count} destinations)",
  'transcript.activityAgent': "agent",
  'transcript.activityGroup': "group",
  'transcript.activitySeparator': ", ",
  'transcript.activityMore': " and others ({count} agents)",
  'transcript.activityReceived': "Received {count} messages from {names}",
  'transcript.activitySent': "Sent {count} messages to {names}",
  'transcript.activitySending': "Sending to {names}",
  'transcript.activityGroupSent': "Sent {count} messages in {names}",
  'transcript.activityExchanged': "Exchanged {count} messages with {names}",
  'transcript.activityReplyToYou': "Replied to you in {names}",
  'transcript.activityExpand': "Show activity: {summary}",
  'transcript.activityCollapse': "Hide activity: {summary}",

  'transcript.failed': 'Failed',
  'transcript.interrupted': 'Interrupted',
  'transcript.retryPhoneTask': 'Retry',
  'transcript.retryPhoneTaskFailed': 'Could not retry',
  'transcript.error': 'error',
  'transcript.awaitingPermission': 'Awaiting permission',
  // 计划审批卡（#7139）：头的状态词与 Claude 那几种开始方式。
  'transcript.planReview': 'Plan',
  'transcript.planApproved': 'Approved',
  'transcript.planRejected': 'Not approved',
  'transcript.planStart': 'Start — ask before edits',
  'transcript.planStartAuto': 'Start in auto mode',
  'transcript.planStartClearAuto': 'Clear context, then start in auto mode',
  'transcript.planStartBypass': 'Start without permission prompts',
  'transcript.planStartAcceptEdits': 'Start — auto-accept edits',
  'transcript.planStartRestore': 'Start in my previous mode',
  'transcript.planKeepPlanning': 'Keep planning',
  'transcript.planRejectExit': 'Do not start; exit planning',
  'transcript.working': 'Working…',
  'transcript.turnPlaceholder': 'Thinking…',
  // thinking 行头的 5 个状态。`{seconds}` 是已经算好的整秒数——
  // 秒数本身是数据，不是文案，所以计时逻辑留在组件里，这里只管怎么说这句话。
  'transcript.thinking': 'Thinking',
  'transcript.thinkingElapsed': 'Thinking {seconds}s',
  'transcript.thoughtBriefly': 'Thought briefly',
  'transcript.thoughtFor': 'Thought for {seconds}s',
  'transcript.thought': 'Thought',
  // `{name}` 是用户自己的附件文件名——原始数据，不翻译，只被这句话包住。
  'transcript.outputTrimmed': '{chars} characters omitted from this preview; the original record is unchanged.',
  'transcript.viewImage': 'View image: {name}',
  'transcript.viewAttachment': 'Open attachment: {name}',
  'transcript.copy': 'Copy',
  'transcript.copyCode': 'Copy code',
  'transcript.copyMessage': 'Copy message',
  'transcript.showFullText': 'Show all',
  'transcript.collapseFullText': 'Collapse',
  'transcript.copied': 'Copied',
  'transcript.htmlRenderTitle': 'Rendered page',
  'transcript.htmlRenderExpand': 'Expand',
  'transcript.htmlRenderClose': 'Close',
  // 附件卡(#7193):agent 打开给人看的文件 / 网页。`{name}` 是文件名或网址,原样数据。
  'transcript.outputDocument': 'Document',
  'transcript.outputImage': 'Image',
  'transcript.outputWorking': 'Working…',
  'transcript.outputGeneratingImage': 'Generating image…',
  'transcript.outputGeneratingVideo': 'Generating…',
  'transcript.outputVideoQueued': 'Queued',
  'transcript.outputVideoUnavailable': 'Video unavailable',
  'transcript.transcribing': 'Transcribing…',
  'transcript.transcriptionUnavailable': 'Transcript unavailable',
  'transcript.outputReading': 'Loading image…',
  'transcript.outputUnavailableImage': 'Image unavailable',
  'transcript.fileUnavailable': 'File unavailable',
  'transcript.outputPage': 'Web page',
  'transcript.outputWebPreview': 'Web preview',
  'transcript.outputWebsite': 'Website',
  'transcript.outputOpenLabel': 'Open {name}',
  'transcript.outputOpenWith': 'Ways to open {name}',
  'transcript.outputActionOf': '{action}: {name}',
  'transcript.read': 'Read',
  'transcript.edited': 'Edited',
  'transcript.editedFiles': 'Edited {count} files',
  'transcript.expandFiles': 'Show files',
  'transcript.collapseFiles': 'Hide files',

  'transcript.deleted': 'Deleted',
  'transcript.moved': 'Moved',
  'transcript.files': '{count} files',
  'transcript.execute': 'Execute',
  // execute 行的收尾读数。`{code}` / `{signal}` 是数据不是文案，所以格式化留在组件里，
  // 这里只管怎么把这个读数说成一句话。信号那条独立成键，因为被信号杀死与自己退出是
  // 两件事，把 SIGTERM 塞进 "exit {code}" 会读成一个不存在的退出码。
  'transcript.terminalTruncated': 'Terminal output was truncated.',
  'transcript.exitCode': 'exit {code}',
  'transcript.exitSignal': 'signal {signal}',
  'transcript.search': 'Search',
  'transcript.mcp': 'MCP',
  'transcript.fetch': 'Fetch',
  'transcript.subagent': 'Subagent',
  // 列表末尾那一行:还在跑的后台命令 / 子智能体(右上角「摘要」卡去掉之后,它们住在这儿)。
  'transcript.backgroundCommand': 'Background command',
  'transcript.backgroundSource': 'Background',
  'transcript.processStepBackground': 'Moved to background ↓',
  'transcript.subagentLost': 'Lost contact',
  'transcript.backgroundTasks.label': 'Background tasks ({parts})',
  'transcript.backgroundTasks.commandsOne': '{count} command',
  'transcript.backgroundTasks.commands': '{count} commands',
  'transcript.backgroundTasks.subagentsOne': '{count} subagent',
  'transcript.backgroundTasks.subagents': '{count} subagents',
  'transcript.backgroundTasks.stepsOne': '{count} step',
  'transcript.backgroundTasks.steps': '{count} steps',
  'transcript.backgroundTasks.stopCommand': 'Stop this background command',
  'transcript.backgroundTasks.stopSubagent': 'Stop this subagent',
  'transcript.backgroundTasks.dismiss': 'Remove from list (does not stop it)',
  'transcript.backgroundTasks.noSteps': 'No steps yet',
  // 转录里这一行是 tool call 形态:一个动词 + 它干了什么(owner 2026-09-05)。
  'transcript.subagentSpawn': 'Launch subagent',
  'transcript.tool': 'Tool',
  'transcript.background': '{name} (background)',
  'transcript.spawning': 'Spawning',
  'transcript.running': 'Running',
  'transcript.completed': 'Completed',
  'transcript.failedPhase': 'Failed',
  'transcript.turnFailed': 'Failed{reason}',
  'transcript.turnCompleted': 'Completed{reason}',
  'transcript.turnRefused': 'Refused',
  'transcript.turnProcess': 'Process',
  'transcript.thinkingAndExecution': 'Thinking and execution',
  'transcript.sendingToAgent': 'Sending to {agent}',
  'transcript.sendingPrompt': 'Sending',
  'transcript.starting': 'Starting',
  'transcript.restoring': 'Restoring',
  'transcript.connecting': 'Connecting to Gugu model service',
  'transcript.startingStep': '{phase} · {step}',
  'transcript.startWord.prepare': 'preparing',
  'transcript.startWord.engine-check': 'checking engine',
  'transcript.startWord.engine': 'starting engine',
  'transcript.startWord.session': 'opening session',
  'transcript.sending': 'Sending',
  'transcript.waitingToReceive': 'Waiting to be received',
  'transcript.waitingHostOffline': 'Machine offline',
  'transcript.waitingHostNotReady': 'Machine not ready',
  'transcript.waitingSendInterrupted': 'Send interrupted',
  'transcript.waitingAcknowledgement': 'Awaiting acknowledgement',
  'transcript.sendFailed': 'Failed to send',
  'transcript.waitingForEngineChoice': 'Waiting to send · see below',
  'transcript.retrySend': 'Resend',
  'transcript.processStepsOne': '{count} step',
  'transcript.processSteps': '{count} steps',
  'transcript.processEarlierParts': '{count} earlier parts',
  'transcript.processSilent': 'This segment chose not to reply',
  'transcript.turnElapsed': 'Working for {elapsed}',
  'transcript.turnTook': 'Worked for {elapsed}',
  'transcript.turnInterruptedAfter': 'Interrupted after {elapsed}',
  'transcript.turnFailedAfter': 'Failed after {elapsed}',
  // 同一行的两副面孔（#4981 #12）：跑着的时候是这一句 + 微光，落定后是上面那一句。
  // 连续工具调用折成的一句（#4981，owner 2026-09-06）：各类一个短语，单数 / 复数各一键
  // （英文 `1 pattern` / `3 patterns` 不能靠一个模板），用 `join` 串起来。首字母大写由代码做。
  // 跑着的那一句后面接的半句(toolRunNow)。
  'transcript.toolRun.nowRunning': 'running',
  'transcript.toolRun.nowThinking': 'thinking',
  'transcript.toolRun.join': ', ',
  'transcript.toolRun.thinkingOne': '{count} thought',
  'transcript.toolRun.thinking': '{count} thoughts',
  'transcript.step.run': 'Ran',
  'transcript.step.read': 'Read',
  'transcript.step.search': 'Searched',
  'transcript.step.edit': 'Edited',
  'transcript.step.fetch': 'Opened',
  'transcript.toolRun.searchOne': '{count} search',
  'transcript.toolRun.search': '{count} searches',
  'transcript.toolRun.readOne': '{count} file read',
  'transcript.toolRun.read': '{count} files read',
  'transcript.toolRun.editOne': '{count} file edited',
  'transcript.toolRun.edit': '{count} files edited',
  'transcript.toolRun.executeOne': '{count} command',
  'transcript.toolRun.execute': '{count} commands',
  'transcript.toolRun.fetchOne': '{count} page fetched',
  'transcript.toolRun.fetch': '{count} pages fetched',
  'transcript.toolRun.mcpOne': '{count} MCP tool',
  'transcript.toolRun.mcp': '{count} MCP tools',
  'transcript.toolRun.subagentLaunchOne': '{count} subagent',
  'transcript.toolRun.subagentLaunch': '{count} subagents',
  'transcript.toolRun.subagentDoneOne': '{count} subagent finished',
  'transcript.toolRun.subagentDone': '{count} subagents finished',
  'transcript.toolRun.subagentStoppedOne': '{count} subagent stopped',
  'transcript.toolRun.subagentStopped': '{count} subagents stopped',
  'transcript.toolRun.subagentFailedOne': '{count} subagent failed',
  'transcript.toolRun.subagentFailed': '{count} subagents failed',
  'transcript.toolRun.commandDoneOne': '{count} background command finished',
  'transcript.toolRun.commandDone': '{count} background commands finished',
  'transcript.toolRun.commandStoppedOne': '{count} background command stopped',
  'transcript.toolRun.commandStopped': '{count} background commands stopped',
  'transcript.toolRun.commandFailedOne': '{count} background command failed',
  'transcript.toolRun.commandFailed': '{count} background commands failed',
  'transcript.toolRun.planOne': '{count} plan update',
  'transcript.toolRun.plan': '{count} plan updates',
  'transcript.toolRun.hookOne': '{count} hook',
  'transcript.toolRun.hook': '{count} hooks',
  'transcript.toolRun.toolOne': '{count} tool',
  'transcript.toolRun.tool': '{count} tools',
  'transcript.planProgress': 'Plan: {done} of {total} complete',
  // agent 经 message_send / session_message 说的话,下面那一行去向(agent-send.def)。
  'transcript.agentSendTo': 'Sent to {chat}',
  'transcript.agentSendToYou': 'Sent to you',
  'transcript.agentSendToChat': 'Sent; destination name unavailable.',
  'transcript.agentSendWhisperIn': 'Whispered in {chat}',
  'transcript.agentSendWhisper': 'Whispered',
  'transcript.voiceDelegation': 'Voice task relayed by the live model',
  'transcript.agentSendToSession': 'Sent to another agent',
  'transcript.agentSendToSessions': 'Sent to {count} agents',
  'transcript.agentSending': 'sending…',
  'transcript.deliveryViaChat': 'via chat',
  'transcript.deliveryViaGroup': 'via group {chat}',
  'transcript.deliveryViaUnnamedGroup': 'via a group',
  'transcript.deliveryFromMe': 'You',
  'transcript.questionAnswered': 'You answered: {answer}',
  'transcript.appInstallDeclined': 'Declined installation of {name}',
  'transcript.appInstalled': 'Installed {name}',
  'transcript.appInstallExpired': 'Installation request for {name} expired',
  'transcript.appNotInstalled': 'Did not install {name}',
  'transcript.appResultReceived': 'App result received',
  'transcript.questionWithdrawn': 'You withdrew the question',
  'transcript.deliveryWhisper': 'whisper',
  'transcript.deliveryViaApp': 'from app {app}',
  'transcript.deliveryViaSession': 'from an agent',
  'transcript.deliveryViaExtension': 'from an App',
  'transcript.deliveryFromGugu': 'from Gugu',
  'transcript.deliveryScheduled': 'scheduled, due now',
  'transcript.scheduledTask': 'Scheduled task',
  'transcript.scheduledTaskTitled': 'Scheduled task: {title}',
  'transcript.deliveryScheduledTitled': 'scheduled “{title}”, due now',
  'transcript.deliveryDetails': 'Details',
  'transcript.deliveryReplyTo': 'Replying to {from}: {preview}',
  'transcript.showOriginalMessage': 'Show original message',
  'transcript.deliveryUnknownSender': 'Delivered via Gugu',
  'transcript.deliveryLegacySender': 'Delivered via Gugu',
  'transcript.deliveryFact.at': 'Time',
  'transcript.deliveryFact.sender': 'Sender',
  'transcript.deliveryFact.route': 'Route',
  'transcript.deliveryFact.message': 'Message',
  'transcript.deliveryFact.listen': 'Listen mode',
  'transcript.deliveryFact.then': 'Then',
  'transcript.deliveryFact.replyTo': 'In reply to',
  'transcript.deliveryFact.messageContext': 'Message context',
  'transcript.deliveryFact.whisperTo': 'Whisper to',
  'transcript.deliveryFact.viaApp': 'App',
  'transcript.turnFinished': 'Finished{reason}',
  'transcript.rechargeCredits': 'Top up',
  'transcript.viewMermaid': 'View Mermaid diagram',
  'transcript.viewSvg': 'View SVG image',
  'transcript.mermaidDiagram': 'Mermaid diagram',
  'transcript.mermaidError': 'Could not render diagram',
  'transcript.stopGenerating': 'Stop generating',
  'transcript.editMessage': 'Edit message',
  'transcript.cancelEdit': 'Cancel',
  'transcript.sendEdit': 'Send',
  // turn-outcome 的动作（#3498）。文案必须与它真做的事逐字相同：它**只**把指令放回输入框。
  // ❌ 不许改成 Retry / Try again / 继续 —— 不能退回的 agent 没有这些能力
  //（证据链见 turn-outcome.def.tsx 顶部），换上去按钮就开始骗人。能退回时是下面的 rewindTurn。
  'transcript.restorePrompt': 'Restore prompt',
  'transcript.reportTurn': 'Report a problem',
  'transcript.restorePromptHint': 'Put this prompt back in the composer (it is not re-sent)',
  // On a failed turn whose agent can step back: opens the message's editor; sending removes this turn first.
  'transcript.restoreFiles': 'Also restore the files it changed',
  'transcript.rewindTurn': 'Rewind and edit',
  'transcript.rewindTurnHint': 'Edit this message and send it again; the agent forgets this turn and everything after it',
  // turn-outcome 的失败原因（#3498）。**纯描述，不含行动建议** ——
  // send_failed 是启动前仍在宿主队列里的消息，它的重试在已有条件行；
  // 其余失败仍没有重试能力。原因只描述事实，动作由各自已有入口说明。
  'transcript.reasonPromptFailed': 'the reply could not be completed',
  'transcript.reasonSendFailed': 'Could not send',
  'transcript.reasonProcessClosed': 'the agent process ended',
  'transcript.reasonSpawnFailed': 'the agent process could not start',
  'transcript.reasonInitializeFailed': 'the agent did not finish initializing',
  'transcript.reasonNewSessionFailed': 'a new session could not be opened',
  'transcript.reasonLoadSessionFailed': 'the existing session could not be loaded',
  'transcript.reasonCancelFailed': 'the stop request was not accepted',
  'transcript.reasonSetConfigFailed': 'the configuration could not be applied',
  'transcript.reasonSetModeFailed': 'the mode could not be changed',
  'transcript.youStopped': 'You stopped',
  // 日界分隔行（#3334 第 20 行）。只有这两个相对日名需要翻译 —— 再往前的日期是
  // 由 date-fns 按与 React chrome 面 `absolute-time.tsx` 相同的 pattern 排出来的
  // 数据，不是文案。`{day}` 是已经排好的那句话，这里只把它包成可读的无障碍名字。
  'transcript.today': 'Today',
  'transcript.yesterday': 'Yesterday',
  'transcript.dayStart': 'Start of {day}',
  'transcript.loadingOlder': 'Loading earlier messages',
  // 上下文压缩的界线（spec session-history-replay）。措辞要说清**后果**，不是说清机制：
  // 用户要判断的是「上面那些话它还记不记得原文」，❌ 不是「压缩算法跑过了」。
  'transcript.compacting': 'Compacting context…',
  'transcript.compacted': 'Context compacted. The agent keeps a summary of everything above',
  'transcript.compactionFailed': 'Context compaction failed',
  'transcript.compactedStep': 'Context compacted',
  'transcript.compactedWhileIdleStep': 'Compacted while you were away',
  'transcript.compactionTokens': '{label}, {before} → {after}',
  'transcript.compactionRetry': 'Try again',
  'transcript.compactedWhileIdle': 'Compacted while idle, before the prompt cache expired. The agent keeps a summary of everything above',
  'transcript.contextReset': 'The engine started a new session. It does not have the earlier messages',
  'chat.modelExcludedByUserAllowlist': 'Your {setting} excludes this model.',
  'transcript.sessionNotice.modelUnavailable':
    'The model this task was created with is unavailable here. Running {running} instead',
  'transcript.sessionNotice.modelSubstituted': 'The engine is running {running}, not the model picked',
  'transcript.sessionNotice.modelUnavailableDefault':
    'The model this task was created with is unavailable here. Running the engine default instead',
  'transcript.sessionNotice.modelSubstitutedUnknown': 'The engine is not running the model picked',
  'transcript.sessionNotice.effortUnavailable':
    'The reasoning level picked is not accepted by this model. Running {running} instead',
  'transcript.sessionNotice.effortNotOffered': 'This model does not offer {effort}.',
  // 推理档的档名(id → key 的表在 session-core `models/effort-labels`);与宿主词表同一组 key。
  'sessionSettings.effortNone': 'Off',
  'sessionSettings.effortOn': 'On',
  'sessionSettings.effortMinimal': 'Minimal',
  'sessionSettings.effortLow': 'Low',
  'sessionSettings.effortMedium': 'Medium',
  'sessionSettings.effortHigh': 'High',
  'sessionSettings.effortXhigh': 'Extra high',
  'sessionSettings.effortMax': 'Max',
  'sessionSettings.effortUltra': 'Ultra',
  'sessionSettings.effortPersistent': 'Persistent',
  'sessionSettings.effortUltracode': 'UltraCode',
  'transcript.sessionNotice.modelLeaksToolMarkers':
    '{running} may show raw tool-call markers in its replies. The tools still run; another model avoids them',
  'transcript.sessionNotice.fullAccessUnavailable': 'OpenCode did not confirm Full access. This session now asks for approval.',
  'transcript.sessionNotice.autoReviewUnavailable':
    'This model does not support Auto (AI review), so this session runs under another permission. Choose a permission',
  'transcript.sessionNotice.changePermission': 'Change permission',
  // #6396 会话起来时的名字在登记时已经用过(序号只增不减)⇒ 换成了下一个。行上只说「用过了」:
  // 多数是另一台设备先用了,但刚开 app 一秒内建的会话也可能撞上以前删掉的号,❌ 不断言是哪一种。
  'transcript.sessionNotice.historyReverted': 'Rewound {count} turns',
  'transcript.sessionNotice.skillUnmounted': 'Skills not loaded: {skills} (hover for why)',
  'transcript.sessionNotice.transcriptFileMissing': 'Original text not here: transcript file not found {path}',
  'transcript.sessionNotice.transcriptEntryMissing': 'Original text not here: {key} not found in transcript file {path}',
  'transcript.sessionNotice.transcriptEntryShort': 'Original text only partly here: {key} has {had} characters in transcript file {path}, {drawn} were drawn',
  'transcript.condition.harnessMissing': 'This engine is not installed yet',
  'transcript.condition.harnessUpdating': 'The engine is updating. This takes a few seconds',
  'transcript.condition.authRequired': 'Sign in to continue',
  'transcript.condition.providerSessionMissing': 'The engine no longer has this session',
  'transcript.condition.providerSessionMissingWithHistory':
    'The engine no longer has this session. Everything above is still here',
  'transcript.condition.adapterLost': 'Lost the connection to the engine',
  'transcript.condition.startFailed': 'The engine could not start',
  'transcript.condition.historyFailed': 'Could not load the conversation history',
  'transcript.condition.machineUnreachable': 'Cannot reach the machine this agent runs on',
  'transcript.condition.machineAttention': 'The machine this agent runs on needs attention',
  'transcript.condition.membershipRequired': 'This Gugu model needs a membership',
  'transcript.condition.groupJoinFailed': 'This agent could not join the group chat it was started from',
  'transcript.hookNoticeFrom': 'from the {hook} hook',
  'transcript.hookNoticeLevel.notice': 'Notice',
  'transcript.hookNoticeLevel.suggestion': 'Suggestion',
  'transcript.hookNoticeLevel.warning': 'Warning',
  'transcript.subagentDone': 'subagent finished',
  'transcript.subagentFailed': 'subagent failed',
  'transcript.subagentStopped': 'subagent stopped',
  'transcript.commandDone': 'background command finished',
  'transcript.commandFailed': 'background command failed',
  'transcript.commandStopped': 'background command stopped',
  'transcript.approval.runCommand': 'Run a command',
  'transcript.approval.editFile': 'Edit {file}',
  'transcript.approval.editFiles': 'Edit {count} files',
  'transcript.approval.readFile': 'Read {file}',
  'transcript.approval.changeFiles': 'Change files',
  'transcript.approval.allowTool': 'Allow {tool}?',
  'transcript.approval.requested': 'Permission requested',
  'transcript.approval.allowed': 'Allowed',
  'transcript.approval.allowedAlways': 'Allowed, not asking again',
  'transcript.approval.refused': 'Refused',
  'transcript.approval.refusedWith': 'Refused: {note}',
  'transcript.approval.seeChanges': 'See changes',
  'transcript.approval.showAll': 'Show all',
  'transcript.approval.showLess': 'Show less',
  'transcript.password.account': "Account",
  'transcript.password.password': "Password",
  'transcript.password.accountPlaceholder': "Email or username",
  'transcript.password.noteAccount': "Account {account}",
  'transcript.password.noteElsewhere': "\"{credential}\" was not saved for this website",
  'transcript.password.noteElsewhereUnnamed': "This password was not saved for this website",
  'transcript.password.noteExposed': "{fields}: not filled into a password field; the page can show it again",
  'transcript.password.listSeparator': ", ",
  'transcript.password.thisAgent': "This agent",
  'transcript.password.hide': "Hide",
  'transcript.password.show': "Show",
  'transcript.password.secretOn': "Secret: the agent can only fill this in and cannot view it. Click to make it not secret",
  'transcript.password.secretOff': "Not secret: the agent can view this. Click to make it secret",
  'transcript.password.secret': "Secret",
  'transcript.password.notSecret': "Not secret",
  'transcript.password.removeItem': "Remove this item",
  'transcript.password.addItem': "+ Add item",
  'transcript.password.name': "Name",
  'transcript.password.value': "Value",
  'transcript.password.filling': "Filling in…",
  'transcript.password.filledKeepAfterSignIn': "Filled in. Saved to Gugu after a successful sign-in",
  'transcript.password.filledAllowAfterSignIn': "Filled in. Takes effect after a successful sign-in",
  'transcript.password.filledKept': "Filled in and saved to Gugu",
  'transcript.password.filledAllowed': "Filled in. Gugu will not ask again",
  'transcript.password.filledNotKept': "Filled in. Sign-in did not succeed; not saved",
  'transcript.password.filledNotAllowed': "Filled in. Sign-in did not succeed; Gugu will ask again next time",
  'transcript.password.filled': "Filled in",
  'transcript.password.saved': "Saved",
  'transcript.password.changesSaved': "Changes saved",
  'transcript.password.invalidated': "This request is no longer valid. Start it again",
  'transcript.password.rejected': "Declined",
  'transcript.password.expiredAskAgent': "Expired. Ask the agent to request it again when needed",
  'transcript.password.expired': "Expired. Start the request again",
  'transcript.password.fillFailed': "Could not fill in. The page may have changed",
  'transcript.password.ended': "This request has ended",
  'transcript.password.unreadable': "Cannot read this request right now",
  'transcript.password.waitingFill': "Waiting for you to fill in",
  'transcript.password.waitingApproval': "Waiting for your approval",
  'transcript.password.storageUnavailable': "The system password storage on the requesting computer is unavailable",
  'transcript.password.saveFailed': "Could not save. Try again.",
  'transcript.password.actionFailed': "Cannot process this right now. Try again.",
  'transcript.password.titleSavePassword': "Save password for {site}",
  'transcript.password.titleChangePassword': "Change password for {site}",
  'transcript.password.titleSaveFields': "Save {fields} for {site}",
  'transcript.password.titleChangeFields': "Change {fields} for {site}",
  'transcript.password.titleSignIn': "Sign in to {site}",
  'transcript.password.titleFill': "Fill in on {site}",
  'transcript.password.saveDescription': "In the vault, agents can only fill in secret values and cannot view them.",
  'transcript.password.storedKeep': "Saved. Leave blank to keep it",
  'transcript.password.editInSettings': "Edit in Settings",
  'transcript.password.help': "How to get one",
  'transcript.password.reject': "Decline",
  'transcript.password.save': "Save",
  'transcript.password.plain': "Plain text",
  'transcript.password.fillPlaceholder': "Enter {name}",
  'transcript.password.fillPlaceholderLatin': "Enter {name}",
  'transcript.password.tipStoring': "Encrypted and saved in Gugu; devices with sync turned on can use it too. {agent} will still ask you before each use.",
  'transcript.password.tipStored': "Saved in Gugu ({name}). To delete it, go to Settings → Passwords.",
  'transcript.password.keepInGugu': "Save to Gugu",
  'transcript.password.allowAlways': "Always allow",
  'transcript.password.allowOnce': "Allow once",
  'transcript.password.more': "More",
  'transcript.password.fill': "Fill in",
} satisfies Record<string, string>;

/**
 * transcript 组件可以使用的翻译键。用于收紧**组件 prop**（如 `CopyButton` 的 `labelKey`），
 * 让调用点传英文字面量在**编译期**就被拒收。
 *
 * ❌ 刻意**不**用它收紧 `ChatTranslator` 的 `key` —— 那是宿主注入的公开契约，宿主 catalog 是
 * 这张 fallback 表的超集（见 `apps/desktop/.../localization/messages.ts`），收紧它会波及所有宿主，
 * 且运行时并没有在强制"键必须来自 fallback"这件事。⇒ 收紧发生在 prop 一侧，不在契约一侧。
 */
export type ChatTranslationKey = keyof typeof fallbackMessages;

export const defaultChatTranslator: ChatTranslator = (key, values = {}) => {
  // 故意用宽索引：`key` 是 `string`（宿主契约，见 ChatTranslationKey 的注释），
  // 这个函数必须能接受任意串并对未知键 throw —— 下一行那个 throw 就是运行时约束本体。
  // ⚠️ 去掉上面的 `satisfies` 改回注解会让这里"看起来不需要 cast"，但那是把口子重新打开。
  const template = (fallbackMessages as Record<string, string>)[key];
  if (!template) throw new Error(`Missing session-chat-ui translation: ${key}`);
  return template.replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (_match, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`Missing session-chat-ui translation value: ${key}:${name}`);
    return String(value);
  });
};

const ChatTranslationContext = createContext<{ translate: ChatTranslator; locale: () => SupportedLocale }>();

export const ChatTranslationProvider = ChatTranslationContext.Provider;

export function useChatTranslator(): ChatTranslator {
  return useContext(ChatTranslationContext)?.translate ?? defaultChatTranslator;
}

const defaultChatLocale = (): SupportedLocale => 'en-US';

/** Transcript dates use the same host capability and translation epoch as their text; without a host, the fallback messages' English. */
export function useChatLocale(): () => SupportedLocale {
  return useContext(ChatTranslationContext)?.locale ?? defaultChatLocale;
}
