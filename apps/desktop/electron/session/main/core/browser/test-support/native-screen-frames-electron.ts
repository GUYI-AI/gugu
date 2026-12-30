/** Run by page-remote-hand.real-electron.test.ts inside Electron: the picture of a tab nobody has in front. */
import { createServer } from 'node:http';
import { app, BrowserWindow, WebContentsView } from 'electron';
import { BrowserPageRuntime } from '../browser-page-runtime';
import { nativeSessionAppPageForScreen } from '../native-session-app-page-screen';
import { createPageProtocol } from '../page-protocol';

const settle = () => new Promise(resolve => setTimeout(resolve, 700));
const listen = (body: (url: string) => string) => new Promise<number>(resolve => {
  const server = createServer((request, response) => { response.setHeader('content-type', 'text/html'); response.end(body(request.url!)); });
  server.on('error', (error) => { process.stderr.write(String(error)); app.exit(1); });
  server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
});

void app.whenReady().then(async () => {
  const result: Record<string, unknown> = {};
  // Two host names, so the frame is another site and runs apart from the page around it.
  const framePort = await listen(() => '<body>frame');
  const pagePort = await listen(url => `<body>${url}<iframe src="http://localhost:${framePort}/"></iframe>`);
  const address = (path: string) => `http://127.0.0.1:${pagePort}/${path}`;
  const win = new BrowserWindow({ width: 700, height: 500 });
  const view = new WebContentsView();
  const runtime = new BrowserPageRuntime(view);
  runtime.moveTo(win);
  // A tab behind another one: its view is there and not shown.
  runtime.layout({ x: 0, y: 0, width: 600, height: 400 }, false);
  const page = view.webContents;
  (globalThis as unknown as { watchedPage: unknown }).watchedPage = page;
  await runtime.navigate(address('loaded-before-anyone-watched'));
  await settle();

  const screen = nativeSessionAppPageForScreen('task')!;
  let frames = 0, size = '';
  await screen.startScreen(frame => { frames += 1; size = `${frame.width}x${frame.height}`; });
  await settle();
  /** Whether a change to the page, or to the frame in it, reaches the picture. */
  const seen = async (inFrame = false) => {
    await settle();
    const before = frames;
    const target = inFrame ? page.mainFrame.frames[0]! : page.mainFrame;
    await target.executeJavaScript(`document.body.append(' changed')`);
    await settle();
    return frames > before;
  };
  result.size = size;
  result.background = [await seen(), await seen(true)];
  await runtime.navigate(address('loaded-while-watched'));
  result.afterLoad = [await seen(), await seen(true)];
  // Standing still, it sends nothing.
  const still = frames;
  await settle();
  result.stillFrames = frames - still;
  const driver = createPageProtocol(page);
  const heard: string[] = [];
  driver.onMessage(method => { heard.push(method); });
  await driver.send('Page.enable');
  result.whileDriven = [await seen(), await seen(true)];
  driver.close();
  result.afterDriver = [await seen(), await seen(true)];
  result.driverHeardFrames = heard.filter(method => method.startsWith('Page.screencast')).length;
  await screen.stopScreen();
  process.stdout.write(`SCREEN_FRAMES_RESULT=${JSON.stringify(result)}\n`);
  app.exit(0);
}).catch((error: unknown) => { process.stderr.write(String(error instanceof Error ? error.stack : error)); app.exit(1); });
