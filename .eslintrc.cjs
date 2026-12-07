const buttonStyleDebt = require('./scripts/checks/button-style-debt-baseline.json')

// @@@spawnsync-input (#3766) —— 这段是这条缺陷在本仓的**唯一**完整说明,别处只留一行指回这里。
//
// 同步 spawn 的 `input` 是往子进程 stdin 灌字节,而 spawnSync 送文件结束信号靠的是排在写请求
// 后面的 uv_shutdown。macOS 上那一步会间歇性永不落地:子进程堵在空管道的 read(2) 上,一直到
// spawn 的 timeout 才解开 —— 没设 timeout 就是干等到整个 job 超时。
//
// 两组实测(mac1,同机同负载,分组交替以排除负载漂移):
//   ① 同步 vs 异步,payload 都是 256KiB —— execFileSync({input}) 挂死 7/6000,spawn 0/6000
//   ② 只变 payload 尺寸 —— 256KiB 挂死 16/6000,16KiB 与 1KiB 各 0/6000
// 两组的 256KiB 数字不同是因为它们是两次独立的实验,不是同一个数被抄歪了。②的第一次跑
// **对照组也是空的**(256KiB 也 0),那轮读数按「对照空则读数作废」丢掉重来了 —— 原因是把命令
// 简化成了裸 `cat > /dev/null`,得用原样的 hook 命令才复现得出来。
// ⇒ 犯不犯绑在「payload 超过管道缓冲」上(超了才会写一半、EOF 才需要排在残余写请求后面),
//   而 payload 会长,所以按尺寸豁免不是办法,写法本身要没。
//
// 替代写法按场景选:能用参数传的就用参数(`git commit-tree -m`);要真 stdin 的从文件喂
// (`stdio: [openSync(f,'r'), …]`,根本不开管道);空 stdin 用 `stdio: ['ignore', …]`;
// 断言本身就是「写方有没有被 EPIPE 打断」的才需要管道,那种改异步 spawn(见 posix-hook-guard)。
//
// 单独提成常量是因为 no-restricted-syntax 在 override 里是**整条替换**不是合并 —— 只写在顶层
// rules 里,下面那条 .tsx 的 override 会把它整个盖掉,留出一块没人管的地方。
// 四种写法都要拦,少一种这道闸就等于没装:
//   execFileSync(…, { input })      裸调用
//   cp.execFileSync(…, { input })   成员调用(callee.name 是 undefined,只匹配 callee.name 会漏)
//   execFileSync(…, { 'input': … }) 字符串键(key.name 是 undefined,要看 key.value)
// ⚠️ 第四种拦不住,也别假装拦得住:`const o = { input: x }; execFileSync(…, o)` —— 选项对象
// 一旦经过变量,AST 选择器就无从判断。语法选择器的能力边界在这儿,不是没想到。
const noSyncSpawnInput = {
  selector:
    "CallExpression:matches([callee.name=/^(execFileSync|spawnSync|execSync)$/],[callee.property.name=/^(execFileSync|spawnSync|execSync)$/])"
    + " > ObjectExpression > Property:matches([key.name='input'],[key.value='input'])",
  message:
    "同步 spawn 的 `input` 在 macOS 上会间歇性挂死到超时(#3766，详见 .eslintrc.cjs 顶部 @@@spawnsync-input)。改成:参数传值 / 从文件喂 stdin(stdio:[fd,…]) / 空 stdin 用 stdio:['ignore',…] / 需要管道语义的改异步 spawn。"
}

// @@@single-refresher (#6723) —— 会话协调器是唯一的刷新者。无参的 auth.getUser() / auth.getSession() 会让 SDK 读它自己
// 存的那份会话、过期就自己刷新,拿同一个 refresh token 和协调器各换一次(撞上复用检测就被登出)。读用户带协调器的
// 令牌(auth.getUser(token));协调器自己的那一处 getSession 依赖逐行豁免并写明。
const noBareAuthRefresher = {
  selector: "CallExpression[arguments.length=0]:matches([callee.property.name='getUser'],[callee.property.name='getSession'])[callee.object.property.name='auth']",
  message: 'The session coordinator is the only refresher: call auth.getUser(sessionCoordinator.getAccessToken()) — a bare auth.getUser()/getSession() lets the SDK refresh the same refresh token on its own.'
}

