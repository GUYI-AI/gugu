/**
 * @@@host-route - what a Claude launch carries when Gugu supplies the address and the key (platform models and custom
 * connections): the folder's settings files then take no part in choosing where requests go. The rest of those files
 * (permissions, hooks, other env) and the person's own user settings apply as usual.
 *
 * Both are Claude Code's switches for a host, read from the process environment only: set in the `--settings` document
 * they do nothing. KEEPS_ROUTE covers provider, address and key variables; KEPT_ENV names what else the folder may not
 * set, here the proxy and certificate variables, for the commands the agent runs as much as for its own requests.
 * NO_PROXY is one of them: the launch's own value is what keeps the loopback model and tool requests off a proxy the
 * person has switched on. Names are matched ignoring case.
 */
export const CLAUDE_HOST_ROUTE_ENV: Readonly<Record<string, string>> = {
  CLAUDE_CODE_HOST_KEEPS_ROUTE: '1',
  CLAUDE_CODE_HOST_KEPT_ENV: [
    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'NODE_TLS_REJECT_UNAUTHORIZED',
  ].join(','),
};
