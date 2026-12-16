# Contributing to Gugu

[简体中文](CONTRIBUTING.zh-CN.md)

1. Report bugs, ask questions or propose changes in [GitHub Discussions](https://github.com/GUYI-AI/gugu/discussions).
2. Fork the repository and branch from the latest `dev`.
3. Use the Node.js version in `.node-version` and the pnpm version in `package.json`. From the repository root, run `pnpm install --frozen-lockfile`, then `pnpm typecheck`, `pnpm lint` and `pnpm test:unit`.
   For database changes, also run `pnpm session:test:db`. For browser UI changes, run `pnpm exec playwright install chromium` and `pnpm test:browser`.
4. Open a pull request targeting `dev`. Describe the change and how you tested it.

To publish an App, follow the [market submission guide](https://github.com/GUYI-AI/gugu-apps#publish-a-local-app).

Under section 5 of the [Apache License 2.0](LICENSE), contributions you intentionally submit for inclusion in Gugu are licensed on the same terms unless you explicitly state otherwise. Any separate contribution agreement remains in effect.
