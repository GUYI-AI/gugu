/** Run by page-remote-hand.real-electron.test.ts inside Electron: what a viewer on another computer types and presses. */
import { createServer } from 'node:http';
import { app, BrowserWindow, clipboard, Menu } from 'electron';
import type { ProjectionAsk } from '@shared/extensions/projection-ask';
import { nativeSessionAppPageForScreen } from '../native-session-app-page-screen';
import { createPageProtocol } from '../page-protocol';
import { remoteInputNow } from '../page-remote-hand';
import { pageCopyScript } from '@shared/browser-page-copy';

const FRAME = '<body style="margin:0"><input style="position:fixed;left:0;top:0;width:200px;height:30px">';
const PAGE = (frame: string) => `<body style="margin:0"><style>input,textarea,iframe{position:fixed;left:0;width:200px;height:30px;border:0}</style>
<input type="file" style="top:0"><textarea style="top:40px"></textarea><iframe style="top:80px" src="${frame}"></iframe>`;
const settle = () => new Promise(resolve => setTimeout(resolve, 700));
const listen = (body: () => string) => new Promise<number>(resolve => {
  const server = createServer((_request, response) => { response.setHeader('content-type', 'text/html'); response.end(body()); });
  server.on('error', (error) => { process.stderr.write(String(error)); app.exit(1); });
  server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
});

void app.whenReady().then(async () => {
  const result: Record<string, unknown> = {};
  let shortcuts = 0;
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'View', submenu: [{ label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => { shortcuts += 1; } }] }]));
  // Two host names, so the frame is another site and runs apart from the page around it.
  const framePort = await listen(() => FRAME);
  const pagePort = await listen(() => PAGE(`http://localhost:${framePort}/`));
  const win = new BrowserWindow({ width: 600, height: 400 });
  const page = win.webContents;
  (globalThis as unknown as { watchedPage: unknown }).watchedPage = page;
  await page.loadURL(`http://127.0.0.1:${pagePort}/`);
  await settle();

  const screen = nativeSessionAppPageForScreen('task')!;
  const asked: Array<ProjectionAsk | null> = [];
  const hand = screen.prompts!(value => { asked.push(value); return true; });
  // What this app would take for its own person's press: it follows one to the page's tab.
  let pressedHere = 0;
  page.on('before-mouse-event', (_event, input) => { if (input.type === 'mouseDown' && !remoteInputNow(page)) pressedHere += 1; });
  const mouse = (y: number) => Promise.all(['mousePressed', 'mouseReleased'].map(type =>
    screen.input('Input.dispatchMouseEvent', { type, x: 20, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })));
  const key = (name: string, code: number, modifiers = 0, text?: string) => Promise.all([
    screen.input('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: name, modifiers, windowsVirtualKeyCode: code, ...(text ? { text, unmodifiedText: text } : {}) }),
    screen.input('Input.dispatchKeyEvent', { type: 'keyUp', key: name, modifiers, windowsVirtualKeyCode: code })]);

  await mouse(95);
  await screen.input('Input.insertText', { text: 'typed' });
  await settle();
  result.typedInFrame = await page.mainFrame.frames[0]!.executeJavaScript('document.querySelector("input").value');
  // Cut in that frame: the text comes back, the field loses it and this computer's clipboard keeps what it had.
  await clipboard.writeText('mine');
  await key('a', 65, 2);
  result.tooLong = await screen.inFocus(pageCopyScript(true, 2));
  result.cutInFrame = await screen.inFocus(pageCopyScript(true, 100));
  result.leftInFrame = await page.mainFrame.frames[0]!.executeJavaScript('document.querySelector("input").value');
  result.clipboardHere = await clipboard.readText();
  await mouse(55);
  // None of them waits for the one before.
  await Promise.all([screen.input('Input.insertText', { text: 'a' }), key('Enter', 13, 0, '\r'), screen.input('Input.insertText', { text: 'b' })]);
  await settle();
  result.enterThenText = await page.executeJavaScript('document.querySelector("textarea").value');
  await key('r', 82, 2);
  await settle();
  result.menuShortcutRan = shortcuts;
  result.takenForPressHere = pressedHere;

  await mouse(15);
  await settle();
  result.fileAsked = asked.map(value => value?.kind);
  // An agent takes the page's debugger over, and lets go.
  const driver = createPageProtocol(page);
  const ran = await driver.send('Runtime.evaluate', { expression: '1 + 1', returnByValue: true }) as { result: { value: number } };
  result.driverRan = ran.result.value;
  driver.close();
  await page.loadURL(`http://127.0.0.1:${pagePort}/`);
  await settle();
  asked.length = 0;
  await mouse(15);
  await settle();
  result.fileAskedAfterDriver = asked.map(value => value?.kind);
  hand.end();
  result.stillAttached = page.debugger.isAttached();
  process.stdout.write(`SCREEN_INPUT_RESULT=${JSON.stringify(result)}\n`);
  app.exit(0);
}).catch((error: unknown) => { process.stderr.write(String(error instanceof Error ? error.stack : error)); app.exit(1); });
