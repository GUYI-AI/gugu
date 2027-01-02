/** Given once a session, with its first `cua.getState()`. */
export const COMPUTER_GUIDE = `# How to use cua

Inspect an open native window or work in a tab. Every method is async: await it. Variables stay for the next js call; js_reset clears them.

cua.getState() → { apps, tabs, chrome }: what is open now. apps are windows of this computer's own software, with windowId. A tab has link, title, kind (web, app, file), where (yours, or a chat you are in) and canBorrow; one with canBorrow false, such as a file, can only be closed. Files are worked with file tools, not here.
cua.getTab(link) → a target: a web page or an App's page already open, in the login it has now.
cua.getApp(name | { windowId }) → a read-only native window. Use the exact app name only if one window matches. This never opens an app. Get the windowId with cua.getState() if there are several windows. You can inspect the interface and its picture, including a menu or sheet. Input on a shared desktop could interrupt the person or submit their edits. Never retry a refused action or use another script to do it. Ask the person instead.
An App's page, yours to check: open it with session_open_in_tab { app_tab }, or { app_tab, phone: true } at a phone's width, then take it from cua.getState().
cua.createBrowserTab("iab", url) → a target: a new web tab beside this session.

All targets:
- getAXState({ disableDiffing? }) → text: each element with its number. The first read is whole; later reads give only what changed (+ new, ~ changed). Numbers stay the same until the page navigates; a number that is gone is refused, never sent elsewhere.
- getScreenshot() → PNG bytes. nodeRepl.emitImage(bytes) lets you see it. getAXStateAndScreenshot() gives both.

Web and Gugu App tabs only:
- click(number | [x, y], { mouseButton?, clickCount?, key? }); drag(from, to); scroll(number | [x, y] | null, "up" | "down" | "left" | "right", pages?)
- setValue(number, text): replaces a field, or picks an option of a list. typeText(number | [x, y] | null, text) and paste(number | [x, y] | null, text): into that element, at that point after clicking it, or with null at the cursor; typeText(text) and paste(text) alone go to the cursor. pressKey(number | [x, y] | null, "Enter" | "ctrl+a" | …), and pressKey(key) alone at the cursor.
- selectText(number, text, { prefix?, suffix?, selectionType? }); waitForText(text, { gone?, timeoutMs? }); answerDialog(true | false): an alert or a confirm the page waits on; getLogs(): what its console said since you last asked, and on an App's page what it reported since it loaded.
- close(): closes the tab. release(): gives it back, still open.
- Web pages only: goto(url), back(), forward(), reload(); evaluate(code | function, value?): reads a value out of the page at once, and can change nothing in it.

console.log(value) and nodeRepl.write(value) add text to the result; the last expression is added by itself. Only you see results. To show a person a picture: require("fs").writeFileSync(path, await tab.getScreenshot()), then message_send with that file_path.

An action can open, move or replace things, so read again before the next number you use. If the person takes over or control of the tab ends, stop. After a handover, release the tab. An idle handle can still inspect the page but cannot resume input or close it. Never submit or overwrite their edits. Ask before resuming, get the tab again and check the target and its current value. You act in that page's login, for your owner. Gugu's own screens (chats, settings, its dialogs) cannot be worked here: what waits for a person there, ask them.

Example:
const tab = await cua.createBrowserTab("iab", "https://example.com/form")
console.log(await tab.getAXState())
// then, with the numbers read:
await tab.setValue(12, "1,280.00"); console.log(await tab.getAXState({ disableDiffing: true }))`