// @@@canonical-path —— 工作副本路径只有一种写法,只由 canonicalPath(session-core files/paths)产出;从那台机器经线路收到的
// 走 receivedCanonicalPath(session-shared canonical-path)。别处 `as CanonicalPath` 就是绕过这道门:一个没规范过的路径
// 带着「规范」的类型混进去,比较照样会对不上(#2580、#2622 撞的就是这个)。测试里的字面量路径除外(下面的 override)。
const noMintCanonicalPath = {
  selector: ":matches(TSAsExpression, TSTypeAssertion)[typeAnnotation.typeName.name='CanonicalPath']",
  message: 'A CanonicalPath is made only by canonicalPath() (@gugu/session-core/files), or taken as received from its machine by receivedCanonicalPath(). Never cast a string to it.'
}

// @@@electron-dynamic-import —— `electron` 只能静态 import。server 与无头宿主是真 Node,靠 CJS 的 Module._load 钩子
// 把 `electron` 换成替身(server-entry.ts / session-host-entry.ts);静态 import 打出来是 require,走钩子。
// `import('electron')` 在 cjs 产物里原样保留成原生 import(),走 ESM 解析、绕过钩子 ⇒
// 「Cannot find package 'electron' imported from …」(远端会话打开只剩骨架屏)。
const noDynamicElectronImport = {
  selector: "ImportExpression[source.value='electron']",
  message: "Import electron statically (import { app } from 'electron'): the server and headless host swap it through require; a dynamic import('electron') bypasses that and fails there with \"Cannot find package 'electron'\"."
}

const radixImportGate = {
  group: ['radix-ui', 'radix-ui/*', '@radix-ui/*'],
  message:
    'radix-ui 只允许出现在 apps/desktop/src/session/renderer/lib/ui/assistant-ui/(vendored assistant-ui Elements，#3334 记的有界例外)。产品代码的原语一律用 Base UI —— 见 design-system spec 的「组件模板只有一套」。'
}

// @@@growing-list - a list whose length grows with the user's data mounts only its visible window, through the one
// primitive (session-ui react/growing-list). Six lists each wired their own virtualizer before; the member page, @
// candidates, search results and contacts had none and mounted every row.
const growingListGate = {
  group: ['@tanstack/react-virtual'],
  message: '可增长的列表一律用 @gugu/session-ui/react/growing-list(useGrowingList / <GrowingList>),❌ 直接用 @tanstack/react-virtual。'
}

// Windows 上 GUI 进程起控制台子进程不带 windowsHide 就弹一个黑框;逐个调用点记着写总有漏的。
// 起子进程一律经 @gugu/core/local/childProcess(windowsHide 默认 true);类型照旧从 node:child_process 导。
const childProcessImportGate = ['node:child_process', 'child_process'].map((name) => ({
  name,
  importNames: ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'],
  message:
    '起子进程用 @gugu/core/local/childProcess:同一套 API,windowsHide 默认 true(Windows 上不弹黑框)。要人看见窗口的(「用 X 打开」)显式写 windowsHide: false。'
}))

// Renderer value imports that would pull Node-only code into the page (#6264).
const rendererImportGates = [
  {
    name: '@gugu/session-core/acp',
    allowTypeImports: true,
    message: 'Renderer value imports must use @gugu/session-core/acp/client.'
  },
  {
    name: '@gugu/session-core/session-record',
    allowTypeImports: true,
    message: '渲染进程的值导入走 @gugu/session-core/session-record/contract:根出口带 Node-only 的记录源,会让整页白屏(#6264)。'
  }
]
// One notice host, one position, one outlet: only lib/notices and NoticeHost talk to sonner.
const noticeOutletGate = {
  name: 'sonner',
  message: 'Notices go through lib/notices (notify / dismissNotice / useNotice).'
}
const abortSignalAnyGate = {
  object: 'AbortSignal', property: 'any',
  message: 'Use anySignal from @gugu/core/shared/anySignal: AbortSignal.any is missing on Android WebView before 116.'
}
const egressMessage = 'Use egress from @gugu/core/shared/egress: it decides proxy, certificates, deadlines and failure wording for every host request and cloud socket.'
const egressImportGates = [
  ...['undici', 'https', 'node:https', 'http2', 'node:http2', 'tls', 'node:tls'].map((name) => ({ name, message: egressMessage })),
  ...['http', 'node:http'].map((name) => ({ name, importNames: ['request', 'get', 'Agent'], message: egressMessage })),
  { name: 'ws', importNames: ['default', 'WebSocket'], allowTypeImports: true, message: egressMessage + ' (WebSocketServer and types stay allowed.)' },
  { name: 'electron', importNames: ['net'], allowTypeImports: true, message: egressMessage },
]

