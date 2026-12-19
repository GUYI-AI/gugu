# 改咕咕的代码，从哪里看起

[English](repository-map.md)

| 要改什么 | 从哪里开始 | 接着看 |
| --- | --- | --- |
| 桌面界面 | [apps/desktop/src](../apps/desktop/src/) | [App.tsx](../apps/desktop/src/App.tsx) 和[界面组件](../apps/desktop/src/components/) |
| 群和文件 | [群组件](../apps/desktop/src/components/groups/) | [会话组件](../apps/desktop/src/components/chat/) |
| 任务 | [工作区](../apps/desktop/src/session/renderer/app/workspace.tsx) | [任务运行时](../packages/session-runtime/src/) |
| 手机界面 | [共用界面](../apps/desktop/src/mobile/) | [移动端项目](../apps/mobile/) |
| 启动 | [桌面入口](../apps/desktop/electron/window-entry.ts)或[无界面入口](../apps/desktop/electron/server-entry.ts) | [主进程](../apps/desktop/electron/main.ts) |
| 测试 | [单元测试](../tests/unit/) | [端到端测试](../tests/e2e/) |

例如，任务跑到了另一台电脑上。先看工作区选了哪台设备，再依次看[界面发出的调用](../apps/desktop/src/session/renderer/lib/ipc.ts)、[预加载脚本](../apps/desktop/electron/preload.ts)和[会话路由](../apps/desktop/electron/session/main/rpc.ts)收到的设备信息。

从最新的 `dev` 建分支。按[贡献指南](../CONTRIBUTING.zh-CN.md)完成检查，再向 `dev` 提交改动。
