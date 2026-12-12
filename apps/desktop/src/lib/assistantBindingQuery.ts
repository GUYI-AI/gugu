import { ASSISTANT_BINDING_ARGS, ASSISTANT_BINDING_RPC } from '@gugu/core/shared/retiredAssistant'
import { identityDb } from './supabase'

// Keep the wire key visible to the release contract reader and the query abortable by its caller.
export const assistantBindingQuery = () =>
  identityDb.rpc(ASSISTANT_BINDING_RPC, { p_app_id: ASSISTANT_BINDING_ARGS.p_app_id } satisfies typeof ASSISTANT_BINDING_ARGS)
