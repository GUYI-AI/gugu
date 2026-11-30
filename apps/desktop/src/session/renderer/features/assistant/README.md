# 「助理」(#7199)

个人助理(人级别的 agent,不住项目区)。**已退役**(gugu-dev#1708):没有入口通往它的 App,也没有任何地方引人去开通。
已经有它的人:它是一个普通 agent —— 通知、链接、通讯录都经同一个决定 `decideAssistantEntry`(`lib/assistantEntry.ts`)把和它的私聊当普通聊天开;
归档走普通的归档流程;它的 App 是一个普通 App,两端都不自己装它(只在它住的那台机器上补装它的规则)。
产品预期见 product spec。这个目录剩下的是壳仍在画的(设置页、设备页、语音笔记录音与转写、给 App 的宿主接口要读的数据)。

**设置不在 App 里**(owner 10-16「只有一个设置,咕咕的设置是全局设置里的一组;齿轮直接开到那一组,❌ 再有第二个设置页」):
齿轮 = `UI_EVENTS.openSettings {section:'assistant'}`;「资料」页的「连接应用」「聊天工具」行同样直接打开全局设置的 `connectors` / `channels`。
那一组住在 `components/settings/AssistantSection.tsx`(资料:名字、形象与性格、状态)与 `ConnectorsSection.tsx`(连接应用:云端 / 本机 / 其他设备);
云端那一段由会话页画(`assistant-connectors-settings.tsx`,资源库「集成」的同一份数据),经 `SessionSettingsContent` 渲染进设置弹窗。
设备页(`devices`)是「咕咕能操作哪些」的视图,点进去的详情与全局设置「设备」同一个组件。

样子全在 `assistant-today.css`(`.ta-*`,亮暗两套 token)。

**视觉 token(玻璃 + 字阶,别逐页自己写)**:变量挂在 `.ta-app, .ta-dialog, .ta-phone, [data-ta-menu]` 上。
玻璃 = `background: var(--ta-glass)` + `backdrop-filter: blur(var(--ta-glass-blur))` + `box-shadow: var(--ta-glass-fx)`(白描边 + 顶沿高光);
**尺寸一律取咕咕自己的读数**(2026-10-16 owner):`--ta-fs-page` = `--font-title` 15/22 600(手机 20/28)、`--ta-fs-section` = `--font-caption` 11/16 600、`--ta-fs-row` = `--font-body` 13/20 500(手机 `--font-title` 15/22)、`--ta-fs-sub` / `-note` / `-btn` = `--font-body`(配 `--ta-lh-*`);圆角 `--ta-radius-card` / `-panel` = `--radius-xl` 12、`--ta-radius-control` = `--radius-control` 8、`--ta-radius-thread` = 16(输入条),capsule 只给头像 / 开关 / 发送钮 / 分段标签;高度 `--ta-h-control` 28(手机 44)、`--ta-h-circle` 32、`--ta-h-top` 52;内边距 `--ta-pad-card` 16、`--ta-pad-row-y/x` 12/16。
壳画进来的设置原语(`gg-settings-*`)在 `.ta-skin` 里读同一组;设置弹窗的行标题 / 说明就是 `--font-body`(13/20),与助理 App 读同一对 token。
portal 到 body 的菜单加 `data-ta-menu=""` 即得玻璃。

**颜色(owner 10-16:配色不要太跳)**:底色是咕咕自己的中性底 —— `--ta-app-bg = var(--page)`、`--ta-panel-bg = var(--bg)` + 顶上一抹 `--ta-tint-wash`,❌ 大块彩色渐变;质感靠玻璃,不靠颜色。
整页唯一的颜色 = 助理主题色 `--ta-tint`(色相 `--ta-tint-h`,默认跟咕咕 `--tint`;明度 / 彩度按亮暗在 token 里定),派生 `--ta-tint-wash`(面板顶一抹)、`--ta-tint-soft`(选中态底)、`--ta-tint-ink`(选中态字)。
新用户引导里选了小鸟颜色 → 在 `.ta-app` / `.ta-phone` **根上 inline 覆盖 `--ta-tint-h`**(一个数,0–360)。页里 ❌ 自己写十六进制色;状态语义色(健康 `--ta-health-*`、成功 / 失败)除外。
派生量(`--ta-tint*`)是在声明它的那个元素上算好再往下继承的 —— 子元素上改 `--ta-tint-h` 不会重算;要在子树里换色(引导页实时预览),在那个子树根上加 `data-ta-scope`(变量整组在它身上重新声明,色相读它自己的 inline 值)。

## 壳那棵树里的东西

会话页与咕咕壳是同一个 document 里两个 React 根,壳的 context(通讯录、设备、聊天、登录态)到不了这里。所以:

- 壳 → 这里:`lib/assistantShellBridge.ts` 发布云电脑状态、个人助理是谁(`assistantState` 分清在读 / 没有 / 读不到)、主人叫什么、和它那条私聊(`chatId`,`useAssistantDm`);这里用 `useAssistantShell()` 读。
- 这里 → 壳:`<ShellSlot name="…" />` 留格子,壳那一侧把自己的组件 portal 进来(`task-chat` → `AssistantTaskChatOpener`)。格子外层加 `.ta-skin`。(云电脑开关 / 连接应用 / 聊天工具在全局设置的「咕咕」组。)
- 要壳替这里做的事走 `getActions()`:`renameAssistant` / `openLook`(形象工坊)/ `refreshCloud`;填输入框走 `fillChatDraft`。
- today.json(私聊文件夹里它写的那份)的格式在 `assistant-today-file.ts`(纯函数 + 单测);读它走主进程 `rpc.extensions.readChatFolderText`(`electron/.../extensions/chat-folder-text.ts`),❌ 叫醒云电脑。灵感面板 `assistant-ideas.tsx`、胶囊隐藏 `lib/assistantIdeas.ts`。

## 任务区

侧栏(`sidebar-store.ts`)从同一座桥拿到它的 id:它自己的会话不进任务区,它派的会话行上标「助理发起」。认法与这里的「任务」分段同一份(`assistant-lineage.ts`)。

## 语音笔记(`voice-notes/`)

录音笔记:聊天框「+」→ 录(`voice-recorder.ts`,5 分钟一段)→ 传到云电脑记忆夹 `voice-notes/<id>/` → 主进程以助理名义签票转写(`electron/voice-notes.ts`)→ 投给助理自己那条会话写 `summary.md`(`voice-note-jobs.ts`)。
文件格式在 `@gugu/core/shared/voiceNotes`;录音条 `voice-recording-bar.tsx`;App 经 #1927 (47) `gugu.voiceNote` 要录走 `app-voice-note-host.ts`,录着时它在桥上登记(`setVoiceNoteHandler`),栏上红点据此知道在录。

