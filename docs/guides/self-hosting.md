# Run Gugu yourself

English | [简体中文](self-hosting.zh-CN.md)

Store accounts, messages and attachments in your own Supabase project, connect the released Gugu app to it, and use your local Agent CLI login or your own model API configuration.

## Prerequisites

- Git, Node 24 and pnpm 10.28.2 on the computer that installs the backend.
- A dedicated Supabase Cloud project or a [Linux server with Docker](https://github.com/GUYI-AI/gugu-backend/blob/dev/docs/self-hosting-linux.md). Use SMTP for sign-in codes outside local testing.
- An installed and authenticated Agent CLI, such as Claude Code or Codex, or your own model API configuration.

## Install the community backend

```sh
git clone --branch dev https://github.com/GUYI-AI/gugu-backend.git
```

For Docker, run the [Linux installer](https://github.com/GUYI-AI/gugu-backend/blob/dev/docs/self-hosting-linux.md), then [connect the app](#connect-the-app). For Cloud, follow the backend's [self-hosting guide](https://github.com/GUYI-AI/gugu-backend/blob/dev/docs/self-hosting.md) to prepare the project, configure SMTP, and set `SUPABASE_PROJECT_REF` and `SUPABASE_ACCESS_TOKEN` locally. Then initialize it:

```sh
cd gugu-backend
pnpm install --frozen-lockfile
pnpm run setup
```

Here, `setup` is a repository script, so use `pnpm run setup`; `pnpm setup` is pnpm's built-in command. The script prints the server address when it is done. Keep administration tokens in your local environment, outside Git.

## Connect the app

Install the released Gugu app from the [download page](https://gugu.nextmind.space/en/#downloads), on every computer and phone that will use your backend. On the sign-in screen choose **Connect to your own Gugu**, enter the address of your backend, and sign in with an emailed code. For Supabase Cloud the address is `https://<ref>.supabase.co`; the installer prints it at the end. The backend needs the `server-info` function, which setup deploys.

After signing in, use your local CLI login, or sign in to a plan or add a model under Settings → Models, then create a local agent.

The address must be reachable from each device:

- Phones connect over HTTPS only; the desktop app also accepts `http://`. An Android phone also needs a certificate from a publicly trusted authority.
- A Docker backend without HTTPS listens on `127.0.0.1` of the server only. For a trial, forward the same port over SSH and leave the command running: `ssh -N -L 8000:127.0.0.1:8000 -L 8025:127.0.0.1:8025 <user>@<server>`, then connect to `http://127.0.0.1:8000`. Port 8025 is the test inbox with everyone's sign-in codes, so forward it only for yourself.
- With a certificate from a private authority, install its root certificate in the system store and also start the desktop app with `NODE_EXTRA_CA_CERTS=/path/to/root.crt`. Without the second step, text messages can work while files fail to send. Certificates from a public authority need neither.

## Run the client from source

You need this only to change the client or to make builds of your own. Clone it next to `gugu-backend` and let setup write its connection file:

```sh
git clone --branch dev https://github.com/GUYI-AI/gugu.git ../gugu
pnpm run setup --client-dir ../gugu
cd ../gugu
pnpm install --frozen-lockfile
pnpm rebuild:native
GUGU_DB_TARGET=local bash scripts/dev/dev-app.sh
```

For Docker, add `--client-dir ../gugu` to the Linux installer's command instead. Setup writes `.envs/local.env` with public connection settings only, so you can copy it to another computer that builds the client.

On macOS you need the Xcode command line tools to compile native modules. On Linux, install `make`, `g++`, Python 3 and `curl`, and leave memory available for type checking. One build ran out of memory in a 7 GB container. Actual requirements depend on the checkout and concurrent jobs.

Run `rebuild:native` after each dependency installation to compile native modules for Electron. `GUGU_DB_TARGET=local` selects `.envs/local.env`; the launch script sets isolated `GUGU_HOME` and `GUGU_USER_DATA_DIR` paths and prints the directories, debugging port and log location. See [development tools](development-tools.md) to customize the development directories.

## Headless servers

In Settings → Devices → Add a machine, choose Remote SSH to install automatically or Remote tunnel to copy a command to the other machine. The server runs on the backend of the app that installs it. An app connected to your backend from the sign-in screen passes your address and public key to the installer, which records them at the first installation; the official packages work, and updates still come from the official download site unless your backend declares its own. A client you build needs server packages built for the same backend. Either way an installation never changes backend: a mismatch stops the installation and leaves the current version in place.

For a client you build, the official download site's packages do not apply. If it has no download site configured, Remote tunnel shows setup instructions. Follow these steps to build and host your packages.

1. Choose a static HTTPS location for them, for example `https://downloads.example.com/gugu/server`, and export it when you build the client: `export GUGU_SERVER_DOWNLOAD_BASE=https://downloads.example.com/gugu/server`. The build bakes it next to your backend URL. The desktop installs from there, and the installed server takes its own updates from there.
2. Build with your backend: `GUGU_DB_TARGET=local pnpm build:app`.
3. On each platform you want to serve (Linux x64, Linux arm64, macOS), run `node scripts/build/build-gugu-server.mjs` in that built checkout. It writes `release/server/gugu-server-<version>-<os>-<arch>.tar.gz` and its `.sha256`. Native modules are compiled for the machine it runs on, so build each platform on that platform.
4. Publish them under the base. A build for any backend other than the official production one uses the `beta` channel:

   ```text
   <base>/install.sh                           scripts/gugu-server/install.sh for Remote tunnel
   <base>/beta/install.sh                      copy of the same script for Remote SSH
   <base>/beta/<os>-<arch>.txt                 one line: <version> <sha256> <package URL>
   <base>/<version>/<os>-<arch>.txt            the same line, pinned to this version
   <base>/<version>/gugu-server-<version>-<os>-<arch>.tar.gz
   ```

   `<os>-<arch>` is `linux-x64`, `linux-arm64` or `darwin-arm64`. To release a new version, upload its files and then replace the channel line; installed servers pick it up from there.

Update both copies of the installer from current sources and start the rebuilt desktop app. Both the curl and wget commands pass your download site (`GUGU_SERVER_DOWNLOAD_BASE`) and desktop backend URL (`GUGU_SERVER_BACKEND`) to the installer. The target machine needs access to your backend and, for manual installation, your download site. The installer refuses older packages that lack a backend identity.

To approve `gugu-server-beta login`, copy the complete link from the terminal. In the signed-in Gugu desktop app connected to the same backend, open **Settings → Devices → Add a machine → Remote tunnel** and paste it under the install command. Check the machine name and short code, then choose **Allow** only if you just started this request. Keep the link private. Some Supabase gateways prevent web forms from submitting or [display them as plain text](https://supabase.com/docs/guides/functions/limits). In-app approval works without a separate website.

## Your website (share links, Google sign-in, legal pages)

An official app connected to your backend from the sign-in screen asks the backend: set `GUGU_SITE_ORIGIN` (an https origin), `GUGU_PUBLIC_RELAY_URL` and `GUGU_SERVER_DOWNLOAD_BASE` in the environment of its functions, and `server-info` declares them. **Setting `GUGU_PUBLIC_RELAY_URL` makes the value public:** `server-info` needs no sign-in, so anyone who can reach your backend reads it, including any token in the address. It offers Google sign-in when the backend declares a site and has Google enabled. What is unset is not offered. The rest of this section is about a client you build.

Share and QR links, the Google sign-in return page, the terms and privacy pages, release notes and the billing dashboard all live on one website, set at build time with `GUGU_SITE_ORIGIN`, next to your backend URL. Unset, it is the official site. For a backend without a website of its own, set it to empty in `.envs/local.env`:

```sh
GUGU_SITE_ORIGIN=
```

A build with no site shows no terms or privacy line, no release notes and no Google sign-in (email codes work as before). Share and QR links use the App's own link form (`gugu://open/j/?<code>`): the in-app scanner and a paste read them, and a phone with the App opens them. No invite code goes to a website.

If you host a site, set `GUGU_SITE_ORIGIN=https://your.site` (an https origin, no path). It must serve `/j/` for share links and `/zh/terms.html`, `/zh/privacy.html` and `/en/privacy.html`. Google sign-in additionally needs both of these: the handoff page at `/zh/auth/callback/`, which passes the code to the App (see the official site's page for its behavior), and Google enabled in your Supabase project with that URL allowed as a redirect. The login page decides this from the build, not from a request to your backend, so it shows on the first frame (#5209).

## Optional remote-tunnel relay

Without a relay, a machine added through Remote tunnel can chat. For remote terminals, browsers and forwarded ports, operate an `frps` server for your backend and set `GUGU_PUBLIC_RELAY_URL` in the environment of its functions. `server-info` declares it, and both the app connected from the sign-in screen and the server it installs ask for it, so neither has to be built for the relay. Restart them after changing it.

- Use `frp+wss://<token>@<host>` behind a WebSocket reverse proxy on port 443. You can specify a different port.
- For a private test, `frp://<token>@<host>:<port>` uses the frps TCP port.

The relay token is public: anyone who can reach your backend can read it. Use a dedicated value and keep it out of version control. Never supply an administrative credential. See [the example environment](../../.envs/example.env).

## Android debug build

Use JDK 21 and Android SDK Platform 36. Set `JAVA_HOME` and `ANDROID_HOME`. The [mobile runtime](../../apps/mobile/runtime/README.md) also needs ICU tools (`icupkg`, `derb`, `genrb`, `uconv`) and LLVM tools (`clang`, `ld.lld`, `llvm-readelf`, `llvm-objcopy`) on `PATH`.

Use HTTPS for a remote backend. For a local emulator test with `http://127.0.0.1:18000` configured in `.envs/local.env`, forward that port to the development computer and build from the repository root. Replace `<serial>` with your emulator's serial and match the port to your installation.

```sh
adb -s "<serial>" reverse tcp:18000 tcp:18000
GUGU_DB_TARGET=local GUGU_ANDROID_ALLOW_LOCAL_HTTP=1 GUGU_TIER=beta pnpm android:build
```

The opt-in only applies to local debug builds and the loopback hosts `localhost`, `127.0.0.1`, `[::1]` and the [Android emulator's host alias](https://developer.android.com/studio/run/emulator-networking-address) `10.0.2.2`. Release and published builds require HTTPS. Install the resulting `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk` on your test emulator.

## Files and optional services

Attachments use your own Supabase Storage. If the server does not offer `collab_files`, you can still read Markdown documents in chat folders. Live editing requires the backend's [document service](https://github.com/GUYI-AI/gugu-backend/blob/dev/docs/files-service.md). Restart the client after enabling it.

The client connects to the backend's `/files` endpoint by default. To use a separate document service, set `VITE_GUGU_FILES_URL` to its public HTTPS endpoint in the selected backend's `.envs/local.env` before building. The desktop main process and the mobile host use the same build setting. Set `GUGU_FILES_URL` at desktop launch to override it for that process.

The client asks the backend which services it offers when it starts and shows only those; see [optional official services](optional-cloud-services.md). [Open source and self-hosting](../../README.md#open-source-and-self-hosting) lists the maintainers' hosted services and what to use instead on your own server. Community setup leaves the remote-tunnel relay unset. Local Agents use your own credentials.

## Source repositories

| Repository | Contents |
| --- | --- |
| [gugu](https://github.com/GUYI-AI/gugu) | Desktop client, Android shell, headless server, and shared session, assistant, memory and task-orchestration code |
| [gugu-backend](https://github.com/GUYI-AI/gugu-backend) | Identity, messaging, sync, device communication, permissions and basic file services |

See [development tools](development-tools.md) for check commands and the [contributing guide](../CONTRIBUTING.md) for contribution rules. License conditions are in [LICENSE](../../LICENSE); the complete Apache 2.0 text is in [LICENSE-APACHE-2.0](../../LICENSE-APACHE-2.0).
