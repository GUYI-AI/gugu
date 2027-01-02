# Contributing to Gugu

[简体中文](CONTRIBUTING.zh-CN.md)

## Ask a question or report a bug

Search [Discussions](https://github.com/GUYI-AI/gugu/discussions) for your exact error first. If a suggested fix failed, say which step differed. For a new report, open [Q&A](https://github.com/GUYI-AI/gugu/discussions/categories/q-a) and include:

- Your operating system and Gugu version.
- What you tried, the result you expected, and what you saw instead.
- The shortest steps someone else can follow with sample data.

Leave out access tokens, personal files, and private logs. For a suspected vulnerability, ask an administrator how to report it before sharing details.

## Make a first contribution

You can help without writing code. Check a guide against the current app, compare its translation with the screen, or try a reported issue with sample data. Reply in the existing discussion with the step you tested and what happened.

## Send a pull request

1. Report bugs, ask questions or propose changes in [GitHub Discussions](https://github.com/GUYI-AI/gugu/discussions).
2. Fork the repository and branch from the latest `dev`.
3. Use the Node.js version in `.node-version` and the pnpm version in `package.json`. From the repository root, run `pnpm install --frozen-lockfile`, then `pnpm typecheck`, `pnpm lint` and `pnpm test:unit`.
   For database changes, also run `pnpm session:test:db`. For browser UI changes, run `pnpm exec playwright install chromium` and `pnpm test:browser`.
   CI also runs `node scripts/checks/frozen-file-statements.mts`, which `pnpm lint` does not include: the files listed in `scripts/checks/frozen-file-statements-baseline.json` may not grow (counted in statements and JSX elements, not lines).
   Building the desktop package also needs [Go](https://go.dev/dl/), for the relay in `apps/desktop/turn-relay`; `pnpm build:turn-relay` builds it for a development run.
4. Open a pull request targeting `dev`. Describe the change and how you tested it.

By submitting a contribution you agree to the contributor terms (clause 2) in [LICENSE](../LICENSE).

To publish an App, follow the [market submission guide](https://github.com/GUYI-AI/gugu-apps#publish-a-local-app).
