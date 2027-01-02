# 自己部署咕咕

[English](self-hosting.md) | 简体中文

用自己的 Supabase 项目保存账号、消息与附件，用官方客户端连上去，并使用本机 Agent CLI 的登录或自己的模型 API 配置。

## 准备

- 装后端的那台电脑上要有 Git、Node 24 和 pnpm 10.28.2。
- 专用的 Supabase Cloud 项目或[装有 Docker 的 Linux 服务器](https://github.com/GUYI-AI/gugu-backend/blob/dev/docs/self-hosting-linux.md)。在本机测试以外使用时，还需配置 SMTP 发送登录验证码。
- 本机安装并登录的 Claude Code、Codex 等 Agent CLI，或自己的模型 API 配置。

## 安装社区后端

```sh
git clone --branch dev https://github.com/GUYI-AI/gugu-backend.git
```

使用 Docker 时，按 [Linux 安装指南](https://github.com/GUYI-AI/gugu-backend/blob/dev/docs/self-hosting-linux.md) 运行安装命令，然后[连接客户端](#连接客户端)。使用 Cloud 时，按后端的[自部署指南](https://github.com/GUYI-AI/gugu-backend/blob/dev/docs/self-hosting.md)准备项目、配置 SMTP，并在本机设置 `SUPABASE_PROJECT_REF` 和 `SUPABASE_ACCESS_TOKEN`。然后初始化：

```sh
cd gugu-backend
pnpm install --frozen-lockfile
pnpm run setup
```

这里的 `setup` 是仓库脚本，需要写成 `pnpm run setup`；`pnpm setup` 是 pnpm 自带命令。最后会打印服务器地址。管理令牌留在本机环境中，不放进 Git。

## 连接客户端

在每台要用的电脑和手机上，从[下载页](https://gugu.nextmind.space/zh/#downloads)装官方咕咕。登录页点**连接到你自己部署的咕咕**，填你的后端地址，再用邮件里的验证码登录。用 Supabase Cloud 时地址是 `https://<ref>.supabase.co`，安装命令最后会打印出来。后端要有 `server-info` 函数，安装命令会部署它。

登录后，沿用本机 CLI 的登录，或在设置 → 模型里登录订阅、添加模型，再创建本地 Agent。

地址要能从每台设备访问到：

- 手机只能连 https 地址；电脑端也接受 `http://`。安卓手机还要求证书由公网受信任的机构签发。
- Docker 后端没配 HTTPS 时，只监听服务器本机的 `127.0.0.1`。试用时可以用 SSH 转发同一个端口，并让命令一直运行：`ssh -N -L 8000:127.0.0.1:8000 -L 8025:127.0.0.1:8025 <用户>@<服务器>`，然后填 `http://127.0.0.1:8000`。8025 是测试收件箱，里面有所有人的登录验证码，只转发给自己用。
- 使用自签证书时，除了把根证书装进系统，启动电脑端时还要设置 `NODE_EXTRA_CA_CERTS=/path/to/root.crt`。少了后一步，会出现文字能发、文件发不出去的情况。公共机构签发的证书不需要这两步。

## 从源码运行客户端

只有要改客户端，或者要自己打包时才需要。把它克隆到 `gugu-backend` 旁边，由安装命令写好连接配置：

```sh
git clone --branch dev https://github.com/GUYI-AI/gugu.git ../gugu
pnpm run setup --client-dir ../gugu
cd ../gugu
pnpm install --frozen-lockfile
pnpm rebuild:native
GUGU_DB_TARGET=local bash scripts/dev/dev-app.sh
```

使用 Docker 时，改成给 Linux 安装命令加上 `--client-dir ../gugu`。写出的 `.envs/local.env` 里只有公共连接配置，可以拷到另一台要构建客户端的电脑上。

macOS 需要 Xcode 命令行工具，用于编译原生模块。Linux 需要 `make`、`g++`、Python 3 和 `curl`，并给类型检查留足内存。一次在限制为 7 GB 的容器中构建时内存不足，具体用量随代码版本与并行任务变化。

每次安装依赖后执行 `rebuild:native`，为 Electron 编译原生模块。`GUGU_DB_TARGET=local` 选择 `.envs/local.env`；启动脚本设置隔离的 `GUGU_HOME` 和 `GUGU_USER_DATA_DIR`，并打印目录、调试端口与日志位置。开发目录自定义方式见[开发入口](development-tools.md)。

<a name="headless-servers"></a>

## 无界面 server

在「设置 → 设备 → 添加一台机器」中，可以选择远程 SSH 自动安装，也可以选择远程隧道，把界面中的命令复制到目标机器上运行。server 连的是安装它的那个 App 的后端。从登录页连到你后端的 App 会把你的地址和公开 key 交给安装脚本,首次安装时记下;官方安装包即可使用,除非你的后端声明了自己的下载站,更新仍来自官方下载站。自己构建的客户端要用为同一后端构建的 server 安装包。两种情况下,装好的 server 都不会换后端:地址不一致时安装停止,保留当前版本。

自己构建的客户端用不了官方下载站的安装包。它还没有配置下载站时，远程隧道页面会显示配置说明。请按以下步骤构建和托管安装包。

1. 选一个放安装包的静态 HTTPS 地址,比如 `https://downloads.example.com/gugu/server`,构建客户端时导出它:`export GUGU_SERVER_DOWNLOAD_BASE=https://downloads.example.com/gugu/server`。构建会把它和后端地址一起烘进去;桌面从这里装,装好的 server 也从这里取更新。
2. 连着你的后端构建:`GUGU_DB_TARGET=local pnpm build:app`。
3. 在要提供的每个平台(Linux x64、Linux arm64、macOS)上,在构建好的 checkout 里运行 `node scripts/build/build-gugu-server.mjs`,得到 `release/server/gugu-server-<版本>-<系统>-<架构>.tar.gz` 和对应的 `.sha256`。原生模块按运行它的机器编译,所以每个平台在本平台上打。
4. 按下面的布局放到这个地址下。连官方生产后端以外任何后端的构建都用 `beta` 通道:

   ```text
   <地址>/install.sh                           scripts/gugu-server/install.sh（远程隧道）
   <地址>/beta/install.sh                      同一脚本的副本（远程 SSH）
   <地址>/beta/<系统>-<架构>.txt               一行:<版本> <sha256> <安装包地址>
   <地址>/<版本>/<系统>-<架构>.txt             同一行,钉在这一版上
   <地址>/<版本>/gugu-server-<版本>-<系统>-<架构>.tar.gz
   ```

   `<系统>-<架构>` 是 `linux-x64`、`linux-arm64` 或 `darwin-arm64`。发新版时先传这一版的文件,再改通道那一行;装好的 server 从那里取到它。

请用当前源码的安装脚本更新这两个位置，再启动重新构建的桌面端。远程隧道的 curl 和 wget 命令都会把下载站地址（`GUGU_SERVER_DOWNLOAD_BASE`）和桌面端的后端地址（`GUGU_SERVER_BACKEND`）传给安装脚本。目标机器必须能访问后端，手动安装时还须能访问下载站。安装脚本会拒绝缺少后端标识的旧包。

执行 `gugu-server-beta login` 后，复制终端给出的完整链接。在连接同一后端、已登录的咕咕桌面端里打开「设置 → 设备 → 添加一台机器 → 远程隧道」，粘贴到安装命令下方的输入框。请勿把链接转给他人。核对机器名和短码，只在刚刚亲自发起登录时点「允许」。有些 Supabase 网关会禁止网页提交表单，或[把网页显示成纯文本](https://supabase.com/docs/guides/functions/limits)。在咕咕里确认无需另建网站。

## 你的网站(分享链接、Google 登录、条款页)

从登录页连到你后端的官方 App 向后端询问:在后端函数的环境变量里设 `GUGU_SITE_ORIGIN`(https 的源)、`GUGU_PUBLIC_RELAY_URL` 和 `GUGU_SERVER_DOWNLOAD_BASE`,`server-info` 就会声明它们。**设了 `GUGU_PUBLIC_RELAY_URL` 就是把这个值对外公开:** `server-info` 免登录可读,能访问你后端的任何人都读得到,包括地址里的令牌。后端声明了网站并开启了 Google,App 才提供 Google 登录。没设的功能不提供。本节余下内容针对你自己构建的客户端。

分享与二维码链接、Google 登录的回跳页、服务条款与隐私政策、发布说明和计费面板都在同一个网站上,构建时用 `GUGU_SITE_ORIGIN` 设定,和后端地址放在一起。不设就是官方网站。后端没有自己的网站时,在 `.envs/local.env` 里把它设成空:

```sh
GUGU_SITE_ORIGIN=
```

没有网站的构建不显示条款与隐私那一行,没有发布说明,也没有 Google 登录(邮箱验证码照常可用)。分享与二维码链接用 App 自己的链接形式(`gugu://open/j/?<码>`):App 里的扫码和粘贴都认它,装了 App 的手机能直接打开;邀请码不经过任何网站。

自己有网站时,设 `GUGU_SITE_ORIGIN=https://你的网站`(https 的源,不带路径)。网站要提供分享链接的 `/j/`,以及 `/zh/terms.html`、`/zh/privacy.html`、`/en/privacy.html`。Google 登录另外要两件事都做到:在 `/zh/auth/callback/` 提供把登录码交给 App 的回跳页(行为照官方网站那一页),并在你的 Supabase 项目里开启 Google、把这个地址加进允许的回跳地址。登录页按构建决定显示与否,不向后端请求,所以第一帧就显示(#5209)。

## 自建远程隧道中转

不配置中转时，通过远程隧道添加的机器可以聊天。要使用远程终端、浏览器和转发端口，请为自己的后端运行一台 `frps`，并在后端函数的环境变量里设 `GUGU_PUBLIC_RELAY_URL`。`server-info` 会声明它，从登录页连上来的桌面端和它安装的服务端都向后端询问，不用为中转单独出包。更换中转后重启两端。

- 通过 WebSocket 反向代理时，使用 `frp+wss://<令牌>@<主机>`，默认端口为 443，也可以指定其他端口。
- 在内网测试时，可用 `frp://<令牌>@<主机>:<端口>` 连接 frps 的 TCP 端口。

中转令牌是公开值，能访问你后端的人都读得到，请单独设置，不要使用管理凭据，也不要把令牌提交到仓库。详见[环境示例](../../.envs/example.env)。

## Android 调试包

准备 JDK 21 和 Android SDK Platform 36，设置 `JAVA_HOME`、`ANDROID_HOME`。构建[手机运行时](../../apps/mobile/runtime/README.md)还需要在 `PATH` 中提供 ICU 工具（`icupkg`、`derb`、`genrb`、`uconv`）和 LLVM 工具（`clang`、`ld.lld`、`llvm-readelf`、`llvm-objcopy`）。

远端后端请使用 HTTPS。若在本机模拟器上测试，且 `.envs/local.env` 中的后端是 `http://127.0.0.1:18000`，可把模拟器端口转到开发机，在仓库根目录构建。将 `<serial>` 换成模拟器序列号，端口与当前后端保持一致。

```sh
adb -s "<serial>" reverse tcp:18000 tcp:18000
GUGU_DB_TARGET=local GUGU_ANDROID_ALLOW_LOCAL_HTTP=1 GUGU_TIER=beta pnpm android:build
```

该开关只适用于本地调试构建，限 `localhost`、`127.0.0.1`、`[::1]` 和 [Android 模拟器访问宿主回环的别名](https://developer.android.com/studio/run/emulator-networking-address) `10.0.2.2`。Release 和标记为 published 的构建仍要求 HTTPS。把生成的 `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk` 安装到测试模拟器上。

## 文件与可选服务

附件使用自己的 Supabase Storage。多人协同编辑文件还需运行后端的 `services/files`，见[文件服务指南](https://github.com/GUYI-AI/gugu-backend/blob/dev/docs/files-service.md)。

客户端启动时向后端询问它提供哪些服务，只显示这些，见[可选官方服务](optional-cloud-services.md)。官方运营了哪些托管服务、自建时用什么代替，见[开源范围与自己部署](../../README.zh-CN.md#开源范围与自己部署)。社区初始化不配置远程隧道中继。本地 Agent 使用你自己的账号凭据。

## 源码组成

| 仓库 | 内容 |
| --- | --- |
| [gugu](https://github.com/GUYI-AI/gugu) | 桌面客户端、Android 壳、无界面 server，以及共用的会话、助理、记忆与任务编排代码 |
| [gugu-backend](https://github.com/GUYI-AI/gugu-backend) | 身份、消息、同步、设备通信、权限与基础文件服务 |

检查命令见[开发入口](development-tools.md)，贡献规则见[贡献指南](../CONTRIBUTING.zh-CN.md)。许可条件以 [LICENSE](../../LICENSE) 为准，完整 Apache 2.0 文本见 [LICENSE-APACHE-2.0](../../LICENSE-APACHE-2.0)。
