# Putting an App on the market

Read this when someone asks to publish an App. It needs a public repository with its source, its words and pictures, and a pull request that lists it.

## Example

Beside the App's files:

```
manifest.json
icon.png
store/about.md
store/about.zh-CN.md
store/screenshots/1-board.png
store/whats-new.md
```

In `manifest.json`:

```json
{
  "defaultLocale": "en", "subtitle": "Plan a trip together", "author": "Lin", "license": "MIT",
  "icon": "icon.png", "categories": ["productivity"], "engines": { "gugu": ">=0.3.21" },
  "homepage": "https://example.com/trips", "repository": "https://github.com/lin/trips",
  "examples": ["Plan three days in Kyoto with me"],
  "localized": { "zh-CN": { "name": "行程板", "subtitle": "一起排行程", "examples": ["和我排三天京都"] } }
}
```

## In manifest.json

<!-- table: manifest - subtitle author categories localized engines examples homepage repository license -->
- `subtitle`: One line under the name, up to 30 characters.
- `author`: Shown under the name, not verified.
- `categories`: 1 to 4 slugs. Sections are `research`, `productivity`, `developer`; any other goes under Other.
- `localized`: The words in other languages, by tag: `name`, `subtitle`, `examples`, `tabs.<tab>.title`, `tabs.<tab>.toolbar.<id>`, `prompts.<name>`.
- `engines`: `{ "gugu": ">=x.y.z" }`: the oldest gugu it runs on. The market picks by it.
- `examples`: 1 to 3 things to say to an agent with it, up to 80 characters; a click starts a task with one.
- `homepage`: An https page, shown as a link.
- `repository`: Its source, https, shown as a link.
- `license`: A short name.
<!-- /table -->

`subtitle`, `defaultLocale` and `engines.gugu` are required. `icon`: a PNG up to 512 px and 32 KB.

## `store/`

It is not packed into the App.

- `about.md`: what it is, in `defaultLocale`; `about.<tag>.md` for each language in `localized`. Text only, up to 4000 characters.
- `screenshots/`: 1 to 8 PNG or JPEG, up to 1 MiB each, shown by file name, without captions.
- `whats-new.md`: what this version changed. No version number.

## Publishing

Follow https://github.com/GUYI-AI/gugu-apps#publish-a-local-app:

1. Put the App's files, those the person has seen, into their public repository; make one when there is none.
2. In their fork of `GUYI-AI/gugu-apps`, run `add-version.mjs`, then `verify.mjs`.
3. Open the pull request, and give the person its link.

## Common mistakes

- A new version with the old number. The market keeps each version as it is: raise `version`.
- Pictures made up. Take them from the App, with data a stranger may see.
