# A website's API, as the person

Read this for an App that calls a website with the person's key: their GitHub, their issue tracker. The key stays in their password vault: you name the site, gugu sends the request, and
your code never sees the value. A site that needs no key: `network` and `fetch` (`apps/publish`).

## Example

The person's open pull requests. In `manifest.json`:

```json
{
  "permissions": {
    "network": ["api.github.com"],
    "credentials": [{ "site": "github.com", "header": "Authorization", "format": "Bearer {value}" }]
  }
}
```

`main.html`:

```html
<!doctype html>
<meta charset="utf-8">
<ul class="list" id="pulls"></ul>
<p role="alert" id="error"></p>
<button id="choose" hidden>Choose a GitHub token</button>
<script type="module" src="app.js"></script>
```

`app.js`:

```js
const $ = (selector) => document.querySelector(selector)
async function draw() {
  $('#error').textContent = ''
  try {
    const { status, data } = await gugu.credentials.read('github.com', 'https://api.github.com/search/issues?q=is:pr+is:open+author:@me')
    if (status !== 200) throw new Error(`GitHub answered ${status}: ${data.message}`)
    $('#pulls').replaceChildren(...data.items.map((pull) => Object.assign(document.createElement('li'), { textContent: pull.title })))
    $('#choose').hidden = true
  } catch (error) {
    $('#error').textContent = error.message
    $('#choose').hidden = error.code !== 'unavailable' // none chosen, or it was deleted
  }
}
$('#choose').addEventListener('click', async () => {
  const { chosen } = await gugu.credentials.choose('github.com', {
    hint: 'A GitHub token that reads pull requests', help: 'https://github.com/settings/personal-access-tokens/new' })
  if (chosen) await draw()
})
await draw()
```

## In manifest.json

<!-- table: manifest permissions credentials -->
- `credentials`: Up to 4 saved credentials, one a website: `[{ "site", "header", "format" }]`. `header`: `Authorization`, `X-API-Key`, `Private-Token` or `X-Auth-Token`; `format` names `{value}` once.
<!-- /table -->

`site` is the website the key is saved for; `network` must name it or a subdomain, and the request goes nowhere else.

## The calls

<!-- table: calls credentials.read credentials.write credentials.choose -->
- `gugu.credentials.read(site: string, url: string, options?: { headers?: Record<string, string> }): Answer` (a computer's page only; API 61): A GET with the person's credential.
- `gugu.credentials.write(site: string, method: string, url: string, body?: unknown, options?: { headers?: Record<string, string> }): Answer` (in a click or key; a computer's page only; API 61): `POST`, `PUT`, `PATCH` or `DELETE`. A body that is not a string goes as JSON.
- `gugu.credentials.choose(site: string, options?: { hint?: string; help?: string }): { chosen: boolean }` (in a click or key; a computer's page only; API 65): gugu's dialog to pick or save the credential. `hint` (≤ 120 characters): what to save; `help`: the https page that makes one.
<!-- /table -->

- The answer is `{ status, data, headers }`. A 404 is an answer, not an error. `data` is parsed when it is JSON. `headers` has `content-type`, `link`, `etag`, `retry-after`, `x-ratelimit-*`. A redirect is not followed: its 3xx comes back.
- You may set `Accept`, `Content-Type`, `If-None-Match` and `X-…-Api-Version`.
- Which saved key is used is the person's choice, in your App's permissions; it holds on each computer of theirs that has that key. Until they chose: the connected GitHub account for `github.com`, else the only one saved for the site.
- `unavailable` says why: none chosen, the chosen one deleted, the vault not readable here. Offer `choose`.
- On a page an agent works, reading and choosing are `unavailable`, and a write is handed to the agent.

## Common mistakes

- A key asked for in a text box, or kept in `settings`. Use this.
- A failed status taken for success. Look at `status`.
