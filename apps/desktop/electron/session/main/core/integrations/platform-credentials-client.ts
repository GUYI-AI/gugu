import { cloudComputerBaseUrl } from '@gugu/core/cloud/cloudComputer';
import { capabilityOffered, hasCapability, installationCapabilities } from '@gugu/core/cloud/optionalServices';
import type { PlatformIntegrationsClient } from '@gugu/core/cloud/platformIntegrations';

/**
 * The platform that keeps typed-in credentials, as this installation answers it: null only when the installation says it
 * runs no cloud computer service. Waits for that answer; while it cannot be read this throws, so "not answered yet" is
 * never taken for "no platform" (which would drop the device's platform-kept rows and keep new keys locally).
 */
export async function installationPlatformClient(input: {
  override: string | null;
  supabaseUrl: string;
  build: (baseUrl: string) => PlatformIntegrationsClient;
}): Promise<PlatformIntegrationsClient | null> {
  const baseUrl = cloudComputerBaseUrl({ enabled: await capabilityOffered('cloud_computer'), override: input.override, supabaseUrl: input.supabaseUrl });
  return baseUrl ? input.build(baseUrl) : null;
}

/** The installation has answered capabilities() without cloud_computer: no platform keeps credentials. False until it answers. */
export function installationRunsNoPlatform(): boolean {
  return installationCapabilities() !== null && !hasCapability('cloud_computer');
}