const rawHttpCall = {
  // http.request / https.get, and an Electron session's own fetch (session.defaultSession.fetch, webContents.session.fetch,
  // session.fromPartition(...).fetch): the latter is Chromium's stack, outside the egress's proxy and error policy.
  selector: ":matches(CallExpression[callee.type='MemberExpression'][callee.object.name=/^(http|https)$/][callee.property.name=/^(request|get)$/], CallExpression[callee.property.name='fetch'][callee.object.property.name=/^(defaultSession|session)$/], CallExpression[callee.property.name='fetch'][callee.object.callee.property.name='fromPartition'])",
  message: egressMessage
}
// @@@locale-hook-deps - a hook that keeps a result made with the app's words lists the translator among its inputs:
// the session page's `translate` (use-session-messages.ts) and react-i18next's `t` change identity when the person switches
// language, and a hook that leaves them out keeps the words of the language it first ran in (#4370: the new-agent engine
// menu kept 「已安装」 after a switch to English). The session code runs without react-hooks/exhaustive-deps (the task-fusion
// override below), so these two gates are the narrow, syntactic form of that one check, inside the same cached pass.
// Elsewhere exhaustive-deps itself covers it (scope-aware: a `t` declared inside the callback is not this case, and these
// selectors cannot tell, which is why they stay on the session code).
const hookWithDeps = "CallExpression[callee.name=/^use(Memo|Callback|Effect|LayoutEffect)$/][arguments.1.type='ArrayExpression']"
const localeHookGates = [
  {
    selector: hookWithDeps + ":has(:function Identifier[name='translate']:not(.property):not(.key)):not(:has(ArrayExpression > Identifier[name='translate']))",
    message: 'This hook reads translate but does not list it: after a language switch it keeps the old words. Add translate to its dependencies.'
  },
  {
    selector: hookWithDeps + ":has(:function CallExpression > Identifier.callee[name='t']):not(:has(ArrayExpression > Identifier[name='t']))",
    message: 'This hook calls t but does not list it: after a language switch it keeps the old words. Add t to its dependencies.'
  }
]

// @@@ipc-error: Electron hands a page only the message of an error a main-process handler throws (no class, code, status,
// cause). Invoke handlers are registered through handleIpc (@gugu/core/shared/ipcError), which sends the error as
// data, and pages reach the preload's bridge through electronBridge (apps/desktop/src/platform/electronBridge.ts), which
// throws it again whole. A handler registered or a bridge read around them gets the bare message back, or the data as a
// success.
const ipcHandleGate = {
  selector: "CallExpression[callee.property.name=/^handle(Once)?$/]:matches([callee.object.name=/^(ipcMain|ipc)$/], [callee.object.property.name=/^(ipcMain|ipc)$/])",
  message: 'Register an invoke handler with handleIpc (@gugu/core/shared/ipcError): a handler registered directly loses its error\'s class, code and status on the way to the page.'
}
const ipcBridgeGate = {
  selector: "MemberExpression[property.name=/^(electronAPI|passwordVaultBeta)$/]",
  message: 'Read the preload bridge through electronBridge (apps/desktop/src/platform/electronBridge.ts): read directly, a main-process error arrives as data instead of being thrown.'
}

// An override replaces no-restricted-syntax whole: the host-code overrides below spread these to keep the top-level gates.
const topLevelSyntaxGates = [noSyncSpawnInput, noBareAuthRefresher, noMintCanonicalPath, noDynamicElectronImport, ipcHandleGate, ipcBridgeGate]

