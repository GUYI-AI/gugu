# Settings, the person's prompts, and Apps without a page

Read this for options the person sets, for prompts your App brings, and for an App that only gives agents tools. gugu draws the settings:
write no page for them.

## Example

An App with tools and no page. `manifest.json`:

```json
{
  "id": "paper-search", "name": "Paper Search", "version": "1.0.0", "apiVersion": 81, "defaultLocale": "en", "platforms": ["desktop"],
  "settings": [
    { "key": "source", "title": "Search in", "type": "select", "default": "arxiv",
      "options": [{ "value": "arxiv", "title": "arXiv" }, { "value": "pubmed", "title": "PubMed" }] },
    { "key": "limit", "title": "Results", "type": "string", "default": "10" }
  ],
  "permissions": { "capabilities": ["agents:tools"], "network": ["export.arxiv.org"] },
  "contributes": {
    "mcpServers": [{ "tools": "tools.js" }],
    "instructions": "paper_search(words) finds papers",
    "prompts": [{ "name": "survey", "title": "Survey a topic", "prompt": "Find ten papers on … and compare their methods" }]
  }
}
```

`tools.js`:

```js
export const paper_search = {
  description: 'Find papers.',
  inputSchema: { type: 'object', required: ['words'], properties: { words: { type: 'string' } } },
  async run({ words }) {
    const { source, limit } = JSON.parse(process.env.GUGU_APP_SETTINGS) // what the person set
    return `would ask ${source} for ${limit} on ${words}`
  },
}
```

## Settings

<!-- table: manifest - settings -->
- `settings`: Up to 32 fields gugu draws and keeps: `{ key, title, type, description?, default? }`. `type`: `string`, `boolean`, or `select` with `options: [{ value, title }]`.
<!-- /table -->
<!-- table: manifest contributes settingsTab hostLinks -->
- `settingsTab`: The tab with settings you draw yourself: your settings page links to it, and it is not offered as a page. API 35.
- `hostLinks`: Up to 4 of gugu's own pages your tools work on, each drawn as an entry with its own name. API 52.
<!-- /table -->
<!-- table: manifest contributes.tabs hostPage -->
- `hostPage`: `settings`: gugu's own page for your settings and status, with no HTML of yours.
<!-- /table -->

With programs or skills only, leave out `entry` and `tabs`: clicking the App opens its settings and status. An App with pages may also have
that page as a tab: `{ "name": "settings", "title": "Settings", "hostPage": "settings" }`. It is not for a phone.

Programs read them as above. An upgrade keeps them, uninstalling clears them. After a change, calls running finish with the old ones and new
calls have the new ones.

`hostLinks` takes:
<!-- table: host-links -->
`library:prompts`, `library:agents`, `library:integrations`, `library:mcp`, `library:themes`
<!-- /table -->

## Prompts

<!-- table: manifest contributes prompts -->
- `prompts`: Up to 8 `{ "name", "title", "prompt" }` in the composer's `/` menu, which the person edits and sends. API 34.
<!-- /table -->

They need no permission. The person's own prompts are behind `prompts`. Apps' are read-only here; those the person hid are not listed.

<!-- table: calls prompts.list prompts.save prompts.delete -->
- `gugu.prompts.list(options?: { query?: string })` (needs `prompts`; not on a phone; API 34): The person's prompts, and Apps' as they see them (their own version: `state: "modified"`).
- `gugu.prompts.save(prompt: { id?: string; title: string; prompt: string })` (needs `prompts`; not on a phone; API 34): A new one, or a change to `id`.
- `gugu.prompts.delete(id: string)` (needs `prompts`; not on a phone; API 34): Deletes it; the person gets an undo.
<!-- /table -->

## Common mistakes

- `"type": "number"`: there is none. Take a `string` and read it.
- A secret in `settings`. A website's key: `apps/data/credentials`.
- "Installed" taken for "running". A program's failure is in the tool's answer and on the App's page.
