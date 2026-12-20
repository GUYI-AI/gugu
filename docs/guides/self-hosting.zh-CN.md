# 自己部署咕咕

[English](self-hosting.md) | 简体中文

用自己的 Supabase 项目保存账号、消息与附件，从源码运行客户端，并使用本机 Agent CLI 的登录或自己的模型 API 配置。

## 准备

- Git、[`.node-version`](../../.node-version) 指定的 Node 和 [`package.json`](../../package.json) 指定的 pnpm。
- macOS 上的 Xcode 命令行工具，用于编译原生模块。
- 自己账号下全新、专用的 Supabase 项目，以及用于登录验证码的 SMTP 发信服务。
- 本机安装并登录的 Claude Code、Codex 等 Agent CLI，或自己的模型 API 配置。

## 安装社区后端

将客户端与社区后端放在相邻目录：

```sh
git clone --branch dev https://github.com/GUYI-AI/gugu.git
git clone --branch dev https://github.com/GUYI-AI/gugu-supabase.git
```

按后端的[自部署指南](https://github.com/GUYI-AI/gugu-supabase/blob/dev/docs/self-hosting.md)准备项目、配置 SMTP，并在本机设置 `SUPABASE_PROJECT_REF` 和 `SUPABASE_ACCESS_TOKEN`。然后初始化：

```sh
cd gugu-supabase
pnpm install --frozen-lockfile
pnpm run setup --client-dir ../gugu
```

这里的 `setup` 是仓库脚本，需要写成 `pnpm run setup`；`pnpm setup` 是 pnpm 自带命令。初始化会写入客户端 `.envs/local.env`，其中只有公共连接配置；管理令牌留在本机环境中，不放进客户端或 Git。

## 启动客户端

```sh
cd ../gugu
pnpm install --frozen-lockfile
pnpm rebuild:native
GUGU_DB_TARGET=local bash scripts/dev/dev-app.sh
```

每次安装依赖后执行 `rebuild:native`，为 Electron 编译原生模块。`GUGU_DB_TARGET=local` 选择 `.envs/local.env`；启动脚本设置隔离的 `GUGU_HOME` 和 `GUGU_USER_DATA_DIR`，并打印目录、调试端口与日志位置。开发目录自定义方式见[开发入口](development-tools.md)。

登录并完成引导后，沿用本机 CLI 的登录，或在设置 → 订阅中连接自己的认证，再创建本地 Agent。

## 无界面 server(经 SSH 添加机器)

设置 → 设备 → 添加 server 会经 SSH 在另一台机器上装咕咕 server。一个 server 安装包是为一个后端构建的,只能登录构建它时连的那个后端。官方下载站只提供连官方后端的包,所以自建的咕咕要有自己的 server 安装包。安装程序在启用任何东西之前会核对这一点:下载站给的包连的是别的后端,就停下来并提示「下载站提供的咕咕 server 连的是另一个后端」,那台机器上什么都不改。

托管自己的安装包:

1. 选一个放安装包的静态 HTTPS 地址,比如 `https://downloads.example.com/gugu/server`,构建客户端时导出它:`export GUGU_SERVER_DOWNLOAD_BASE=https://downloads.example.com/gugu/server`。构建会把它和后端地址一起烘进去;桌面从这里装,装好的 server 也从这里取更新。
2. 连着你的后端构建:`GUGU_DB_TARGET=local pnpm build:app`。
3. 在要提供的每个平台(Linux x64、Linux arm64、macOS)上,在构建好的 checkout 里运行 `node scripts/build/build-gugu-server.mjs`,得到 `release/server/gugu-server-<版本>-<系统>-<架构>.tar.gz` 和对应的 `.sha256`。原生模块按运行它的机器编译,所以每个平台在本平台上打。
4. 按下面的布局放到这个地址下。连官方生产后端以外任何后端的构建都用 `beta` 通道:

   ```text
   <地址>/beta/install.sh                      scripts/gugu-server/install.sh 的副本
   <地址>/beta/<系统>-<架构>.txt               一行:<版本> <sha256> <安装包地址>
   <地址>/<版本>/<系统>-<架构>.txt             同一行,钉在这一版上
   <地址>/<版本>/gugu-server-<版本>-<系统>-<架构>.tar.gz
   ```

   `<系统>-<架构>` 是 `linux-x64`、`linux-arm64` 或 `darwin-arm64`。发新版时先传这一版的文件,再改通道那一行;装好的 server 从那里取到它。

没有自己的安装包,连你后端的桌面就不能经 SSH 添加 server。被添加的机器也要能访问你的后端地址。没有后端标识的 server 包(0.3.1 以前的版本)核对不了,桌面不会装它;请发布用当前源码构建的包。

## 你的网站(分享链接、Google 登录、条款页)

分享与二维码链接、Google 登录的回跳页、服务条款与隐私政策、发布说明和计费面板都在同一个网站上,构建时用 `GUGU_SITE_ORIGIN` 设定,和后端地址放在一起。不设就是官方网站。后端没有自己的网站时,在 `.envs/local.env` 里把它设成空:

```sh
GUGU_SITE_ORIGIN=
```

没有网站的构建不显示条款与隐私那一行,没有发布说明,也没有 Google 登录(邮箱验证码照常可用)。分享与二维码链接用 App 自己的链接形式(`gugu://open/j/?<码>`):App 里的扫码和粘贴都认它,装了 App 的手机能直接打开;邀请码不经过任何网站。

自己有网站时,设 `GUGU_SITE_ORIGIN=https://你的网站`(https 的源,不带路径)。网站要提供分享链接的 `/j/`,以及 `/zh/terms.html`、`/zh/privacy.html`、`/en/privacy.html`。Google 登录另外要两件事都做到:在 `/zh/auth/callback/` 提供把登录码交给 App 的回跳页(行为照官方网站那一页),并在你的 Supabase 项目里开启 Google、把这个地址加进允许的回跳地址。登录页按构建决定显示与否,不向后端请求,所以第一帧就显示(#5209)。

## 文件与可选服务

附件使用自己的 Supabase Storage。多人协同编辑文件还需运行后端的 `services/files`，见[文件服务指南](https://github.com/GUYI-AI/gugu-supabase/blob/dev/docs/files-service.md)。

社区后端不运行任何官方服务（云托管、官方模型、计费、团队组织、移动推送）。客户端启动时向后端询问它运行哪些服务，只显示这些，见[可选官方服务](optional-cloud-services.md)。社区初始化也不配置远程隧道中继。本地 Agent 使用自己的认证。官方托管、模型网关、支付和隧道中继的服务端不在下面两个公开仓库中。

## 源码组成

| 仓库 | 内容 |
| --- | --- |
| [gugu](https://github.com/GUYI-AI/gugu) | 桌面客户端、Android 壳、无界面 server，以及共用的会话、助理、记忆与任务编排代码 |
| [gugu-supabase](https://github.com/GUYI-AI/gugu-supabase) | 身份、消息、同步、设备通信、权限与基础文件服务 |

检查命令见[开发入口](development-tools.md)，贡献规则见[贡献指南](../../CONTRIBUTING.zh-CN.md)。许可条件以 [LICENSE](../../LICENSE) 为准，完整 Apache 2.0 文本见 [LICENSE-APACHE-2.0](../../LICENSE-APACHE-2.0)。
