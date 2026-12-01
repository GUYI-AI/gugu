import { app, webContents } from 'electron';
import { trackPageNavigation } from '../../../../sessionpage/host-api/main-utilities';

// Observe destinations before a page loads, including before any App requests a lease.
app.on('web-contents-created', (_event, contents) => { trackPageNavigation(contents); });
for (const contents of webContents.getAllWebContents()) trackPageNavigation(contents);
