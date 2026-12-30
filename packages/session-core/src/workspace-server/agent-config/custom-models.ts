import { z } from 'zod';
import { connectionUnlistedReasonSchema } from './connections';
import { customModelConnectionSchema, customModelMetaSchema, modelEndpointSchema, modelProtocolSchema } from '../../models/custom-model';

export { customModelConnectionSchema };

export const saveCustomModelSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(80),
  apiKey: z.string().trim().min(1).max(8192).optional(),
  ...customModelMetaSchema.omit({ removed: true, confirmedAt: true }).shape,
}).refine(({ id, models, disabledModels }) => models.length > 0 || Boolean(id && disabledModels?.length), 'Pick at least one model');
export type SaveCustomModel = z.infer<typeof saveCustomModelSchema>;

export const testCustomModelSchema = z.object({
  connectionId: z.string().min(1).optional(),
  apiKey: z.string().trim().min(1).max(8192).optional(),
  endpoints: z.array(modelEndpointSchema).min(1).optional(),
  modelId: z.string().trim().min(1).max(200).optional(),
}).refine(({ connectionId, apiKey, endpoints }) => connectionId || (apiKey && endpoints), 'Choose a saved connection or supply its address and key');
export type TestCustomModel = z.infer<typeof testCustomModelSchema>;

/** An address, probed for the protocols it really answers with a typed key or the key a saved connection holds. */
export const detectCustomModelProtocolsSchema = z.object({
  baseUrl: z.string().trim().url(),
  apiKey: z.string().trim().min(1).max(8192).optional(),
  connectionId: z.string().min(1).optional(),
  modelId: z.string().trim().min(1).max(200).optional(),
  /** Only read the models the address lists, without asking which protocols it speaks: the list answers in one request. */
  listOnly: z.boolean().optional(),
}).refine(({ apiKey, connectionId }) => apiKey || connectionId, 'Supply a key or a saved connection');
export type DetectCustomModelProtocols = z.infer<typeof detectCustomModelProtocolsSchema>;

export const customModelProtocolProbeSchema = z.object({
  /** Every protocol that answered, with the base URL that answered it. Empty when none did. */
  endpoints: z.array(modelEndpointSchema),
  /** Models the address lists, when it lists any. */
  models: z.array(z.string()),
  /** The input window from the list, by model id, for those it states a window for. */
  windows: z.record(z.string(), z.number()).optional(),
  /** What each step that failed reported, in the order tried. */
  failures: z.array(z.object({
    step: z.union([z.literal('models'), modelProtocolSchema]),
    reason: z.enum([...connectionUnlistedReasonSchema.options, 'no-model', 'refused', 'model-not-found']),
  })),
  /**
   * The protocols whose request the address refused for the key (401/403), each with the base URL that refused it, in the
   * order tried: the path exists, only the key was not accepted. A save through a refused key stores the first; absent when none was.
   */
  refused: z.array(modelEndpointSchema).optional(),
  /**
   * Where the address said it does not offer the model asked about (404 `model_not_found` and the like), with the base URL
   * that said so: the path exists, the model is not served there. Probing stops at the first; absent when none said it.
   */
  unserved: z.array(modelEndpointSchema).optional(),
});
export type CustomModelProtocolProbe = z.infer<typeof customModelProtocolProbeSchema>;

/** No verdict on a protocol: the request got no answer, or one that says nothing about it. A refusal is a verdict. */
export function leavesProtocolUnconfirmed(reason: CustomModelProtocolProbe['failures'][number]['reason']): boolean {
  return reason === 'timeout' || reason === 'unreachable' || reason === 'unavailable';
}

export function unconfirmedProtocolsOf({ failures }: CustomModelProtocolProbe) {
  return failures.flatMap(({ step, reason }) => step !== 'models' && leavesProtocolUnconfirmed(reason) ? [step] : []);
}