module.exports = {
  root: true,
  env: { browser: true, es2020: true, node: true },
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended',
    'plugin:react-hooks/recommended'
  ],
  // skill 捆绑的 examples/scripts 是**文档产物**,不是产品源码:它们从上游 vendored 进来,存在的意义
  // 是被人读、被照着抄,不参与构建、不被任何产品代码 import。把咕咕的规则套上去只有两个出路——
  // 要么为了过 lint 去改上游示例(等于篡改文档),要么长期挂着 error。两个都不对,所以整体排除。
  // 注意 lint 命令带 --max-warnings 0,warning 一样会红,不排除的话连「未使用的 useState 演示」都拦门。
  ignorePatterns: [
    'apps/desktop/src/**/*.js',
    'apps/mobile/android',
    // The iOS agent bundle (scripts/build/build-ios-agent.mjs): minified build output, gitignored like Android's assets.
    'apps/mobile/ios/App/App/HostRuntime',
    'dist',
    'dist-phone',
    'dist-electron',
    'out',
    'release',
    'playwright-report',
    'test-results',
    // @@@storybook-gate (#3526) — storybook build 的产物。它是编译输出而不是源码,lint 带
    // --max-warnings 0,不排除的话本地跑过一次 storybook build 就有 35 个产物文件把整道门刷红,
    // 而真实源码里一条问题都没有 —— 那样的红读起来像「这次改动破坏了 lint」。
    'storybook-static',
    'storybook-static-chat',
    '.eslintrc.cjs',
  ],
  parser: '@typescript-eslint/parser',
  plugins: ['react-refresh'],
  overrides: [
    {
      files: ['*.cjs', 'scripts/**/*.cjs'],
      rules: {
        '@typescript-eslint/no-var-requires': 'off'
      }
    },
    {
      // assistant-ui 官方 registry 的源码,原样拷进来的(#5013 手机看管页整份用它的 Thread)。
      // 拷贝就是这套 registry 的用法 —— 上游改了要能重新拷一遍再合,所以刻意贴着它的原貌。
      files: ['apps/desktop/src/components/assistant-ui/**/*.{ts,tsx}'],
      rules: {
        // 纯 HMR 开发体验规则。官方那几个文件按它自己的组织方式在同一个文件里同时导出组件与
        // 常量/类型。要「修」就得把它的结构拆散重排,换不来任何运行时收益,而且**每次跟上游
        // 同步都会再冒出来** —— 与上面 task-fusion 那条同一个理由、同一个处置。
        'react-refresh/only-export-components': 'off',
        // Registry bytes are kept verbatim. Do not force an upstream hook
        // dependency rewrite that would make the copied source diverge.
        'react-hooks/exhaustive-deps': 'off'
      }
    },
    {
      // @@@task-fusion (#2802) — 会话页代码也进这道 lint 门。它原先用的是
      // oxlint、规则集不同,直接套咕咕的规则报了 400 多条。下面每一条关闭都写明理由,**不是**图省事
      // 一把关掉:凡是能机械改且改了不变行为的(while(true)、穿透注释、失效 disable、prefer-const、
      // @ts-ignore)都已逐条改掉,留在这里的是「改了会动行为」或「本来就是这份代码的正当写法」。
      files: [
        'packages/session-*/**/*.{ts,tsx}',
        'apps/desktop/src/session/**/*.{ts,tsx}',
        'apps/desktop/electron/session/**/*.{ts,tsx}',
        'apps/desktop/session-tooling/**/*.{ts,tsx}'
      ],
      rules: {
        // 纯 HMR 开发体验规则。会话页的 UI kit 按设计在同一个 barrel 里同时导出组件、hook、类型
        // 与常量(201 处命中),要「修」就得把这套公开 API 拆散重排 —— 改的是结构,换不来任何
        // 运行时收益,而且每次跟上游同步都会再冒出来。
        'react-refresh/only-export-components': 'off',
        // 69 处全是空的 catch,是「这里就是要忽略」的既有写法。eslint 自带这个开关,专为此设。
        'no-empty': ['error', { allowEmptyCatch: true }],
        // 会话页要解析 ANSI/终端控制序列(pty、xterm、diff 着色),正则里出现控制字符是本分。
        'no-control-regex': 'off',
        // 50 处 any。要「修」等于替没写过这些代码的人凭空补类型,补错了就是拿一个不健全的断言换
        // 绿灯 —— 比留着 any 更坏。留待后续按模块真正收敛。
        '@typescript-eslint/no-explicit-any': 'off',
        // 改依赖数组会改运行时行为(多跑一次 effect、少订阅一次),不是能盲改的东西;
        // 20 处命中里已有若干带 disable 注释说明过理由。漏了 translate / t 的那一种由 localeHookGates 拦(@@@locale-hook-deps)。
        'react-hooks/exhaustive-deps': 'off',
        'no-restricted-syntax': ['error', ...topLevelSyntaxGates, ...localeHookGates],
        // 命中的 6 处是 `(string & {})`(保留字面量补全的惯用法)与 `= {}` 的默认类型参数,
        // 都是正当写法;这条规则在 typescript-eslint v8 里本身也已拆分废弃。
        '@typescript-eslint/ban-types': 'off'
      }
    },
    {
      // task renderer 与它的 shared DTO 图不能从 ACP 根 barrel 带入 Node-only transport。
      // Type-only import 会在编译期擦除，仍允许用根出口共享类型。
      // #6264:session-record 根出口同样带 Node-only 的记录源(fs / sqlite);值导入走 /contract。
      // 范围扩到整个 apps/desktop/src(都是渲染进程),漏过一次就是整页白屏。
      files: ['apps/desktop/src/**/*.{ts,tsx}'],
      rules: {
        '@typescript-eslint/no-restricted-imports': [
          'error',
          {
            paths: [...rendererImportGates, noticeOutletGate]
          }
        ]
      }
    },
    {
      // The one notice outlet itself (same rule, minus the sonner gate: overrides replace it whole).
      files: ['apps/desktop/src/lib/notices.tsx', 'apps/desktop/src/components/NoticeHost.tsx', 'apps/desktop/src/**/*.test.{ts,tsx}'],
      rules: {
        '@typescript-eslint/no-restricted-imports': [
          'error',
          {
            paths: rendererImportGates
          }
        ]
      }
    },
    {
      // #3334 — `radix-ui` 的有界例外闸门。
      //
      // assistant-ui 的 registry 组件**可能**依赖 radix，而 design-system spec 的不变量是「组件模板
      // 只有一套」(本仓用 Base UI)。owner 裁决是**记一次有界例外**而不是改写成 Base UI —— 改写的成本
      // 不是一次性的，是每次从 registry 同步都要重做一遍的长期税。
      //
      // ⚠️ 2026-08-12 实测修正：这条闸原本写的是「registry 组件依赖 radix」，实际范围比那窄得多。
      // 96 个 `elements-*` 里只有 4 个(reasoning-panel / tool-call / tool-timeline / sources)拉
      // shadcn `collapsible`，而它们拉的是 shadcn 包装层、不是 radix 本身 —— 上游源码里
      // `group-data-open`(Radix) 与 `group-data-panel-open`(Base UI) 两套属性同时存在，它本来就是
      // 双栈写的；另有 1 个(inline-citation)直接用 `@base-ui/react`。本目录当前 radix import 数为 0。
      // ⇒ 闸继续留着(它是闸不是许可，且「豁免会腐烂而不报错」的理由不受影响)，
      //    但❌ 不要据这条注释推出「抄 Elements 就得吃 radix」——那个预期不成立。
      //
      // 但「写在 spec 里的豁免」会腐烂而不报错。所以边界由这条规则守：radix 的 import 只允许出现在
      // vendored assistant-ui 目录内，目录外出现即 lint 红。⚠️ 用的是 base 规则而不是
      // `@typescript-eslint/no-restricted-imports`，因为后者在上面那条 override 里已经被
      // task renderer 用掉了 —— 同名规则在 overrides 里是**替换**不是合并，写同一个名字会
      // 让两条闸互相拆台(先写的被后写的整条顶掉，而且不报任何错)。
      //
      // 也正因为它是 base 规则，type-only import 一样拦：`import type {...} from 'radix-ui'`
      // 编译期虽然会擦除，但它同样意味着把 radix 写进了依赖图。
      files: ['**/*.{ts,tsx,js,jsx,cjs,mjs}'],
      excludedFiles: ['apps/desktop/src/session/renderer/lib/ui/assistant-ui/**'],
      rules: {
        'no-restricted-imports': ['error', { patterns: [radixImportGate, growingListGate], paths: childProcessImportGate }]
      }
    },
    {
      // The primitive itself is where the virtualizer lives (same rule, minus that one gate: overrides replace it whole).
      files: ['packages/session-ui/src/react/primitives/growing-list/growing-list.tsx'],
      rules: {
        'no-restricted-imports': ['error', { patterns: [radixImportGate], paths: childProcessImportGate }]
      }
    },
    {
      // 构建脚本、测试与公共模块本身照旧直接用 node:child_process(它们不在 GUI 进程里起子进程)。
      // 同名规则在 override 里是整条替换:这里只把 radix 那一半原样留下。
      files: [
        'packages/core/src/local/childProcess.ts',
        'scripts/**',
        'tests/**',
        '**/*.test.*',
        '**/*.node-test.*',
        '**/test-support/**',
        '**/fixtures/**',
        'packages/session-plugins/tooling/**',
        'electron-builder.cjs',
        'playwright.config.mts'
      ],
      rules: {
        'no-restricted-imports': ['error', { patterns: [radixImportGate, growingListGate] }]
      }
    },
    {
      // #2987 — 裸 <button style={...}> 手搓控件闸门。共享 Button 组件(components/ui/Button.tsx，
      // variant: primary/secondary/ghost/danger，size: sm/md/lg/icon)存在但采用率仅 1.3%，同一控件
      // 在不同页面尺寸/圆角/焦点环各异。这里只堵增量：存量 57 个命中文件豁免(#2987 建议②逐步清，
      // 不做一次性大扫除)，excludedFiles 之外新增/新落地的裸 button+style 直接拦。豁免数比 issue
      // 原始盘点的 38 个文件多，因为 selector 按属性名拦所有 style（不判断内容），会连带命中纯功能性
      // style（如 WindowControls.tsx 的 -webkit-app-region 拖拽区），不止 issue 定义的外观手搓那部分。
      // session/renderer 沿用与上面 task-fusion override 相同的目录级排除边界：
      // 它是独立并入的组件/视觉体系，不套用主应用的 Button，因此是永久的原则性排除；其余临时债
      // 来自机器可读 baseline，并由 shrink-only 元测试禁止扩张、催促删除陈旧条目。
      files: ['apps/desktop/src/**/*.tsx'],
      excludedFiles: [
        'apps/desktop/src/session/**',
        ...buttonStyleDebt
      ],
      rules: {
        'no-restricted-syntax': [
          'error',
          {
            selector: "JSXOpeningElement[name.name='button'] > JSXAttribute[name.name='style']",
            message: '裸 <button style={...}> 已停止新增(#2987)——改用 components/ui/Button.tsx(variant/size 已覆盖多数场景);缺的 variant 先去补组件，别再手搓。'
          },
          // 顶层那条在这里是被整条替换掉的,不重新列一遍就等于给这批文件开了后门。
          noSyncSpawnInput,
          noBareAuthRefresher,
          noMintCanonicalPath,
          noDynamicElectronImport,
          ipcHandleGate,
          ipcBridgeGate
        ]
      }
    },
    {
      // @@@mjs-lint (#3766) —— `.mjs`/`.mts` 此前根本不在 lint 的 --ext 里,而 #3766 那个会让 CI
      // 挂死的写法恰恰住在 scripts/checks/git-tree-blobs.mts。闸装在漏掉事发地的位置等于没装,所以纳进来。
      //
      // 纳进来点亮的存量**已经就地清掉**,不是靠在这里整片关规则换绿灯:未用变量 6 处按仓库既有的
      // `_` 前缀约定改掉、正则里的连续空格 2 处改成 {N}、一处 `catch (e) { throw e }` 直接拆掉。
      // 剩下一处是**有意为之**,用带理由的 inline disable 钉在出事的那一行,不做整类豁免:
      // ci-spec-coverage.mts 的 `\x1B` 正则本职就是剥 ANSI 转义。
      // 用 inline 而不是在这里关:lint 带 --report-unused-disable-directives,哪天那行真被改好了,
      // 多余的 disable 自己会变红催人删 —— 这个退出路径是能走通的,整类关掉的那种走不通。
      //
      // 唯一留在这里的是 no-empty 的**窄化**而不是关闭:命中的 2 处都是空 catch,
      // 与上面 task-fusion override 第 71 行同一个理由、同一种写法。
      files: ['**/*.mjs', '**/*.mts'],
      rules: {
        'no-empty': ['error', { allowEmptyCatch: true }]
      }
    },
    {
      // `.d.mts` 是**手写入库**的环境声明,给那些没有类型的 .mjs 脚本描述对外形状(不是生成物)。
      // 里面的 any 多半是**准确描述**而非偷懒:被声明的那一侧本来就是动态类型的 JS。
      // 理由与上面 task-fusion override 关掉这条时写的完全一致 —— 凭空补类型,补错了就是拿一个
      // 不健全的断言换绿灯,比留着 any 更坏。真源码的 .mts(vite.config.mts、renderer-chunking.mts)
      // 不在此列,照常受这条规则约束。
      files: ['**/*.d.mts'],
      rules: {
        '@typescript-eslint/no-explicit-any': 'off'
      }
    },
    {
      // @@@egress: a host process reaches the network through one egress (@gugu/core/shared/egress): proxy,
      // certificates, deadlines and failure wording are decided there. Node's globals and raw stacks skip all of it:
      // behind a system-only proxy every Gugu tool call failed while the rest of the app worked. Tests stub on purpose.
      files: ['apps/desktop/electron/**', 'packages/core/src/**', 'packages/session-core/src/**', 'packages/session-runtime/src/**', 'packages/session-plugins/src/**'],
      excludedFiles: ['**/*.test.*', '**/test-support/**', '**/__tests__/**', 'apps/desktop/electron/egress/**', 'apps/desktop/electron/foundation/egress/**', 'packages/core/src/shared/egress/**', 'packages/core/src/local/loopback.ts', 'apps/desktop/electron/foundation/lib/file-response.ts'],
      rules: {
        'no-restricted-globals': ['error', ...['fetch', 'WebSocket'].map((name) => ({ name, message: egressMessage }))],
        // Overrides replace a rule whole: the AbortSignal.any entry is repeated from the top level.
        'no-restricted-properties': ['error', abortSignalAnyGate,
          ...['globalThis', 'window', 'self'].flatMap((object) => ['fetch', 'WebSocket'].map((property) => ({ object, property, message: egressMessage }))),
          ...['fetch', 'request', 'WebSocket'].map((property) => ({ object: 'net', property, message: egressMessage }))],
        '@typescript-eslint/no-restricted-imports': ['error', { paths: egressImportGates }],
        'no-restricted-syntax': ['error', ...topLevelSyntaxGates, rawHttpCall]
      }
    },
    {
      // Tests drive the auth SDK directly on purpose (what a bare call does is what they prove); the single-refresher
      // rule guards product code only.
      files: ['tests/**'],
      rules: { 'no-restricted-syntax': ['error', noSyncSpawnInput] }
    },

    {
      // Scripts drive a page from outside it (CDP probes, smoke runs) and test fixtures stand in for the host: they reach the
      // raw bridge and register raw handlers on purpose (@@@ipc-error guards product code).
      files: ['scripts/**', '**/test-support/**'],
      rules: { 'no-restricted-syntax': ['error', noSyncSpawnInput, noBareAuthRefresher, noMintCanonicalPath, noDynamicElectronImport] }
    },
    {
      // @@@canonical-path: the one producer, the one wire boundary and the feed's decoder make the type; a test names its fixture
      // paths as literals.
      files: ['**/*.test.ts', '**/*.test.tsx', 'packages/session-core/src/files/paths.ts', 'packages/session-shared/src/canonical-path.ts', 'packages/session-core/src/files/changes/changes.ts'],
      rules: { 'no-restricted-syntax': ['error', noSyncSpawnInput] }
    }
  ],
  rules: {
    'no-restricted-syntax': ['error', ...topLevelSyntaxGates],
    // Android System WebView before 116 has no AbortSignal.any: calling it threw before the request was sent (images
    // could not load). One function owns the native call and its fallback; everything else combines signals through it.
    'no-restricted-properties': ['error', abortSignalAnyGate],
    'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    '@typescript-eslint/no-explicit-any': 'warn',
    // @@@task-fusion (#2802) — vars/caughtErrors 也认 `_` 前缀:会话页用 `const _x = ...` 表示
    // 「解构出来只为丢弃」,这是通用的意图标记,不该只对参数生效。
    '@typescript-eslint/no-unused-vars': [
      'warn',
      { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }
    ]
  }
}
