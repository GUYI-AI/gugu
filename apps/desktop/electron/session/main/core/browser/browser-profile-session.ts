import { log } from '@main/lib/logger';
import { handlePreviewRequest } from '@main/core/files/preview-protocol';
import type { AppSettings } from '@shared/core/app-settings';
import { applyLocalDevelopmentCorsRelaxation, localDevelopmentCorsRelaxationRequest } from './browser-cors-relaxation';
import { browserLoopbackRequest } from './remote-loopback-requests';
import type { PageTarget } from './server-session-browser';
import { isPreviewPageUrl } from '@shared/preview/preview-url';

let relaxCorsForLocalDevelopment = false;

export function setBrowserCorsRelaxationSettings(browser: AppSettings['browser']): void {
  relaxCorsForLocalDevelopment = browser.relaxCorsForLocalhost;
}

// Chrome cannot resolve Electron schemes. Intercept a reserved host for each registered preview.
const PREVIEW = '.gugu-preview.invalid';
export function browserAddress(url: string) {
  if (!isPreviewPageUrl(url)) return url;
  const parsed = new URL(url);
  return 'https://' + parsed.hostname + PREVIEW + parsed.pathname + parsed.search + parsed.hash;
}

export function tabAddress(url: string) {
  if (!url.startsWith('https://') || !url.includes(PREVIEW)) return url;
  const parsed = new URL(url);
  if (!parsed.hostname.endsWith(PREVIEW)) return url;
  return 'gugu-preview://' + parsed.hostname.slice(0, -PREVIEW.length) + parsed.pathname + parsed.search + parsed.hash;
}

type Header = { name: string; value: string };
type Paused = {
  /** Absent: the page's own session; else the frame's or worker's it came from (`interceptRequestTargets`). */
  sessionId?: string;
  requestId: string;
  request: { url: string; headers: Record<string, string>; method: string };
  responseStatusCode?: number;
  responseHeaders?: Header[];
};

async function answer(page: PageTarget, browserId: string, paused: Paused) {
  const { sessionId, requestId, request, responseStatusCode, responseHeaders } = paused;
  const send = (method: string, data: Record<string, unknown> = {}) => page.requestCommand(sessionId, method, { requestId, ...data });
  if (responseStatusCode && responseHeaders && relaxCorsForLocalDevelopment) {
    const origin = localDevelopmentCorsRelaxationRequest(request.headers);
    if (origin) {
      const headers: Record<string, string[]> = Object.create(null);
      for (const { name, value } of responseHeaders) (headers[name] ??= []).push(value);
      const modified = applyLocalDevelopmentCorsRelaxation(headers, origin);
      return send('Fetch.continueResponse', { responseCode: responseStatusCode,
        responseHeaders: Object.entries(modified).flatMap(([name, values]) => values.map(value => ({ name, value }))) });
    }
  }
  if (responseStatusCode) return send('Fetch.continueRequest');
  const address = tabAddress(request.url);
  if (address !== request.url) {
    const reply = await handlePreviewRequest(new Request(address, { headers: request.headers }), 'browser');
    return send('Fetch.fulfillRequest', { responseCode: reply.status,
      responseHeaders: Array.from(reply.headers, ([name, value]) => ({ name, value })),
      body: Buffer.from(await reply.arrayBuffer()).toString('base64') });
  }
  const decision = await browserLoopbackRequest(browserId, request.url);
  if ('cancel' in decision) return send('Fetch.failRequest', { errorReason: 'BlockedByClient' });
  return send('Fetch.continueRequest', 'redirect' in decision ? { url: decision.redirect } : {});
}

export async function prepareBrowserRequests(browserId: string, page: PageTarget, signal: AbortSignal) {
  page.on('request-paused', (request: Paused) => {
    void answer(page, browserId, request).catch(error => {
      if (page.isDestroyed()) return;
      log.warn('Could not serve a browser request', { error: String(error) });
      void page.requestCommand(request.sessionId, 'Fetch.failRequest', { requestId: request.requestId, errorReason: 'Failed' })
        .catch(reason => log.warn('Could not cancel a browser request', { error: String(reason) }));
    });
  });
  const patterns = ['https://*' + PREVIEW + '/*', '*://localhost*', '*://127.0.0.1*', '*://0.0.0.0*', '*://[::1]*']
    .map(urlPattern => ({ urlPattern, requestStage: 'Request' }));
  if (relaxCorsForLocalDevelopment) patterns.push({ urlPattern: '*', requestStage: 'Response' });
  await page.hostCommand('Fetch.enable', { patterns }, signal);
  // Frames of other sites and workers send their requests past the page's session: the same interception for each.
  page.on('request-target-error', (error: unknown) => log.warn('Could not intercept the requests of a frame or worker', { browserId, error: String(error) }));
  await page.interceptRequestTargets(command => command('Fetch.enable', { patterns }).then(() => {}), signal);
}
