import { describe, expect, it } from 'vitest';
import type { AgentCapabilities } from '@shared/core/agents/agent-payload';
import { resolveLegLoginGate } from './vendor-login-prompt';

const capabilities = (vendorAccount: AgentCapabilities['vendorAccount']) => ({ vendorAccount }) as AgentCapabilities;
const companion = { program: 'agy', method: { name: 'Google 账号' } };
const authRequired = { kind: 'auth-required', authMethods: [{ id: 'login', name: 'Login' }] } as never;
const ready = { kind: 'ready' } as never;

describe('resolveLegLoginGate', () => {
  it('a signed-out companion program offers sign-in but blocks only a harness that requires its vendor account', () => {
    const signedOut = { kind: 'unauthenticated' } as const;
    // Antigravity: agy signed out still runs Gugu and API-key models, so no blocking prompt.
    expect(resolveLegLoginGate({ capabilities: capabilities({ kind: 'not-required', evidence: 'x' }), catalogState: ready, target: companion, programStatus: signedOut }))
      .toEqual({ prompt: false, signIn: true, methodNames: ['Google 账号'] });
    expect(resolveLegLoginGate({ capabilities: capabilities({ kind: 'unverified' }), catalogState: ready, target: companion, programStatus: signedOut }).prompt).toBe(false);
    expect(resolveLegLoginGate({ capabilities: capabilities({ kind: 'required', evidence: 'x' }), catalogState: ready, target: companion, programStatus: signedOut }).prompt).toBe(true);
    expect(resolveLegLoginGate({ capabilities: capabilities({ kind: 'required', evidence: 'x' }), catalogState: ready, target: companion, programStatus: { kind: 'unknown' } }))
      .toEqual({ prompt: false, signIn: false, methodNames: [] });
  });

  it('the main program uses the same rule on its catalog reading', () => {
    const main = { program: undefined, method: { name: 'Login' } };
    expect(resolveLegLoginGate({ capabilities: capabilities({ kind: 'not-required', evidence: 'x' }), catalogState: authRequired, target: main, programStatus: null }))
      .toEqual({ prompt: false, signIn: true, methodNames: ['Login'] });
    expect(resolveLegLoginGate({ capabilities: capabilities({ kind: 'required', evidence: 'x' }), catalogState: authRequired, target: main, programStatus: null }).prompt).toBe(true);
    expect(resolveLegLoginGate({ capabilities: capabilities({ kind: 'required', evidence: 'x' }), catalogState: ready, target: main, programStatus: null }).prompt).toBe(false);
  });
});
