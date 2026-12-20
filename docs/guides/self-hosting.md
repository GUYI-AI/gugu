# Run Gugu yourself

English | [简体中文](self-hosting.zh-CN.md)

Store accounts, messages and attachments in your own Supabase project, run the client from source, and use your local Agent CLI login or your own model API configuration.

## Prerequisites

- Git, the Node version in [`.node-version`](../../.node-version), and the pnpm version in [`package.json`](../../package.json).
- On macOS, Xcode command line tools to compile native modules.
- A new, dedicated Supabase project under your own account, and an SMTP service for sign-in codes.
- An installed and authenticated Agent CLI, such as Claude Code or Codex, or your own model API configuration.

## Install the community backend

Clone the client and community backend into neighboring directories:

```sh
git clone --branch dev https://github.com/GUYI-AI/gugu.git
git clone --branch dev https://github.com/GUYI-AI/gugu-supabase.git
```

Follow the backend's [self-hosting guide](https://github.com/GUYI-AI/gugu-supabase/blob/dev/docs/self-hosting.md) to prepare the project, configure SMTP, and set `SUPABASE_PROJECT_REF` and `SUPABASE_ACCESS_TOKEN` locally. Then initialize it:

```sh
cd gugu-supabase
pnpm install --frozen-lockfile
pnpm run setup --client-dir ../gugu
```

Here, `setup` is a repository script, so use `pnpm run setup`; `pnpm setup` is pnpm's built-in command. Initialization writes the client's `.envs/local.env` with public connection settings only. Keep administration tokens in your local environment, outside the client and Git.

## Start the client

```sh
cd ../gugu
pnpm install --frozen-lockfile
pnpm rebuild:native
GUGU_DB_TARGET=local bash scripts/dev/dev-app.sh
```

Run `rebuild:native` after each dependency installation to compile native modules for Electron. `GUGU_DB_TARGET=local` selects `.envs/local.env`; the launch script sets isolated `GUGU_HOME` and `GUGU_USER_DATA_DIR` paths and prints the directories, debugging port and log location. See [development tools](development-tools.md) to customize the development directories.

After signing in and completing onboarding, use your local CLI login or connect your credentials under Settings → Subscriptions, then create a local Agent.

## Headless servers (add a machine over SSH)

Settings → Devices → Add server installs Gugu server on another machine over SSH. A server package is built for one backend: it can only sign in to the backend the build used. The official download site serves packages for the official backends only, so a self-hosted Gugu needs its own server packages. The installer checks this before it activates anything. If the download site serves a package for another backend, installation stops with "The download site offers Gugu server for a different backend", and nothing is changed on the machine.

To host your own packages:

1. Choose a static HTTPS location for them, for example `https://downloads.example.com/gugu/server`, and export it when you build the client: `export GUGU_SERVER_DOWNLOAD_BASE=https://downloads.example.com/gugu/server`. The build bakes it next to your backend URL. The desktop installs from there, and the installed server takes its own updates from there.
2. Build with your backend: `GUGU_DB_TARGET=local pnpm build:app`.
3. On each platform you want to serve (Linux x64, Linux arm64, macOS), run `node scripts/build/build-gugu-server.mjs` in that built checkout. It writes `release/server/gugu-server-<version>-<os>-<arch>.tar.gz` and its `.sha256`. Native modules are compiled for the machine it runs on, so build each platform on that platform.
4. Publish them under the base. A build for any backend other than the official production one uses the `beta` channel:

   ```text
   <base>/beta/install.sh                      copy of scripts/gugu-server/install.sh
   <base>/beta/<os>-<arch>.txt                 one line: <version> <sha256> <package URL>
   <base>/<version>/<os>-<arch>.txt            the same line, pinned to this version
   <base>/<version>/gugu-server-<version>-<os>-<arch>.tar.gz
   ```

   `<os>-<arch>` is `linux-x64`, `linux-arm64` or `darwin-arm64`. To release a new version, upload its files and then replace the channel line; installed servers pick it up from there.

Without your own packages, a desktop built for your backend cannot add servers over SSH. The machine you add also needs to reach your backend URL. A server package without a backend identity (versions before 0.3.1) cannot be checked, so the desktop does not install one; publish packages built from current sources.

## Your website (share links, Google sign-in, legal pages)

Share and QR links, the Google sign-in return page, the terms and privacy pages, release notes and the billing dashboard all live on one website, set at build time with `GUGU_SITE_ORIGIN`, next to your backend URL. Unset, it is the official site. For a backend without a website of its own, set it to empty in `.envs/local.env`:

```sh
GUGU_SITE_ORIGIN=
```

A build with no site shows no terms or privacy line, no release notes and no Google sign-in (email codes work as before). Share and QR links use the App's own link form (`gugu://open/j/?<code>`): the in-app scanner and a paste read them, and a phone with the App opens them. No invite code goes to a website.

If you host a site, set `GUGU_SITE_ORIGIN=https://your.site` (an https origin, no path). It must serve `/j/` for share links and `/zh/terms.html`, `/zh/privacy.html` and `/en/privacy.html`. Google sign-in additionally needs both of these: the handoff page at `/zh/auth/callback/`, which passes the code to the App (see the official site's page for its behavior), and Google enabled in your Supabase project with that URL allowed as a redirect. The login page decides this from the build, not from a request to your backend, so it shows on the first frame (#5209).

## Files and optional services

Attachments use your own Supabase Storage. Collaborative file editing also requires the backend's `services/files`; see the [file service guide](https://github.com/GUYI-AI/gugu-supabase/blob/dev/docs/files-service.md).

A community backend runs none of the official services (cloud hosting, official models, billing, team organization, mobile push). The client asks the backend which services it runs when it starts and shows only those; see [optional official services](optional-cloud-services.md). Community setup also leaves the remote-tunnel relay unset. Local Agents use your own credentials. The servers for official hosting, the model gateway, payments and the tunnel relay are outside the two public repositories below.

## Source repositories

| Repository | Contents |
| --- | --- |
| [gugu](https://github.com/GUYI-AI/gugu) | Desktop client, Android shell, headless server, and shared session, assistant, memory and task-orchestration code |
| [gugu-supabase](https://github.com/GUYI-AI/gugu-supabase) | Identity, messaging, sync, device communication, permissions and basic file services |

See [development tools](development-tools.md) for check commands and the [contributing guide](../../CONTRIBUTING.md) for contribution rules. License conditions are in [LICENSE](../../LICENSE); the complete Apache 2.0 text is in [LICENSE-APACHE-2.0](../../LICENSE-APACHE-2.0).
