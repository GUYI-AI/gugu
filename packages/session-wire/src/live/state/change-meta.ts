/** Why a replica's value changed: a fresh snapshot, or an update carrying the mutations it applied. */
export type LiveChangeMeta = { kind: 'seed' } | { kind: 'update'; mutationIds: string[] };
