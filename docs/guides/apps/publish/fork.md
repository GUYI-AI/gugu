# Changing an App someone else wrote: a fork

Read this when a person asks an App for something it does not do, or its own code has a bug.

Ask first, once: "This App does not support that yet. Shall I fork a version for you?" Offer it before you say it cannot be done, or name another tool. If they say no, leave it. Do not get around the missing
feature with a shell, change installed files, or build a substitute.

Look at its tools and at `app_search` before you offer: it may do it already. A tool that says "not supported" speaks of the App as it is. Network, login, a permission, a stopped program, an offline computer: those are not the App's code, so offer no fork.
Whether it can be done you find out in the fork; promise nothing gugu itself does not give Apps.

## Example

Copy it, `app_create`:

```json
{ "fork_of": "remote", "name": "remote-watch" }
```

change it, then `app_install`:

```json
{ "source_dir": "/Users/lin/gugu-apps/remote-watch" }
```

## The steps

1. `app_create` with `fork_of` and `name` (small letters, digits, `-`; up to 63) checks out the source the installed version was built from, as a git repository, and answers its folder. Its `upstream` is the original. With a GitHub account connected, `origin` is a real fork.
2. Read its code, and the pages here it needs. Change it in that folder. Keep the manifest's `id` and `version`, and the format of its data. Ask for no more permissions unless it needs them. Commit.
3. `app_install` with that folder: the fork is installed and switched on. New permissions are the person's to agree to; if they do not, it is not installed.
4. Try the new feature, on the App's own page (`apps/publish/check`) or by its tools, and look that their data is still there. Fix, install, check. Then say which version is on and what changed.

It is the same App: one of its versions runs at a time, and the data, the chats and the permissions are shared. Never clear, replace or convert the data so that your code works.

## Trying a fork on another computer

The fork belongs to the computer where you created it. A successful install on a server does not switch the desktop App.
A `.guguext` contains the App files only. With the same App ID and version on the receiving computer, **Open** launches the installed copy even when the files differ.

To try the fork on a different computer, create a fork of the same release there, apply the edits and use `app_install` with that local `source_dir`. Check the active variant on that computer. Keep the original ID and version. Do not uninstall the original or raise the version to force an update.

## Switching

`app_install { market: "<App id>", variant: "<name>" }`, or `variant: "upstream"` for the original. The person can do it on the App's page. Nothing is copied.

A link `…://app/<id>?device=<id>&variant=<name>` names one fork on one computer; opening it only shows it. `app_manage` works on exactly that one, never on one here of the same name:

<!-- table: args app_manage -->
- `url`: The link of an App or a fork, with its device and variant.
- `operation`: read: its folder, what it is based on and what is new upstream. switch: that fork runs from now on. remove: after the person agrees, only the fork goes.
<!-- /table -->

`remove` goes back to the original first when the fork was on, then deletes the fork's entry and its copy. The original, the data and the source folder stay. Do not uninstall the App to remove a fork.

## A new version upstream

`app_search` says what upstream has, and how many versions the fork is behind.

1. Look at `git status` first: what is not committed is someone's work.
2. Read your fork's difference from where it left upstream. Note each thing it added, the fields it stores, and the ids and values that are there now.
3. `git fetch upstream`, and merge the commit of that release, not the tip of a branch. Solve the conflicts in the fork; never lay a fresh copy over it.
4. Compare with both sides: each thing it added still works, also with a computer offline. Similar code upstream is no proof.
5. Commit, install, check, and read the same ids and values again. `ok` on an empty page proves nothing. Data missing is a failed merge: go on until it is there.

## Giving it back

Only when the person asks. Without `origin`, connect their GitHub account, or fork with their `gh`, and add it. Push your branch there, never to `upstream`, and open a pull request to upstream's default branch with what changed and what you checked.
gugu's own Apps live in `GUYI-AI/gugu-apps`: change only `sources/<App id>`, to `main`. As an App of its own on the market: `apps/publish/market`.

## Common mistakes

- A new `id`: it is another App, without the person's data.
- "Done" after the install.
