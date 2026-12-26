# Desktop session quickstart

Start at the repository root. [Community setup](../../../docs/guides/ONBOARDING.md)
covers the backend, the Node version in `.node-version` and the package manager in
`package.json`. The root `package.json` holds the scripts, nearly all devDependencies and
part of the runtime dependencies; each workspace (`apps/desktop`, `apps/mobile`,
`packages/*`) lists its own runtime dependencies in its own `package.json`. Run the
scripts below from the root.

## Development

After configuring your own backend, install dependencies and start an isolated instance.

```sh
pnpm install --frozen-lockfile
pnpm rebuild:native
GUGU_DB_TARGET=local bash scripts/dev/dev-app.sh
```

The launcher sets the instance directories before running the development
script. After native dependency changes, run `pnpm rebuild:native` again.
For a local desktop build, run `GUGU_DB_TARGET=local pnpm build:app`.

## Validation

Follow the [contribution checks](../../../docs/CONTRIBUTING.md). Use
[Testing and validation](workflows/testing.md) to choose the session database,
migration or browser projects. The root `pnpm test` runs the integration
project. Use `pnpm test:unit` for unit tests.
