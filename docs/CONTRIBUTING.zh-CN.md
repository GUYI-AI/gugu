# 参与咕咕开发

[English](CONTRIBUTING.md)

## 提问或报错

先在[讨论区](https://github.com/GUYI-AI/gugu/discussions)搜报错原文。如果旧办法没用，请说清哪一步与原帖不同。新问题可以发到[问答区](https://github.com/GUYI-AI/gugu/discussions/categories/q-a)，写清以下三点。

- 操作系统和咕咕版本。
- 做了什么，原本期待什么，实际看到什么。
- 别人用示例数据也能重现问题的最少步骤。

请勿贴出令牌、私人文件和未脱敏的日志。怀疑是安全漏洞时，先问管理员该怎样上报，再提供细节。

## 第一次参与

不写代码也能帮忙。照着教程点一遍，核对翻译和界面是否一致，或用示例数据复测一条报错。回原帖说清你试了哪一步、结果怎样即可。

## 提交改动

1. 请在 [GitHub Discussions](https://github.com/GUYI-AI/gugu/discussions) 反馈问题、提问或讨论改动建议。
2. Fork 本仓库，从最新的 `dev` 创建分支。
3. Node.js 使用 `.node-version` 指定的版本，pnpm 使用 `package.json` 指定的版本。在仓库根目录运行 `pnpm install --frozen-lockfile`，再运行 `pnpm typecheck`、`pnpm lint` 和 `pnpm test:unit`。
   修改数据库相关代码时，另跑 `pnpm session:test:db`。修改浏览器界面时，运行 `pnpm exec playwright install chromium` 和 `pnpm test:browser`。
   CI 还会运行 `node scripts/checks/frozen-file-statements.mts`，`pnpm lint` 不包含它：`scripts/checks/frozen-file-statements-baseline.json` 里列出的文件不许变大（按语句和 JSX 元素计，不按行）。
   打桌面安装包还需要 [Go](https://go.dev/dl/)，用来编 `apps/desktop/turn-relay` 里的中转；开发运行时用 `pnpm build:turn-relay` 编一份。
4. 向 `dev` 提交 PR，说明改了什么，以及如何验证。

提交即表示同意 [LICENSE](../LICENSE) 里的贡献者条款（第 2 条）。

上架 App 请按[市场投稿指南](https://github.com/GUYI-AI/gugu-apps#publish-a-local-app)操作。
