# 参与咕咕开发

[English](CONTRIBUTING.md)

1. 请在 [GitHub Discussions](https://github.com/GUYI-AI/gugu/discussions) 反馈问题、提问或讨论改动建议。
2. Fork 本仓库，从最新的 `dev` 创建分支。
3. Node.js 使用 `.node-version` 指定的版本，pnpm 使用 `package.json` 指定的版本。在仓库根目录运行 `pnpm install --frozen-lockfile`，再运行 `pnpm typecheck`、`pnpm lint` 和 `pnpm test:unit`。
   修改数据库相关代码时，另跑 `pnpm session:test:db`。修改浏览器界面时，运行 `pnpm exec playwright install chromium` 和 `pnpm test:browser`。
4. 向 `dev` 提交 PR，说明改了什么，以及如何验证。

上架 App 请按[市场投稿指南](https://github.com/GUYI-AI/gugu-apps#publish-a-local-app)操作。

根据 [Apache License 2.0](LICENSE) 第 5 条，除非你明确另有声明，你为纳入咕咕而主动提交的贡献也适用该许可。另行签订的贡献协议仍然有效。
