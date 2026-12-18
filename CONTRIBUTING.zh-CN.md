# 参与咕咕开发

[English](CONTRIBUTING.md)

1. 请在 [GitHub Discussions](https://github.com/GUYI-AI/gugu/discussions) 反馈问题、提问或讨论改动建议。
2. Fork 本仓库，从最新的 `dev` 创建分支。
3. Node.js 使用 `.node-version` 指定的版本，pnpm 使用 `package.json` 指定的版本。在仓库根目录运行 `pnpm install --frozen-lockfile`，再运行 `pnpm typecheck`、`pnpm lint` 和 `pnpm test:unit`。
   修改数据库相关代码时，另跑 `pnpm session:test:db`。修改浏览器界面时，运行 `pnpm exec playwright install chromium` 和 `pnpm test:browser`。
   CI 还会运行 `node scripts/checks/frozen-file-statements.mts`，`pnpm lint` 不包含它：`scripts/checks/frozen-file-statements-baseline.json` 里列出的文件不许变大（按语句和 JSX 元素计，不按行）。
4. 向 `dev` 提交 PR，说明改了什么，以及如何验证。

上架 App 请按[市场投稿指南](https://github.com/GUYI-AI/gugu-apps#publish-a-local-app)操作。
