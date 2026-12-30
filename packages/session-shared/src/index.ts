// Result is exported as a value (which also carries the type for type-position usage).
// All other result types use inline 'type' to keep them type-only.
export {
  err,
  errorDetail,
  errorSentence,
  fail,
  isErr,
  isOk,
  ok,
  Result,
  resultSchema,
  type ResultSchema,
  toSerializedError,
  tryCatchAsync,
  withAbort,
  type BaseError,
  type Err,
  type Ok,
  type Serializable,
  type SerializedError,
} from './result/index';
export { Secret, secret, isSecret, REDACTED } from './secret';
export { Emitter } from './emitter';
export { isDeepEqual } from './deep-equal';
export {
  once, toPendingLease, withLease,
  type PendingLease, type IDisposable, type IInitializable, type ILifecycle, type IReleasable, type Lease, type Unsubscribe,
} from './lifecycle';
export { LifecycleMap, type LifecycleHooks, type LifecycleStatus } from './lifecycle-map';
export { onErrorEvent, onErrorEvents, type ErrorEmitterLike } from './error-events';
export { normalizeGitRemoteSlug } from './git-remote-slug';
