# Windows x64 server

Use a 64-bit PowerShell on the computer you want to add. The installer uses Windows PowerShell 5.1, the built-in tar.exe, and a local NTFS user profile. The package includes Node and the native server libraries.

## Install locally

Use the PowerShell installer from the same trusted release as the archive. Start an elevated shell under the Windows account that will own the agent. From a verified source checkout, run the following in the installer directory. The policy applies to that process only. Follow your administrator's signing policy on managed machines.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\install.ps1 -Channel beta
```

For a local archive, supply its version and the expected SHA-256 from a trusted release manifest.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\install.ps1 -Channel beta -Package $archive -Version $version -Sha256 $expectedHash
```

Windows Task Scheduler requests the current account's Windows password for unattended startup. A Windows Hello PIN cannot be used for that logon. Gugu does not store the password. The startup task runs with limited privileges as that account. Its agents have access to the account's files. Use a dedicated Windows account if you want to isolate that access.

Follow the Gugu login link, check the computer name and approve the request. After Windows restarts, leave it at the sign-in screen. Once the network is ready, send the agent a message from your phone asking it to check the last boot time. An unattended task has no interactive desktop.

## Manage the installation

Open a new PowerShell window for the updated user PATH. For the stable channel use `gugu-server` in place of `gugu-server-beta`.

```powershell
gugu-server-beta status
gugu-server-beta stop
gugu-server-beta start
gugu-server-beta logout
```

Run `gugu-server-beta service install` in an elevated shell if the Windows account password changes. To remove startup registration, stop the server and run `gugu-server-beta service uninstall`. This preserves the account's local work.

For a foreground-only installation, pass `-NoService -NoLogin`. This leaves the user PATH unchanged. Run `& "$env:USERPROFILE\.gugu-server-beta\bin\gugu-server-beta.cmd" run` in one window and invoke the same file with `login` in another. Closing the foreground window stops this mode.

## Updates

The updater checks the channel's `windows-x64.txt`, verifies the downloaded archive and starts an isolated account to test it. When the active account is idle, the updater replaces the `current` version file. The startup task launches that version. In foreground mode, the launcher starts the selected version in the same window. If a version fails to reach readiness three times, the next launch restores the previous version. The service log is under `%USERPROFILE%\.gugu-server-beta\data\logs\service.log`.

The initial release covers native x64 local installation. Remote installation over SSH and native ARM64 packages are outside this release.
