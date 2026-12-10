import { describe, expect, it } from 'vitest';
import type { AgentCapabilities } from '@shared/core/agents/agent-payload';
import { resolveVendorLoginGate } from './vendor-login-prompt';

const capabilities = (vendorAccount: AgentCapabilities['vendorAccount']) => ({ vendorAccount }) as AgentCapabilities;
const authRequired = { kind: 'auth-required', authMethods: [{ id: 'login', name: 'Login' }] } as never;
const ready = { kind: 'ready' } as never;

describe('resolveVendorLoginGate', () => {
  it('a signed-out catalog offers sign-in but blocks only a harness that requires its vendor account', () => {
    const signInMethod = { name: 'Login' };
    expect(resolveVendorLoginGate({ capabilities: capabilities({ kind: 'not-required', evidence: 'x' }), catalogState: authRequired, signInMethod }))
      .toEqual({ prompt: false, signIn: true, methodNames: ['Login'] });
    expect(resolveVendorLoginGate({ capabilities: capabilities({ kind: 'unverified' }), catalogState: authRequired, signInMethod }).prompt).toBe(false);
    expect(resolveVendorLoginGate({ capabilities: capabilities({ kind: 'required', evidence: 'x' }), catalogState: authRequired, signInMethod }).prompt).toBe(true);
    expect(resolveVendorLoginGate({ capabilities: capabilities({ kind: 'required', evidence: 'x' }), catalogState: ready, signInMethod }).prompt).toBe(false);
  });

  it('no sign-in method gives no sign-in entry', () => {
    expect(resolveVendorLoginGate({ capabilities: capabilities({ kind: 'not-required', evidence: 'x' }), catalogState: authRequired, signInMethod: null }).signIn).toBe(false);
  });
});
