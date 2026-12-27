import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runPrivateLogin } from './server-private-login';

const executable = process.env.GUGU_TEST_CHROMIUM;
const PASSWORD = 'canary-pass';
const INPUTS = '<input id="user" name="user"><input id="pass" name="pass" type="password">';

/** The private page of a password login, in a real Chrome: what gets filled in and submitted, and what is left alone. */
describe.skipIf(!executable)('a password login on a server, in a real Chrome', () => {
  let chrome: ChildProcess, socket: WebSocket, directory: string, site: Server, other: Server, origin: string, elsewhere: string;
  const events = new EventEmitter(), waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let id = 0, typed = false, posts: string[] = [];
  /** Runs just before the values are sent to the page. */
  let beforeFill: ((session: string) => Promise<unknown>) | undefined;
  const raw = (method: string, params: Record<string, unknown> = {}, sessionId?: string) => new Promise<unknown>((resolve, reject) => {
    waiting.set(++id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const send = async (method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
    if (method.startsWith('Runtime.') && JSON.stringify(params).includes(PASSWORD)) { typed = true; await beforeFill?.(sessionId!); }
    return raw(method, params, sessionId);
  };
  const pages: Record<string, () => string> = {
    '/form': () => `<form action="/in" method="post">${INPUTS}</form>`,
    '/linked': () => '<form id="f" action="/in" method="post"></form><input id="user" name="user" form="f"><input id="pass" name="pass" type="password" form="f">',
    '/gone': () => `<form action="/in" method="post">${INPUTS}</form><script>document.querySelector('#pass').remove()</script>`,
    '/several': () => `<form action="/in" method="post">${INPUTS}<input type="password" name="again"></form>`,
    '/framed': () => `<form action="/in" method="post"><input id="user" name="user"></form><iframe src="${elsewhere}/form"></iframe>`,
    '/no-form': () => `${INPUTS}<button onclick="fetch('/in', { method: 'POST', body: document.querySelector('#pass').value })">Sign in</button>`,
    '/apart': () => '<form><input id="user"></form><form action="/in" method="post"><input id="pass" name="pass" type="password"></form>',
    '/away': () => `<form action="${elsewhere}/in" method="post">${INPUTS}</form>`,
    '/get': () => `<form action="/in">${INPUTS}</form>`,
    '/hidden': () => `<form action="/in" method="post"><div style="display:none">${INPUTS}</div></form>`,
    '/transparent': () => `<form action="/in" method="post"><div style="opacity:0">${INPUTS}</div></form>`,
    '/off-page': () => `<form action="/in" method="post" style="position:absolute;left:-9999px">${INPUTS}</form>`,
    '/fading': () => `<style>@keyframes in { from { opacity: 0 } }</style><form action="/in" method="post" style="animation: in 1s step-end">${INPUTS}</form>`,
    '/scrolled': () => `<body style="margin:0;height:100vh;overflow:hidden"><div style="height:100vh;overflow:auto;scroll-behavior:smooth"><div style="height:3000px"></div><form action="/in" method="post">${INPUTS}</form></div></body>`,
    '/named': () => `<form action="/in" method="post">${INPUTS}<input type="hidden" name="action" value="a"><input type="hidden" name="method" value="m"><button name="requestSubmit">Go</button></form>`,
    '/two': () => `<form action="/in" method="post">${INPUTS}<input type="password" name="again"></form>`,
    '/beside': () => `<form action="/in" method="post">${INPUTS}<input type="password" name="trap" style="display:none"></form><form action="/up" method="post"><input type="password" name="new"></form>`,
    '/shown': () => '<form action="/in" method="post"><input id="user" name="user"><input id="pass" name="pass"></form>',
  };
  const listen = (server: Server) => new Promise<string>(resolve => server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    resolve(`http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`);
  }));
  const serve = () => createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      if (req.url === '/in' && req.method === 'POST') posts.push(`${req.headers.host} ${body}`);
      res.setHeader('content-type', 'text/html; charset=utf-8');
      if (req.url === '/in') res.setHeader('set-cookie', 'session=1; Path=/');
      res.end(pages[req.url ?? '']?.() ?? 'Welcome');
    });
  });

  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'gugu-private-login-'));
    site = serve(); other = serve();
    origin = await listen(site); elsewhere = await listen(other);
    chrome = spawn(executable!, ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${directory}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    const url = await new Promise<string>((resolve, reject) => {
      let log = '';
      chrome.stderr!.on('data', chunk => { log += chunk; const match = /DevTools listening on (ws:\S+)/.exec(log); if (match) resolve(match[1]!); });
      chrome.once('exit', () => reject(new Error(`Chrome did not start: ${log}`)));
    });
    socket = new WebSocket(url);
    await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
    socket.addEventListener('message', event => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message: string } };
      if (message.id === undefined) { events.emit('event', message); return; }
      const call = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) call?.reject(new Error(message.error.message)); else call?.resolve(message.result);
    });
  }, 30_000);
  afterAll(async () => {
    const exited = new Promise(resolve => chrome.once('exit', resolve));
    await raw('Browser.close').catch(() => {});
    await exited;
    site.close(); other.close();
    await rm(directory, { recursive: true, force: true });
  });
  beforeEach(() => { typed = false; posts = []; beforeFill = undefined; });

  const login = (page: string, password = '#pass') => runPrivateLogin(send, events, { url: `${origin}${page}`, origin, selection: { account: '#user', password },
    account: 'tomsmith', password: PASSWORD, signal: AbortSignal.timeout(20_000), timeouts: { loadMs: 10_000, appearMs: 2_000, confirmMs: 5_000 },
    website: (url, expected) => { if (new URL(url).origin !== expected) throw new Error('website changed'); } });
  const untouched = () => { expect(typed).toBe(false); expect(posts).toEqual([]); };

  it.each(['/form', '/linked'])('signs in on an ordinary sign-in page: %s', async page => {
    await expect(login(page)).resolves.toMatchObject({ status: 'submitted_unconfirmed', cookies: 1 });
    expect(posts).toEqual([`${new URL(origin).host} user=tomsmith&pass=${PASSWORD}`]);
  });
  it.each([['/fading', ''], ['/scrolled', ''], ['/named', '&action=a&method=m'], ['/beside', '&trap=']])('signs in all the same: %s', async (page, more) => {
    await expect(login(page)).resolves.toMatchObject({ status: 'submitted_unconfirmed' });
    expect(posts).toEqual([`${new URL(origin).host} user=tomsmith&pass=${PASSWORD}${more}`]);
  });
  it.each([['/transparent', 'cannot be seen'], ['/off-page', 'cannot be seen'], ['/hidden', 'cannot be seen'], ['/two', 'more than one password input']])('leaves it to the person, and says so: %s', async (page, reason) => {
    await expect(login(page)).resolves.toMatchObject({ status: 'not_filled', person: true, error: expect.stringContaining(reason) });
    untouched();
  });
  it('submits nothing when an input goes out of sight just before it is filled in', async () => {
    beforeFill = session => raw('Runtime.evaluate', { expression: `document.querySelector('form').style.opacity = '0'` }, session);
    await expect(login('/form')).resolves.toMatchObject({ status: 'not_filled', person: true, error: expect.stringContaining('cannot be seen') });
    expect(posts).toEqual([]);
  });
  it('fills in nothing when the page has changed', async () => {
    beforeFill = async session => {
      const moved = new Promise<void>(resolve => events.on('event', function on(message: { method?: string }) {
        if (message.method === 'Page.loadEventFired') { events.off('event', on); resolve(); }
      }));
      await raw('Page.navigate', { url: `${origin}/linked` }, session);
      await moved;
    };
    await expect(login('/form')).rejects.toThrow();
    expect(posts).toEqual([]);
  });
  it('fills in nothing when the page has no password input', async () => {
    await expect(login('/gone')).resolves.toMatchObject({ status: 'not_filled', error: expect.stringContaining('exactly one') });
    untouched();
  });
  it('fills in nothing when it is unclear which input is meant', async () => {
    await expect(login('/several', 'input[type=password]')).resolves.toMatchObject({ status: 'not_filled', error: expect.stringContaining('exactly one') });
    untouched();
  });
  it('fills in nothing in an embedded page, and says so', async () => {
    await expect(login('/framed')).resolves.toMatchObject({ status: 'not_filled', error: expect.stringContaining('embedded page') });
    untouched();
  });
  it('says when a page is not supported yet, and presses no button', async () => {
    await expect(login('/no-form')).resolves.toMatchObject({ status: 'not_filled', error: expect.stringContaining('not in a form') });
    untouched();
  });
  it.each([['/apart', 'same form'], ['/away', 'its own website'], ['/get', 'its own website'], ['/shown', 'a password input']])('fills in nothing and says why: %s', async (page, reason) => {
    await expect(login(page)).resolves.toMatchObject({ status: 'not_filled', error: expect.stringContaining(reason) });
    untouched();
  });
});
