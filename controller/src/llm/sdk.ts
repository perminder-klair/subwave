// Public surface for the AI SDK primitives. The implementation lives under
// internal/strategy/** (one module per primitive) over internal/core/** (the
// failover/retry/pure runtime) and internal/provider/** (the registry). Kept as
// a barrel so every call site keeps importing from `llm/sdk.js` unchanged.

export { djText } from './internal/strategy/text.js';
export { djObject } from './internal/strategy/object.js';
export { djAgent } from './internal/strategy/agent.js';
export { djChat } from './internal/strategy/chat.js';
export { OnAirBusyError } from './internal/core/on-air-priority.js';
export { withDeadline } from './internal/core/retry.js';
// A model or cloud voice paused after a refusal or repeated failures
// (core/hold.ts): its error, and the scope an operator press runs in to go
// through it anyway.
export { isHoldError, withHoldBypass } from './internal/core/hold.js';
export { isUnreachable, isQuotaOrAuthError, errReason, nearestId, stripThinking, modelTolerant } from './internal/core/pure.js';
