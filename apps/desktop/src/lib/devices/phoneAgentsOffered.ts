import { useCapabilityAnswer } from '@/lib/installationCapabilities'

/**
 * Phone agents run only on official models (functions/v1/model-access), so an installation without them offers no
 * phone as a place to run. Hidden only on a definite "no": while unanswered the official app keeps its entries.
 */
export function usePhoneAgentsOffered(): boolean {
  return useCapabilityAnswer('platform_models') !== false
}
