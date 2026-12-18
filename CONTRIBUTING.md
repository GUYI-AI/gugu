# Contributing to Gugu

[简体中文](CONTRIBUTING.zh-CN.md)

1. Report bugs, ask questions or propose changes in [GitHub Discussions](https://github.com/GUYI-AI/gugu/discussions).
2. Fork the repository and branch from the latest `dev`.
3. Use the Node.js version in `.node-version` and the pnpm version in `package.json`. From the repository root, run `pnpm install --frozen-lockfile`, then `pnpm typecheck`, `pnpm lint` and `pnpm test:unit`.
   For database changes, also run `pnpm session:test:db`. For browser UI changes, run `pnpm exec playwright install chromium` and `pnpm test:browser`.
   CI also runs `node scripts/checks/frozen-file-statements.mts`, which `pnpm lint` does not include: the files listed in `scripts/checks/frozen-file-statements-baseline.json` may not grow (counted in statements and JSX elements, not lines).
4. Open a pull request targeting `dev`. Describe the change and how you tested it.

To publish an App, follow the [market submission guide](https://github.com/GUYI-AI/gugu-apps#publish-a-local-app).
