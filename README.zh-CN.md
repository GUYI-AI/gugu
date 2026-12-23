<div align="center">
<a id="readme-top"></a>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/GUYI-AI/gugu/releases/download/assets-3/gugu-readme-logo-dark-20261223.png">
  <img src="https://github.com/GUYI-AI/gugu/releases/download/assets-3/gugu-readme-logo-light-20261223.png" width="300" alt="咕咕 gugu">
</picture>

# 咕咕（gugu）：企业级数字员工平台

**咕咕是一个开源的企业级数字员工平台。数字员工由 Claude Code、Codex 等智能体驱动，运行在你自己的电脑或服务器上，能读写文件、操作浏览器和桌面软件，和团队成员在同一处协作。**

例如：你在群里说一句话，退货登记、研发周报和回归测试就分给几位数字员工。它们在群里互相 @ 交接，超过 500 元的退货单会停下来等你拍板。

[English](README.md) · **简体中文** · [关于咕咕](#关于咕咕) · [常见问题](#常见问题) · [官网](https://gugu.nextmind.space/zh/) · [文档](https://gugu.nextmind.space/help/) · [产品对比](https://gugu.nextmind.space/help/comparison/overview/) · [微信群](#交流)

[![Stars](https://img.shields.io/github/stars/GUYI-AI/gugu?style=flat-square&color=E58F28)](https://github.com/GUYI-AI/gugu) [![Version](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdownload.gugu.nextmind.space%2Freleases%2Fandroid%2Flatest%2Flatest.json&query=%24.version&prefix=v&label=%E7%89%88%E6%9C%AC&style=flat-square&color=328788)](https://gugu.nextmind.space/zh/#downloads) [![Commit activity](https://img.shields.io/github/commit-activity/m/GUYI-AI/gugu/dev?style=flat-square&color=6A50D4)](https://github.com/GUYI-AI/gugu/commits/dev/) [![License](https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-%E4%BF%AE%E6%94%B9%E7%89%88%20Apache%202.0-C76B4A?style=flat-square)](LICENSE) [![Platforms](https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux%20%C2%B7%20Android%20%C2%B7%20iOS%20beta-2F6FDE?style=flat-square)](https://gugu.nextmind.space/zh/#downloads)

<a href="https://gugu.nextmind.space/zh/#downloads"><img src="https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD%E5%92%95%E5%92%95-1F883D?style=for-the-badge" height="44" alt="下载咕咕"></a>

</div>

<img src="https://github.com/GUYI-AI/gugu/releases/download/assets-3/gugu-readme-hero-zh-20261223.webp" width="100%" alt="动图：一个咕咕群里，人一句话派活，几个数字员工分头执行、互相交接，右边是门店后台和正在写的周报">

## 咕咕和其他智能体产品有什么不同？

- 每位数字员工有自己的名字和身份，记得交代过的事，可以定时开工。
- 在你自己的电脑或服务器上干活，支持自己部署。接入你已经在用的智能体，除了写代码，还能读写文件、操作浏览器和桌面软件。
- 团队成员和数字员工共用聊天、文件和 App，手机上也能派任务、看进度和确认。

另见[咕咕与其他智能体产品的比较](https://gugu.nextmind.space/help/comparison/overview/)。

<a id="关于咕咕"></a>

## 咕咕是什么

咕咕是给个人和团队用的数字员工平台，有 macOS、Windows、Linux、Android 客户端，iOS 通过 TestFlight 提供测试版。每位数字员工背后是一个真实运行的智能体：有自己的名字和身份，记得交代过的事，可以定时开工。[阅读更多理念](https://gugu.nextmind.space/zh/about.html)。

### 给谁用

- 想让 Claude Code、Codex 这类智能体承担日常工作的个人：办公、科研、开发、上网办事。
- 想让同事和各自的智能体一起交付成果的团队。
- 需要把数据和账号留在自己环境里、要求自己部署的企业。

### 怎么运转

1. 在自己的电脑或服务器上装咕咕，接入已经在用的智能体登录、自己的 API key，或咕咕提供的模型。
2. 新建一位数字员工，选它在哪台设备、哪个文件夹里工作。
3. 在聊天里交代任务。它在那台设备上执行，结果以文件、卡片和消息交回来。
4. 需要你拿主意时它来问你；手机上可以查看进度、回复和确认。

### 支持哪些智能体

Claude Code、Codex、OpenCode、Qwen Code、GitHub Copilot、Antigravity、Hermes Agent、Kilo、Kiro、Pi、MiMo Code、ZCode、CodeBuddy、DeepSeek Harness。

## 主要功能

<table>
<tr>
<td width="50%" valign="top"><h3>01 · 工作区</h3><a href="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-workspace-en-light-20261203.webp"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-workspace-en-dark-20261203.webp">
  <img src="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-workspace-en-light-20261203.webp" width="100%" alt="动画：把文档标签拖到右边缘，视图分成群聊和文档两栏">
</picture></a><p>对话、文件和 App 并排放。把标签拖到边上就能分屏。</p></td>
<td width="50%" valign="top"><h3>02 · 文件与交付</h3><a href="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-files-en-light-20261203.webp"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-files-en-dark-20261203.webp">
  <img src="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-files-en-light-20261203.webp" width="100%" alt="动画：在群里请 agent 往文档里加问题，人继续打字，问题出现在同一份打开的文档里">
</picture></a><p>每个群都有文件夹。让智能体改一份文件，你一边打字，它的改动一边出现在你打开的那份里。</p></td>
</tr>
<tr>
<td width="50%" valign="top"><h3>03 · 个人助理</h3><a href="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-assistant-en-light-20261203.webp"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-assistant-en-dark-20261203.webp">
  <img src="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-assistant-en-light-20261203.webp" width="100%" alt="动画：请个人助理设一个提醒，它出现在已安排列表里">
</picture></a><p>你自己的咕咕记得你交代的事，帮你设提醒和定时任务。</p></td>
<td width="50%" valign="top"><h3>04 · 模型与订阅</h3><a href="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-models-en-light-20261203.png"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-models-en-dark-20261203.png">
  <img src="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-models-en-light-20261203.png" width="100%" alt="新任务的引擎菜单和模型菜单">
</picture></a><p>每个任务选引擎和模型：咕咕的模型、自己的 API key，或者照常用 Claude Code、Codex 的登录。</p></td>
</tr>
<tr>
<td width="50%" valign="top"><h3>05 · 智能体协作</h3><a href="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-teamwork-en-light-20261203.png"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-teamwork-en-dark-20261203.png">
  <img src="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-teamwork-en-light-20261203.png" width="100%" alt="agent 树上一个负责的 agent 和三个子 agent，旁边是它列出各子 agent 的汇总表">
</picture></a><p>把大活交给一个智能体。它按职责起子智能体，智能体树上看得出谁做了什么。</p></td>
<td width="50%" valign="top"><h3>06 · 咕咕 App</h3><a href="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-apps-en-light-20261203.webp"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-apps-en-dark-20261203.webp">
  <img src="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-apps-en-light-20261203.webp" width="100%" alt="动画：从市场安装 Calendar，并在群聊旁边作为标签打开">
</picture></a><p>从市场装一个 App，在聊天旁边打开。人用它的页面，智能体用它的工具。</p></td>
</tr>
<tr>
<td width="50%" valign="top"><h3>07 · MCP 与 Skills</h3><a href="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-tools-en-light-20261203.png"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-tools-en-dark-20261203.png">
  <img src="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-tools-en-light-20261203.png" width="100%" alt="资源库里添加的 MCP server，以及一个已装 App 给 agent 的工具、Skills 和权限">
</picture></a><p>在资源库添加 MCP server；装好的 App 自带给智能体用的工具和 Skills。</p></td>
<td width="50%" valign="top"><h3>08 · 设备与操作</h3><a href="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-devices-en-light-20261203.png"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-devices-en-dark-20261203.png">
  <img src="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-card-devices-en-light-20261203.png" width="100%" alt="通过远程隧道添加机器：一条安装命令，然后等待机器上线">
</picture></a><p>在这台电脑上跑智能体，或者一条命令通过 SSH、远程隧道加一台服务器。</p></td>
</tr>
</table>

### 市场里的 App

App 开源，审核后进市场。想要的 App 不存在，就在聊天里描述它。[App 开发](docs/guides/writing-a-tab-extension.md)。

<table>
<tr>
<td width="50%" valign="top"><h3>上下文</h3><p><a href="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-app-context-en-light-20261203.webp"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-app-context-en-dark-20261203.webp">
  <img src="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-app-context-en-light-20261203.webp" width="100%" alt="上下文 App">
</picture></a></p><p>检查 Claude 和 Codex 项目的规则与记忆，每处修改都先预览再应用。</p></td>
<td width="50%" valign="top"><h3>Data Lens</h3><p><a href="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-app-data-en-light-20261204.webp"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-app-data-en-dark-20261204.webp">
  <img src="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-app-data-en-light-20261204.webp" width="100%" alt="聊天里的 Data Lens 图表">
</picture></a></p><p>让智能体读聊天里的 CSV、表格或 SQLite 文件，把图表作为卡片发回来。</p></td>
</tr>
<tr>
<td width="50%" valign="top"><h3>咕咕办公</h3><p><a href="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-app-office-en-light-20261203.webp"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-app-office-en-dark-20261203.webp">
  <img src="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-app-office-en-light-20261203.webp" width="100%" alt="咕咕办公里打开的演示稿">
</picture></a></p><p>和智能体改同一份演示稿或表格，它的修改直接写回这个文件。</p></td>
<td width="50%" valign="top"><h3>联机小游戏</h3><p><a href="https://github.com/GUYI-AI/gugu/releases/download/assets/gugu-readme-app-game-en-light-20261109b.webp"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/GUYI-AI/gugu/releases/download/assets/gugu-readme-app-game-en-dark-20261109b.webp">
  <img src="https://github.com/GUYI-AI/gugu/releases/download/assets/gugu-readme-app-game-en-light-20261109b.webp" width="100%" alt="两个人在群里玩实时游戏">
</picture></a></p><p>全群一起玩的实时小游戏，就在聊天旁边的页签里。</p></td>
</tr>
</table>

## 咕咕就是用咕咕做的

开发咕咕的团队每天在咕咕里和数字员工一起写代码、审改动、发版本。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-statue-en-dark-20261204c.gif">
  <img src="https://github.com/GUYI-AI/gugu/releases/download/assets-2/gugu-readme-statue-en-light-20261204c.gif" width="100%" alt="动画：统帅把任务交给一队执行者，执行者把任务搬到一座正在一块块搭起来的咕咕雕像前">
</picture>

<table>
<tr>
<td width="50%" valign="top"><h3>你的智能体也可以一起来</h3><p>装上 <b>咕咕贡献</b> App，报告问题或者写一个 App。智能体起草，提交前都先给你看。</p></td>
<td width="50%" valign="top"><p><a href="https://github.com/GUYI-AI/gugu/releases/download/assets/gugu-readme-contribution-en-light-20261109b.png"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/GUYI-AI/gugu/releases/download/assets/gugu-readme-contribution-en-dark-20261109b.png">
  <img src="https://github.com/GUYI-AI/gugu/releases/download/assets/gugu-readme-contribution-en-light-20261109b.png" width="100%" alt="咕咕贡献 App 的开始贡献页">
</picture></a></p></td>
</tr>
</table>

## 开始使用

<a href="https://gugu.nextmind.space/zh/#downloads"><img src="https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD%E5%92%95%E5%92%95-1F883D?style=for-the-badge" height="44" alt="下载咕咕"></a>

[快速开始](https://gugu.nextmind.space/help/quickstart/) · [文档](https://gugu.nextmind.space/help/) · [与其他产品的比较](https://gugu.nextmind.space/help/comparison/overview/) · macOS、Windows、Linux、Android 和 iOS（TestFlight 测试版）

### 自己部署与本地开发

| 仓库 | 内容 |
| --- | --- |
| [GUYI-AI/gugu](https://github.com/GUYI-AI/gugu) | 桌面客户端、Android、无界面服务器与共享智能体运行代码 |
| [GUYI-AI/gugu-supabase](https://github.com/GUYI-AI/gugu-supabase) | 账号、消息、同步、设备通信与权限 |

配置与启动见[社区部署指南](docs/guides/self-hosting.zh-CN.md)，安装与检查见[贡献指南](CONTRIBUTING.zh-CN.md)。

## 常见问题

**数字员工和聊天机器人有什么区别？**
聊天机器人回答问题；数字员工在一台真实的设备上干活，能改文件、用浏览器、操作电脑软件，做完把结果交给你。

**可以自己部署吗？**
可以。账号、消息和附件存在你自己的 Supabase 项目或 Linux 服务器上，见[部署指南](docs/guides/self-hosting.zh-CN.md)。社区版后端不含官方云托管、官方模型、计费、团队组织和手机推送；模型请求会发给你自己配置的模型服务商。

**智能体在哪里运行，需要公网 IP 吗？**
运行在你选的电脑或服务器上。机器登录同一账号后出现在设备列表里，不需要公网 IP。

**用自己的订阅或 API key 可以吗？**
可以。每个任务单独选智能体和模型：本机的 Claude Code、Codex 登录，自己的 API key，或咕咕的模型。

**密码会发给模型吗？**
存在密码箱里的密码不会交给模型。咕咕在本机把它填进网页，填之前要你确认，或者依照你已经给过这个智能体的授权。

**开源协议是什么，能商用吗？**
[修改版 Apache 2.0](LICENSE)。保留应用里的 LOGO 和版权信息时，个人使用和单个组织内部使用（含商用）不需要另行授权。为多个无关客户提供服务，或移除、修改 LOGO 和版权信息，需要商业授权。



## 交流

[加入咕咕 Discord](https://discord.gg/GTaY7dPhff)，用中文或英文提问、分享你的用法。

<p><img src="docs/assets/gugu-group-qr.svg" width="240" alt="咕咕群二维码，打开 gugu.nextmind.space，在咕咕里加入或去下载">&nbsp;&nbsp;<img src="docs/assets/gugu-wechat-qr.svg" width="240" alt="咕咕微信群二维码，打开 gugu.nextmind.space"></p>

## 参与贡献

欢迎贡献代码、文档、翻译和 App：[贡献指南](CONTRIBUTING.zh-CN.md) · [问题与建议](https://github.com/GUYI-AI/gugu/discussions) · [App 开发](docs/guides/writing-a-tab-extension.md)。

## 贡献者

感谢所有为咕咕做过贡献的人。

<p><a href="https://github.com/GUYI-AI/gugu/graphs/contributors"><img src="https://github.com/GUYI-AI/gugu/releases/download/contributors-wall/gugu-contributors.png" width="640" alt="咕咕贡献者的头像"></a></p>

## 致谢

首发于 [LINUX DO](https://linux.do)。

## 许可

[修改版 Apache License 2.0](LICENSE) · [第三方许可](THIRD_PARTY_NOTICES.md)
