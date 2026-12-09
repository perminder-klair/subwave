// Turns off the AI SDK's own console copy of each call's warnings.
//
// By default the SDK prints every warning a call returns through
// process.emitWarning, so a provider that answers in a compatibility mode
// (@ai-sdk/deepseek injecting the JSON schema into the system message, say)
// adds a `(node:pid) Warning: AI SDK Warning (…)` line to stderr on EVERY
// call: hundreds per tagging run in the tagger child's run log, and the same
// in the controller's container logs. We already keep those warnings
// ourselves: the strategies read `result.warnings` (`core/pure.ts`
// `warningsOf`) into the call record, and `telemetry/log.ts` writes them on
// the `llm` event in events.jsonl, next to the call they belong to. Only the
// console copy goes.
//
// `AI_SDK_LOG_WARNINGS` is a global the SDK reads at each call (`false` turns
// its logger off, a function would receive the warnings instead), so it must
// be set in every process before its first call. This module is imported for
// its side effect by the provider registry (every model and embedding call
// resolves its client there, the settings and onboarding connection tests
// through the `llm/provider` barrel) and by cloud speech, which builds its own
// clients; `scripts/ai-sdk-warnings.test.ts` checks every module that calls
// the SDK reaches it.

(globalThis as { AI_SDK_LOG_WARNINGS?: unknown }).AI_SDK_LOG_WARNINGS = false;

export {};
