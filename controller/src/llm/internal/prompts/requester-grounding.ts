// What a spoken line that answers no request may say about listeners and their
// requests (#2644). An hourly check once aired "a request from Elena": nobody
// of that name had asked for anything, and nothing in the prompt said so. The
// reasoning, and which writer carries which clause, is in
// docs/internals/broadcast.md ("A line that answers no request").
//
// Code-owned on purpose: the operator can replace the DJ prompt template, so a
// rule there is one a station can lose. The request writers carry neither
// clause. Theirs say the opposite, that the real requester is greeted by name
// (scripts.ts REQUESTER_GREETING_CLAUSE), and a request with no name says so
// (UNNAMED_REQUESTER_CLAUSE).

// For a line that never thanks anyone, real or not: the hourly check and the
// station ident. An hourly or ident tone (context.ts ANGLES) must not ask for
// what this forbids, because a tone beats a rule (#2056).
export const NO_REQUEST_CLAUSE = 'No listener request is attached to this line.'
  + ' Do not say or imply that anyone asked for, sent in or dedicated anything, and do not name a listener.';

// The same ban again, in the user message, for the hourly check and the ident
// under a show. NO_REQUEST_CLAUSE is in the system message, and a show's brief
// is in the user message (context.ts, "On now: the show …"). The brief behind
// "a request from Elena" told the host to "credit whoever asked by name", and
// on this station an instruction in the user message has beaten a system rule
// before (#2056). So the user message says it too, after the show line, and
// says the rule holds whatever the brief asks. With no show on there is no
// brief to answer, so the prompt is unchanged.
export const NO_REQUEST_BRIEF_CLAUSE = 'No listener request is attached to this line, whatever the show brief says about requests:'
  + ' credit nobody and name no listener.';

// The line to append after the context lines, or null. The show line renders
// exactly when the context carries an active show, for a writer whose context
// fields include 'show', as both of these writers' do (scripts.ts
// SCRIPT_CONTEXT_FIELDS).
export function noRequestBriefLine(context: { activeShow?: unknown } | null | undefined): string | null {
  return context?.activeShow ? NO_REQUEST_BRIEF_CLAUSE : null;
}

// For a listener request with no name (the ledger stand-in 'anon', or none at
// all). The scripted request intro gets no requester line and no greeting
// rule, so on a show whose brief asks to credit requesters by name nothing told
// it there was no name to credit: it gets this after its context lines, and so
// after the show line. The request agent was only told "an unnamed listener
// asks", beside a system prompt that says to greet a requester by name and a
// window holding other listeners' named requests: it gets this at the end of
// its per-request text (dj-agent.ts), never in the shared request system
// prompt. Worded as the agent already words the listener. A named request
// never carries it.
export const UNNAMED_REQUESTER_CLAUSE = 'This request comes from an unnamed listener: they gave no name,'
  + ' so call them a listener and never invent one.';

// For a line whose recap or source data can hold a real request, so a mention
// may be true: links, solo skill segments, the solo programme open and close,
// and the show sign-off and handoff greeting. Bans only the invention. The
// operator's styled announcement carries neither clause: they may be crediting
// a real person.
export const NO_INVENTED_REQUESTER_CLAUSE = 'Never invent a listener request, a dedication or the name of a requester.';
