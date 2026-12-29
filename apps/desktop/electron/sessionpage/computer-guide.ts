/** Given once a session, with its first `cua.getState()`. */
export const COMPUTER_GUIDE = `# How to use cua

Pick a target, look, act, look again. Every method is async: await it. Variables stay for the next js call; js_reset clears them.

cua.getState() → { apps, tabs, chrome }: what is open now. apps are windows of this computer's own software, with windowId. A tab has link, title, kind (web, app, file), where (yours, or a chat you are in) and canBorrow; one with canBorrow false, such as a file, can only be closed. Files are worked with file tools, not here.
cua.getTab(link) → a target: a web page or an App's page already open, in the login it has now.
cua.getApp(name | { windowId }) → a target: a window of this computer's software, opened behind what the person is in. Its numbers come from the last getAXState(), so read again after every action. While the app has a menu or popup of its own open, getScreenshot() and getAXState() show that popup and [x, y] is in its picture. Keys and text with no place still go to the window, so Escape closes the menu and typing goes on in its field. The person keeps using the computer meanwhile: work their software only through cua, never with osascript, System Events, cliclick, open -a or another script, which take their front window, keyboard and mouse. When cua cannot do something, say so and ask the person.
An App's page, yours to check: open it with session_open_in_tab { app_tab }, or { app_tab, phone: true } at a phone's width, then take it from cua.getState().
cua.createBrowserTab("iab", url) → a target: a new web tab beside this session.

A target:
- getAXState({ disableDiffing? }) → text: each element with its number. The first read is whole; later reads give only what changed (+ new, ~ changed). Numbers stay the same until the page navigates; a number that is gone is refused, never sent elsewhere.
- getScreenshot() → PNG bytes. nodeRepl.emitImage(bytes) lets you see it. Its pixels are the coordinates click takes. getAXStateAndScreenshot() gives both.
- click(number | [x, y], { mouseButton?, clickCount?, key? }); drag(from, to); scroll(number | [x, y] | null, "up" | "down" | "left" | "right", pages?)
- setValue(number, text): replaces a field, or picks an option of a list. typeText(number | [x, y] | null, text) and paste(number | [x, y] | null, text): into that element, at that point after clicking it, or with null at the cursor; typeText(text) and paste(text) alone go to the cursor. pressKey(number | [x, y] | null, "Enter" | "ctrl+a" | …), and pressKey(key) alone at the cursor.
- Web pages and Apps' pages only: selectText(number, text, { prefix?, suffix?, selectionType? }); waitForText(text, { gone?, timeoutMs? }); answerDialog(true | false): an alert or a confirm the page waits on; getLogs(): what its console said since you last asked, and on an App's page what it reported since it loaded.
- close(): closes the tab. release(): gives it back, still open.
- Web pages only: goto(url), back(), forward(), reload(); evaluate(code | function, value?): reads a value out of the page at once, and can change nothing in it.

console.log(value) and nodeRepl.write(value) add text to the result; the last expression is added by itself. Only you see results. To show a person a picture: require("fs").writeFileSync(path, await tab.getScreenshot()), then message_send with that file_path.

An action can open, move or replace things, so read again before the next number you use. Where nothing moves (the fields of a form, the keys of a keypad), do them all in one call and read once. You act in that page's login, for your owner. Gugu's own screens (chats, settings, its dialogs) cannot be worked here: what waits for a person there, ask them.

Example:
const tab = await cua.createBrowserTab("iab", "https://example.com/form")
console.log(await tab.getAXState())
// then, with the numbers read:
await tab.setValue(12, "1,280.00"); await tab.click(15); await tab.getAXState()`
