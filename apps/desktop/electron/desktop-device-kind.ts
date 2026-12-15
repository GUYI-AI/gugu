// @@@device-kind (device-kind.ts) - Imported by the entries of processes that are the desktop (the window, window-entry.ts;
// the web build's host, session-host-entry.ts): it declares that while the entry loads. The bundler may evaluate shared
// chunks (main) before this line, which is fine: the kind is read only once the process runs, never while modules load,
// and a read before this line would throw rather than guess.
process.env.GUGU_DEVICE_KIND = 'desktop'
