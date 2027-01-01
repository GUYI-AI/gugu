/** Run by page-remote-hand.real-electron.test.ts inside Electron: a tab's prompts, asked for by a viewer and from here. */
import { app, BrowserWindow, dialog, type WebContents } from 'electron';
import type { ProjectionAsk } from '@shared/extensions/projection-ask';
import { setSessionHostCopy, type SessionHostCopy } from '@main/core/host-copy';
import { askRemotePerson, holdRemoteHand } from '../page-remote-hand';
import { wirePageDialogs } from '../browser-page-dialogs';

const PAGE = `<body style="margin:0"><style>button,input,a{position:fixed;left:0;width:200px;height:30px}</style>
<input type="file" style="top:0"><button style="top:40px" onclick="window.print();console.log('after print')">print</button>
<button style="top:80px" onclick="console.log('confirmed ' + confirm('Go on?'))">confirm</button><a style="top:120px" href="https://example.com/">link</a>`;
const settle = () => new Promise(resolve => setTimeout(resolve, 700));

void app.whenReady().then(async () => {
  const result: Record<string, unknown> = {};
  let shownHere = 0;
  // What would open on this screen is counted, not opened: an unanswered native box would hang the run.
  dialog.showMessageBox = (async () => { shownHere += 1; return { response: 1, checkboxChecked: false }; }) as typeof dialog.showMessageBox;
  setSessionHostCopy({ pageDialog: { pageSays: 'The page says', ok: 'OK', cancel: 'Cancel' } } as unknown as SessionHostCopy);
  const win = new BrowserWindow({ width: 600, height: 400 });
  const page: WebContents = win.webContents;
  await page.loadURL(`data:text/html,${encodeURIComponent(PAGE)}`);
  page.debugger.attach('1.3');
  wirePageDialogs(page, { onScreen: () => true, host: () => win });
  const logs: string[] = [], asked: Array<ProjectionAsk | null> = [];
  page.on('console-message', event => logs.push(event.message));
  let menu: boolean | undefined;
  page.on('context-menu', event => { event.preventDefault(); menu = !!askRemotePerson(page, { kind: 'menu', items: [{ id: 'reload' }] }, () => {}); });
  const hand = holdRemoteHand(page, value => { asked.push(value); return true; });
  const press = (y: number, button: 'left' | 'right' = 'left') => {
    for (const type of ['mouseDown', 'mouseUp'] as const) page.sendInputEvent({ type, x: 20, y, button, clickCount: 1 });
  };
  const remote = async (y: number, button?: 'left' | 'right') => { await hand.take(); void hand.inject(async () => press(y, button)); await settle(); };
  const kinds = () => asked.map(ask => ask?.kind ?? null);

  await remote(135, 'right');
  result.menuWentAway = menu;
  asked.length = 0;
  await remote(15);
  result.fileAsked = kinds();
  asked.length = 0;
  await remote(55);
  result.printAsked = kinds();
  result.printReturned = logs.includes('after print');
  asked.length = 0;
  await remote(95);
  const confirm = asked.at(-1);
  result.confirmAsked = confirm && confirm.kind === 'confirm' && confirm.message;
  if (confirm) hand.answer(confirm.id, 'ok');
  await settle();
  result.confirmAnswered = logs.includes('confirmed true');
  result.shownHereWhileTheirs = shownHere;

  // The person here presses on the page holding an unanswered dialog: it is theirs again, and its print is its own.
  asked.length = 0;
  await remote(95);
  press(300);
  await settle();
  result.handedBack = kinds();
  result.shownHereAfterHandBack = shownHere;
  result.printRestored = await page.executeJavaScript('window.print.guguReal === undefined');
  result.askedOfNobody = askRemotePerson(page, { kind: 'file' });
  // The agent's input takes it back the same way.
  await hand.take();
  await page.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a' });
  await settle();
  result.agentTookIt = askRemotePerson(page, { kind: 'file' });
  hand.end();
  process.stdout.write(`REMOTE_HAND_RESULT=${JSON.stringify(result)}\n`);
  app.exit(0);
}).catch((error: unknown) => { process.stderr.write(String(error instanceof Error ? error.stack : error)); app.exit(1); });
